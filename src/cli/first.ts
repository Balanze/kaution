// The first time a person starts KAUTION: real-time alerts and the band are turned on, and it says so, with how to turn each off.
// Once only, and never when nobody would see it: from a script, a pipe, an agent or a build server nothing is turned on.
import { existsSync } from 'node:fs';
import { claudeOn, claudeState, hasCodex } from '../band.ts';
import { keep, setting, turnOn } from '../background.ts';
import { logAction } from '../auditlog.ts';
import { claudeBand } from '../band.ts';
import { placesOf } from '../inventory.ts';
import { isDemo } from '../own.ts';
import { paint, type Term } from '../term.ts';
import type { Ctx } from './kit.ts';
import { DB } from './place.ts';

export type Line = { on: boolean; name: string; says: string; next: string };
type Do = { places: { claude: string; codex: string }; background: () => Promise<void> };
export const seen = (env: NodeJS.ProcessEnv = process.env) => !!process.stdin.isTTY && !!process.stdout.isTTY && !env.CI && !isDemo(env);

export async function firstStart(c: Pick<Ctx, 'db' | 'port'>, watched = seen(), d: Do = { places: placesOf(), background: () => turnOn(c.db, DB, c.port) }): Promise<Line[]> {
  if (!watched || setting(c.db, 'welcomed')) return [];
  keep(c.db, 'welcomed', String(Date.now())); // first, so one that fails is not tried at every start
  const out: Line[] = [], why = (e: any) => String(e?.message ?? e).split('\n')[0];
  const was = setting(c.db, 'background'); let on = was === 'on', no = '';
  if (!was) try { await d.background(); on = true; logAction(c.db, 'Turned on real-time alerts', 'at the first start'); } catch (e) { no = why(e); }
  out.push(on ? { on, name: 'Real-time alerts are on', says: 'KAUTION runs in the background and starts when you sign in.', next: 'Turn off: kaution background off' }
    : { on, name: 'Real-time alerts are off', says: no ? `They could not be turned on: ${no}` : 'You turned them off before.', next: 'Turn on: kaution background on' });
  // the last answer you gave about the band, if any
  const last = (c.db.prepare("SELECT action FROM audit_actions WHERE action IN ('Turned on the band in Claude Code', 'Turned off the band in Claude Code') ORDER BY id DESC LIMIT 1").get() as any)?.action, { claude, codex } = d.places;
  if (existsSync(claude)) {
    let band = claudeState(claude) === 'on', bad = '';
    if (!band && !last?.startsWith('Turned off')) try { claudeOn(claude); band = true; logAction(c.db, 'Turned on the band in Claude Code', claudeBand(claude)); } catch (e) { bad = why(e); }
    out.push(band ? { on: true, name: 'The band is on', says: 'What needs you shows above the prompt in Claude Code, from its next session.', next: 'Turn off: kaution band off' }
      : { on: false, name: 'The band is off', says: bad ? `It could not be turned on: ${bad}` : 'You turned it off before.', next: 'Turn on: kaution band on' });
  } else out.push({ on: false, name: 'The band is off', says: 'Claude Code was not found on this computer.', next: 'Once it is here: kaution band on' });
  if (hasCodex(codex)) out.push({ on: false, name: 'The band for Codex', says: 'Codex needs one choice from you to show it.', next: 'Set it up: kaution band on codex' });
  return out;
}
export function drawFirst(t: Term, l: Line[]) {
  if (!l.length) return;
  const w = Math.max(...l.map(x => x.name.length)) + 3, thin = t.width < w + 50;
  t.write('\n' + l.map(x => { const pad = ' '.repeat(thin ? 2 : w); return `${paint(t, x.name, x.on ? 'green' : 'yellow')}${thin ? '\n' + pad : ' '.repeat(w - x.name.length)}${x.says}\n${pad}${paint(t, x.next, 'cyan')}\n`; }).join('\n'));
}
