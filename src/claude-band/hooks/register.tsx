// KAUTION's band above the Claude Code prompt. It asks the kaution command what to say, so the wording and the numbers are
// the command line's own. Nothing here reads the conversation, and nothing it shows is given to Claude.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Part, Shown } from '../types'
import { where } from './where'

const shown = atom({ plugin: 'kaution-band', key: 'shown' } as const, null)
const COLOR = { red: 'error', yellow: 'warning', green: 'success' } as const
const SOON = 60_000 // after a turn, at most this often
const IDLE = 300_000 // other agents work too, so also while this session is quiet

let asked = 0
let isAsking = false
let isOpening = false
let isWatching = false

const refresh = async ($: EngineInterface, wait: number) => {
  const now = await $.clock.now()
  if (isAsking || now - asked < wait) return
  isAsking = true
  asked = now
  try {
    const said = await $.process.run([where.command, ...where.args, 'band', '--json'], { env: where.env, timeoutMs: 120_000 })
    if (said.exitCode !== 0) throw new Error(said.stderr)
    const parts = JSON.parse(said.stdout).parts as Part[]
    await update($, shown, (): Shown => ({ parts, failed: false }))
  } catch (e) {
    // KAUTION was uninstalled: say nothing. Anything else: keep the last numbers, or say there are none.
    const isGone = /Cannot find module|ENOENT/.test(String(e))
    await update($, shown, (was): Shown | null => (isGone ? null : was ?? { parts: [], failed: true }))
  } finally {
    isAsking = false
  }
  // A band that has drawn nothing yet is not drawn again by the write alone
  $.ui.invalidate('ui.render')
}

// Real-time alerts, while they are on in KAUTION: one program stays open and says a line for each. Said at once in a toast and
// first in the band, then the counts are asked for again.
const watch = async ($: EngineInterface) => {
  if (isWatching) return
  isWatching = true
  let rest = ''
  try {
    const run = $.process.spawn({ argv: [where.command, ...where.args, 'band', 'watch'], env: where.env })
    for (;;) {
      const step = await run.next()
      if (step.done) break
      if (step.value.stream !== 'stdout') continue
      const lines = (rest + step.value.text).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines.filter(l => l.trim())) {
        const { text } = JSON.parse(line) as { text: string }
        $.ui.toast(`KAUTION: ${text}`)
        await update($, shown, (was): Shown => ({ parts: [{ text, tone: 'red' }, ...(was?.parts ?? []).filter(p => p.text !== text)], failed: false }))
        $.ui.invalidate('ui.render')
        void refresh($, 0)
      }
    }
  } catch {
    // KAUTION was uninstalled, or its answer was cut off: tried again with the next numbers
  } finally {
    isWatching = false
  }
}

// The dashboard runs for as long as this session, or until KAUTION is stopped. One already running is only opened.
const open = async ($: EngineInterface) => {
  if (isOpening) return
  isOpening = true
  $.ui.toast('Opening the KAUTION dashboard…')
  let said = ''
  try {
    const run = $.process.spawn({ argv: [where.command, ...where.args, 'open'], env: where.env })
    for (;;) {
      const step = await run.next()
      if (step.done) {
        if (step.value.code) $.ui.toast(`The dashboard did not start. ${said.trim().split('\n').at(-1) ?? ''}`.slice(0, 300))
        break
      }
      said = (said + step.value.text).slice(-2000)
      if (/https?:\/\/localhost/.test(step.value.text)) isOpening = false
    }
  } catch {
    $.ui.toast('The dashboard did not start. Run "kaution open" in a terminal to see why.')
  } finally {
    isOpening = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    void refresh($, 0)
    void watch($)
    $.clock.every(IDLE, () => { void refresh($, SOON); void watch($) })
    return started
  })

  on('turn.complete', async ($, e, next) => {
    void refresh($, SOON)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, shown)
    if (now === null || e.props.hasSurvey) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const parts = now.failed ? [{ text: 'could not read its records. Try: kaution', tone: 'dim' as const }] : now.parts
    // The most important come first: on a narrow terminal the last ones go
    let room = e.surface === 'terminal' ? e.props.bodyColumns - 30 : Infinity
    const fit = parts.filter((p, i) => (room -= p.text.length + 3) >= 0 || i === 0)

    return (
      <Box gap="sm">
        <Text>
          <Text weight="bold">Kaut</Text>
          <Text weight="bold" color="error">!</Text>
          <Text weight="bold">on</Text>
          {fit.map(p => (
            <Text>
              <Text dimColor>{' · '}</Text>
              {p.tone === undefined ? <Text>{p.text}</Text> : p.tone === 'dim' ? <Text dimColor>{p.text}</Text> : <Text color={COLOR[p.tone]}>{p.text}</Text>}
            </Text>
          ))}
        </Text>
        {e.surface === 'mobile' ? null : <Button key="open" label="Open dashboard" onPress={() => { void open($) }} />}
      </Box>
    )
  })
}
