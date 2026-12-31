// `kaution ask-first`: your agents ask you before a dangerous step runs.
import { askAgents, askSetup, turnAsk, type AskAgent } from '../ask-agents.ts';
import { logAction } from '../auditlog.ts';
import { placesOf } from '../inventory.ts';
import { tilde } from '../paths.ts';
import { JSON_OPT, out, show, Stop, tip, type Cell, type Command } from './kit.ts';

const how = (a: AskAgent) => a.can === 'ask' ? 'asks you' : 'only stops it';
const cell = (a: AskAgent): Cell => a.state === 'on' ? { v: 'on', c: 'green' } : a.state === 'old' ? { v: 'on, from an older version', c: 'yellow' } : a.state === 'other' ? { v: 'its file can’t be changed', c: 'yellow' } : 'off';
export default [
  { name: 'ask-first', group: 'START', lines: [['ask-first', 'Show which agents ask you before a dangerous step'], ['ask-first on | off [agent]', 'Have your agents ask you before one runs'], ['ask-first setup', 'What to paste into an agent that is not listed']],
    more: 'It asks about a command that would send out a file of keys, run a download unread, delete a whole folder, or set something to run by itself. It also asks about a risky step that follows a text which gave the agent orders (prompt injection). It never says yes for you. "on" alone turns it on in every agent that can ask. Some agents, such as Codex, can only stop a step: name one to have it stopped, and the agent is told to put it to you. It is a safety net, not a guarantee: a command written in a way it does not know goes ahead.',
    opts: { ...JSON_OPT }, examples: ['kaution ask-first', 'kaution ask-first on', 'kaution ask-first on codex', 'kaution ask-first off'],
    run(c) {
      const [a, who, more] = c.args, p = placesOf(), say = (x: string) => c.t.write(x + '\n');
      if (more || a !== undefined && !/^(on|off|setup)$/.test(a) || a === 'setup' && who) throw new Stop('Use: kaution ask-first, or with on or off and an agent’s name, or with setup.');
      if (a === 'setup') return out(c, { text: askSetup(p) }, () => say(askSetup(p)));
      const { list, rest } = askAgents(p, c.api.home().agents), on = (x: AskAgent) => x.state === 'on' || x.state === 'old';
      if (a === undefined) return out(c, { agents: list, notListed: rest }, () => {
        show(c, [{ h: 'Agent' }, { h: 'Before a dangerous step' }, { h: 'State', grow: true }], list.map(x => [x.name, how(x), cell(x)]), 'No agent it can be set up in was found on this computer.');
        if (rest.length) tip(c, `Not listed: ${rest.map(x => x.name).join(', ')}. You still get the alert. If one has hooks: kaution ask-first setup`);
        tip(c, list.some(on) ? 'Turn off: kaution ask-first off' : 'Turn on: kaution ask-first on');
      });
      const name = who?.toLowerCase(), hit = name === undefined ? null : list.filter(x => x.id === name || x.name.toLowerCase() === name || x.name.toLowerCase().split(/[\s/]+/)[0] === name);
      if (hit && !hit.length) throw new Stop(`"${who}" is not an agent it can be set up in here.${list.length ? ` Use one of: ${list.map(x => x.id).join(', ')}.` : ''} For another one: kaution ask-first setup`);
      const pick = hit ?? list.filter(x => a === 'off' ? on(x) : x.can === 'ask'); // never a stop you did not ask for by name
      if (!pick.length) return say(a === 'off' ? 'It is already off.' : 'No agent that can ask you was found on this computer. See: kaution ask-first');
      let failed = 0;
      for (const x of pick) try {
        if (a === 'off' && !on(x)) { say(`${x.name}: it is already off.`); continue; }
        turnAsk(p, x.id, a === 'on'); logAction(c.db, `Turned ${a} asking first in ${x.name}`, x.file);
        say(a === 'on' ? `${x.name}: on, ${x.can === 'ask' ? 'it asks you' : 'a dangerous step is stopped'}, from the next session you start. ${x.shared ? 'KAUTION’s entry was added to' : 'Added'}: ${tilde(x.file)}${x.note ? `\n  ${x.note}` : ''}` : `${x.name}: off. A session that is open may keep asking until you restart it.`);
      } catch (e: any) { failed++; c.t.note(`${x.name}: ${e.message}`); }
      if (failed) process.exitCode = 1;
      if (a === 'on' && !hit) { const b = list.filter(x => x.can === 'block' && !on(x)); if (b.length) tip(c, `${b.map(x => x.name).join(', ')} can’t ask, only stop a step. To turn that on: kaution ask-first on ${b[0].id}`); }
    } },
] satisfies Command[] as Command[];
