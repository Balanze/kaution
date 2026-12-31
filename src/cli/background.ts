// `kaution background`: real-time alerts, on, off, and a try.
import { existsSync } from 'node:fs';
import { logAction } from '../auditlog.ts';
import { hasEntry, isOn, running, signin, stamp, system, turnOff, turnOn } from '../background.ts';
import { notify } from '../notify.ts';
import { head, JSON_OPT, out, show, Stop, tip, type Command, type Ctx } from './kit.ts';
import { DB } from './place.ts';

export async function state(c: Pick<Ctx, 'db' | 'port'>) {
  const on = isOn(c.db), up = await running(c.port), { node, args } = signin(DB);
  return { on, running: !!up?.background, dashboard: !!up, current: !up?.background || up.stamp === stamp(), startsAtSignIn: hasEntry(system()), files: [node, ...args.slice(0, 1)].every(f => existsSync(f)) };
}
const said = (e: any) => { throw new Stop(String(e?.message ?? e).split('\n')[0]); };
export default [
  { name: 'background', group: 'START', lines: [['background', 'Show whether real-time alerts are on'], ['background on | off', 'Tell you at once when something needs you, from the background'], ['background test', 'Show a made-up alert, to see that they reach you']],
    more: 'While it is on, KAUTION starts when you sign in, with no window, and tells you within seconds when an agent does something that needs you: a notification, and the band in Claude Code and Codex. While it is off, nothing is told as it happens; the dashboard still lists everything. Turn it off before you uninstall KAUTION: npm does not take the sign-in entry away.',
    opts: { ...JSON_OPT }, examples: ['kaution background', 'kaution background off', 'kaution background test'],
    async run(c) {
      const [a, more] = c.args, say = (x: string) => c.t.write(x + '\n');
      if (more || a !== undefined && !/^(on|off|test)$/.test(a)) throw new Stop('Use: kaution background, or with on, off or test.');
      if (a === undefined) {
        const s = await state(c);
        return out(c, s, () => { head(c, 'Real-time alerts');
          show(c, [{ h: 'What' }, { h: 'State', grow: true }], [['Real-time alerts', s.on ? { v: 'on', c: 'green' } : 'off'], ['Running now', s.running ? s.current ? 'yes' : { v: 'yes, an older version', c: 'yellow' } : s.on && s.dashboard ? 'waits: KAUTION is open in a terminal' : 'no'], ['Starts when you sign in', s.startsAtSignIn ? s.files ? 'yes' : { v: 'yes, but its files have moved', c: 'yellow' } : 'no']], '');
          tip(c, s.on ? s.files ? 'Turn off: kaution background off' : 'Set it right: kaution background on' : 'Turn on: kaution background on'); });
      }
      if (a === 'on') {
        await turnOn(c.db, DB, c.port).catch(said); logAction(c.db, 'Turned on real-time alerts', 'background');
        const up = await running(c.port); say(`On. KAUTION starts when you sign in, and tells you when something needs you.${up && !up.background ? '\nKAUTION is open in a terminal now. It gives the alerts until you stop it, then the background one takes over.' : ''}\nSee that it reaches you: kaution background test`); return;
      }
      if (a === 'off') { await turnOff(c.db, DB, c.port).catch(said); logAction(c.db, 'Turned off real-time alerts', 'background'); say('Off. Nothing is told as it happens, and KAUTION no longer starts when you sign in. The dashboard still lists every alert: kaution open'); return; }
      if (!isOn(c.db)) throw new Stop('Real-time alerts are off. Turn them on first: kaution background on');
      const r = await tryIt(c.port); if (!r.ok) throw new Stop(`The notification could not be shown: ${r.why}`);
      say('Sent. If you don’t see it, look at your system’s notification settings and at Do not disturb.');
    } },
] satisfies Command[] as Command[];
export const tryIt = (port: number) => notify({ title: 'This is a test alert', body: 'Real alerts name the agent and the project.', link: `http://localhost:${port}/#/triage` });
