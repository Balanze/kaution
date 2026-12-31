// `kaution band`: the line about what needs you, inside Claude Code and Codex.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { logAction } from '../auditlog.ts';
import { BAND, claudeBand, claudeOff, claudeOn, claudeState, codexAdd, codexRemove, codexState, hasCodex, serveBand, type Part } from '../band.ts';
import { rangeOf } from '../filters.ts';
import { placesOf } from '../inventory.ts';
import { tilde } from '../paths.ts';
import { command } from '../platform.ts';
import { name, paint } from '../term.ts';
import { usage } from '../usage.ts';
import { fresh } from '../tell.ts';
import { watchTold } from '../band-live.ts';
import { DB } from './place.ts';
import { head, JSON_OPT, out, s, show, Stop, tip, type Command, type Ctx } from './kit.ts';
import { needs } from './start.ts';
import { num } from '../../web/ui.js';

// Most important first: a narrow window drops the last
export function parts(c: Ctx, now = Date.now()): Part[] {
  const now1 = fresh(c.db, now); // told as it happened, in the last minutes: before the counts
  const n = needs(c), day = usage(c.db, rangeOf(k => k === 'range' ? 'today' : '', now), now).total, p: Part[] = [];
  if (now1) p.push({ text: now1.text, tone: 'red' });
  if (n.alerts.open) p.push({ text: `${s(n.alerts.open, 'alert')} (${n.alerts.worst})`, tone: n.alerts.worst === 'high' ? 'red' : 'yellow' });
  if (n.access.open) p.push({ text: `${n.access.open} to review`, tone: 'yellow' });
  if (!p.length) p.push({ text: 'No open alerts', tone: 'green' });
  p.push({ text: `Security ${n.posture.score}/100`, ...(n.posture.failed ? { tone: 'yellow' as const } : {}) }, { text: `${num(day.tokens)} tokens today`, tone: 'dim' });
  return p;
}
const up = (port: number) => fetch(`http://127.0.0.1:${port}/api/meta`, { signal: AbortSignal.timeout(1500) }).then(async r => r.ok && !!(await r.json() as any).device).catch(() => false);
const q = (w: string) => /^[\w@%+=:,./\\-]+$/.test(w) ? w : `"${w}"`;
const codexText = (args: string[]) => ['codex', ...args].map(w => w === '--' && process.platform === 'win32' ? '"--"' : q(w)).join(' ');
// Codex's own command writes Codex's settings. Without it on the PATH, as when only the app is there, you get the text to run.
function codex(args: string[]): boolean {
  const { file, pre } = command('codex'), r = spawnSync(file, [...pre, ...args], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if ((r.error as any)?.code === 'ENOENT') return false;
  if (r.error || r.status) throw new Stop(`Codex did not accept it: ${(r.stderr || r.error?.message || '').trim().split('\n').at(-1)}`);
  return true;
}

async function status(c: Ctx) {
  const w = placesOf(), claude = claudeState(w.claude), cx = codexState(w.codex), url = `http://localhost:${c.port}`;
  const data = { parts: parts(c), dashboard: { url, running: await up(c.port) }, claudeCode: { state: claude, folder: claudeBand(w.claude) }, codex: cx };
  out(c, data, () => {
    head(c, 'The band inside your agents');
    c.t.write(`${name(c.t)} ${data.parts.map(p => paint(c.t, '· ', 'dim') + (p.tone ? paint(c.t, p.text, p.tone) : p.text)).join(' ')}\n\n`);
    const on = { v: 'on', c: 'green' as const };
    show(c, [{ h: 'Agent' }, { h: 'Band' }, { h: 'Change it', grow: true }], [
      ['Claude Code', claude === 'on' ? on : claude === 'old' ? { v: 'on, older version', c: 'yellow' } : claude === 'other' ? { v: 'name taken', c: 'yellow' } : 'off', claude === 'on' ? 'kaution band off' : claude === 'other' ? `${tilde(claudeBand(w.claude))} is not Kaution's` : 'kaution band on'],
      ['Codex', cx.added ? cx.chosen ? on : { v: 'added, not chosen', c: 'yellow' } : 'off', cx.added ? cx.chosen ? 'kaution band off codex' : 'In Codex: /statusline' : 'kaution band on codex']], '');
  });
}
function turn(c: Ctx, on: boolean, who: string) {
  const w = placesOf(), say = (x: string) => c.t.write(x + '\n');
  if (who === 'claude') {
    if (on && !existsSync(w.claude)) throw new Stop(`Claude Code was not found: there is no ${tilde(w.claude)}.`);
    const was = claudeState(w.claude); if (!on && was === 'off') return say('It is already off in Claude Code.');
    try { on ? claudeOn(w.claude) : claudeOff(w.claude); } catch (e: any) { throw new Stop(e.message); }
    logAction(c.db, on ? 'Turned on the band in Claude Code' : 'Turned off the band in Claude Code', claudeBand(w.claude));
    say(on ? `On. It shows above the prompt in the next Claude Code session you start.\nAdded: ${tilde(claudeBand(w.claude))}. No settings were changed.` : 'Off. Its folder was removed. A session that is open keeps the band until you restart it.');
    return;
  }
  if (on && !hasCodex(w.codex)) throw new Stop(`Codex was not found: there is no ${tilde(w.codex)}.`);
  if (!on && !codexState(w.codex).added) return say('It is already off in Codex.');
  const args = on ? codexAdd() : codexRemove, chosen = codexState(w.codex).chosen, done = codex(args);
  if (done) logAction(c.db, on ? 'Added the band to Codex' : 'Removed the band from Codex', BAND);
  say(done ? on ? 'Added to Codex, with Codex\'s own command.' : 'Removed from Codex, with Codex\'s own command.' : `Your terminal can't find "codex". Run this where it can:\n\n  ${codexText(args)}\n`);
  if (on) say('One step is left, in Codex: start a new conversation, type /statusline, choose "Choose a status line provider", then "Kaution".\nIt takes the place of Codex\'s own footer line, under the prompt. It needs Codex 0.171 or newer.');
  else if (chosen) say('In Codex, type /statusline and choose "Default status line" to get its own line back.');
}

export default [
  { name: 'band', group: 'START', lines: [['band', 'Show the band that agents can display, and where it is on'], ['band on | off', 'Show what needs you above the Claude Code prompt'], ['band on | off codex', 'The same in the footer of Codex']],
    more: 'Shows open alerts, files to review, the security score and today\'s tokens, with a way to open the dashboard. In Claude Code it adds one folder to Claude Code\'s skills folder, and off removes it. For Codex it runs Codex\'s own "mcp add" command. Your agent is not given what the band shows.',
    opts: { ...JSON_OPT }, examples: ['kaution band on', 'kaution band off', 'kaution band on codex'],
    async run(c) {
      const [a, who = 'claude', more] = c.args;
      if (a === undefined) return status(c);
      if (a === 'serve') { c.db.close(); return serveBand(c.version, DB); }
      if (a === 'watch') { c.db.close(); return watchTold(DB, t => c.t.write(JSON.stringify({ text: t.text }) + '\n'), () => c.t.write('\n')); } // kept open by the band in Claude Code
      if (a !== 'on' && a !== 'off') throw new Stop(`"band ${a}" is not a command. See: kaution help band`);
      const agent = /^claude(-code)?$/i.test(who) ? 'claude' : /^codex$/i.test(who) ? 'codex' : null;
      if (!agent || more) throw new Stop('The band works in Claude Code and Codex: kaution band on, or kaution band on codex.');
      turn(c, a === 'on', agent);
    } },
] satisfies Command[] as Command[];
