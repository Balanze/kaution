// `kaution mcp`: which projects connected agents may read. Off at first. On, it shares only the projects you choose, and new
// ones stay out; sharing every project is a separate choice. Projects set to Restricted are never shared.
import { resolve } from 'node:path';
import { logAction } from '../auditlog.ts';
import { connectWays, launch } from '../launch.ts';
import { runMcp } from '../mcp.ts';
import { allOn, chosen, closedProjects, isClosed, isLeftOut, isShared, kept, readable, reads, restricted, setAll, setChosen, setIncluded, setShared, warning } from '../memory.ts';
import { scan } from '../scan.ts';
import { ago, clean, paint, stamp, type Cell } from '../term.ts';
import { agentName, findProject, head, JSON_OPT, LIMIT, limit, nameOf, needPerson, out, s, show, Stop, sure, tip, type Command, type Ctx } from './kit.ts';

const list = (c: Ctx, l: string[]) => l.map(p => nameOf(c.db, p)).join(', ');
const said = (c: Ctx): 'all' | 'chosen' | 'off' => allOn(c.db) ? 'all' : chosen(c.db).length ? 'chosen' : 'off';

function status(c: Ctx) {
  const st = said(c), may = [...readable(c.db)], was = kept(c.db), k = c.api.connector(), using = k.agents.filter(a => a.setUp || a.last), left = c.db.prepare('SELECT project FROM sharing_out').all().map((r: any) => r.project), shut = [...closedProjects(c.db)];
  out(c, { state: st, projects: may, blocked: left, restricted: shut, whenTurnedOn: st === 'off' ? was.all ? 'all' : was.projects : null, agents: using.map(a => ({ id: a.id, name: a.name, last: a.last })), others: k.others }, () => {
    const t = c.t; head(c, 'Kaution MCP');
    t.write(st === 'off' ? `${paint(t, 'Off', 'yellow')}. No agent can read anything.\n` : st === 'all' ? `${paint(t, 'On', 'green')} for every project, new ones too: ${s(may.length, 'project')}${left.length ? `, ${left.length} blocked` : ''}${shut.length ? `, ${shut.length} Restricted` : ''}.\n` : `${paint(t, 'On', 'green')} for ${s(may.length, 'project')} you chose: ${clean(list(c, may))}. New projects stay out.\n`);
    if (st === 'off' && (was.all || was.projects.length)) t.write(`"kaution mcp on" shares ${was.all ? 'every project' : clean(list(c, was.projects))} again.\n`);
    t.write('\n'); show(c, [{ h: 'Agent', grow: true }, { h: 'Kaution MCP' }, { h: 'Last connected' }], [...using.map(a => [a.name, a.last ? { v: 'connected', c: 'green' as const } : 'added, not started yet', ago(a.last)] as Cell[]), ...k.others.map(o => [o.name, { v: 'connected', c: 'green' as const }, ago(o.last)] as Cell[])], 'No agent has it yet. Add it: kaution mcp setup');
    tip(c, 'Choose projects: kaution mcp projects, then kaution mcp allow <project>. Read-only, masked, and every read is recorded: kaution mcp reads');
  });
}

const rowsOf = (c: Ctx) => { const st = said(c); return c.api.projects().filter((p: any) => p.sessions).map((p: any) => ({ name: nameOf(c.db, p.path)!, path: p.path as string, state: isClosed(c.db, p.path) ? 'restricted' : isShared(c.db, p.path) ? 'allowed' : st === 'all' || isLeftOut(c.db, p.path) ? 'blocked' : 'not allowed', sessions: p.sessions as number, restrictedSessions: restricted(c.db, p.path), last: p.last as number, reads: (c.db.prepare('SELECT count(*) n FROM memory_reads WHERE project=?').get(p.path) as any).n as number })); };
const STATE: Record<string, Cell> = { allowed: { v: 'allowed', c: 'green' }, blocked: { v: 'blocked', c: 'yellow' }, restricted: { v: 'restricted', c: 'red' }, 'not allowed': 'not allowed' };
const drawProjects = (c: Ctx, rows: ReturnType<typeof rowsOf>, numbered = false) => show(c, [...(numbered ? [{ h: 'No', right: true }] : []), { h: 'Project', grow: true }, { h: 'Agents may read it' }, { h: 'Sessions', right: true }, { h: 'Held back', right: true, drop: 1 }, { h: 'Last used', drop: 2 }, { h: 'Reads', right: true, drop: 1 }],
  rows.map((p: any, i: number) => [...(numbered ? [i + 1] : []), p.name, STATE[p.state], p.sessions, p.restrictedSessions || null, ago(p.last), p.reads]), 'No projects recorded yet.');

const noteAllow = (c: Ctx, l: string[]) => { for (const p of l) logAction(c.db, 'Let connected agents read a project', p); };
const added = (c: Ctx) => tip(c, 'Add it to an agent if you have not yet: kaution mcp setup');

async function allow(c: Ctx, names: string[]) {
  if (c.flags.all) {
    if (names.length || c.flags.only) throw new Stop('Give project names or --all, not both.');
    if (allOn(c.db)) return c.t.write('Every project is already shared.\n');
    if (!await sure(c, warning(c.db, null), 'Share every project?')) return c.t.write('Nothing changed.\n');
    setAll(c.db, true); logAction(c.db, 'Turned on Kaution MCP', 'every project'); c.t.write('Every project is shared, new ones too.\n'); return added(c);
  }
  if (!names.length) throw new Stop('Which project? Type names from "kaution mcp projects", or --all for every one.');
  const want = [...new Set(names.map(n => findProject(c.db, n)))], shut = want.filter(p => isClosed(c.db, p));
  if (shut.length) throw new Stop(`${list(c, shut)} is set to Restricted, so it is never shared. Change its label on its page in the dashboard first.`);
  if (allOn(c.db) && !c.flags.only) { const out = want.filter(p => !isShared(c.db, p)); if (!out.length) return c.t.write('Already shared: every project is.\n'); if (!await sure(c, warning(c.db, out), 'Share it again?')) return c.t.write('Nothing changed.\n'); for (const p of out) setIncluded(c.db, p, true); noteAllow(c, out); return c.t.write(`Shared again: ${clean(list(c, out))}.\n`); }
  // off: what was chosen before comes back with it, and the question names them all
  const now = c.flags.only ? [] : said(c) === 'off' ? kept(c.db).projects : chosen(c.db).filter(p => isShared(c.db, p)), all = [...new Set([...now, ...want])];
  if (!c.flags.only && said(c) === 'chosen' && want.every(p => isShared(c.db, p))) return c.t.write(`Already shared: ${clean(list(c, want))}.\n`);
  if (!await sure(c, warning(c.db, all), all.length === 1 ? 'Share it?' : 'Share these?')) return c.t.write('Nothing changed.\n');
  setChosen(c.db, all); noteAllow(c, all.filter(p => !now.includes(p) || said(c) === 'off')); c.t.write(`Connected agents may read: ${clean(list(c, all))}. Nothing else.\n`); added(c);
}
function block(c: Ctx, names: string[]) {
  if (!names.length) throw new Stop('Which project? Type names from "kaution mcp projects". To stop sharing altogether: kaution mcp off');
  for (const p of [...new Set(names.map(n => findProject(c.db, n)))]) { setIncluded(c.db, p, false); logAction(c.db, 'Left a project out of the connector', p); c.t.write(`No agent can read ${clean(nameOf(c.db, p))} any more.\n`); }
}
async function on(c: Ctx) {
  if (said(c) !== 'off') { c.t.write('It is already on.\n'); return status(c); }
  const was = kept(c.db);
  if (was.all) { c.flags.all = true; return allow(c, []); }
  if (was.projects.length) { if (!await sure(c, warning(c.db, was.projects), 'Turn it on?')) return c.t.write('Nothing changed.\n'); setChosen(c.db, was.projects); logAction(c.db, 'Turned on Kaution MCP', list(c, was.projects)); return c.t.write(`On for ${clean(list(c, was.projects))}. Nothing else.\n`); }
  needPerson(c);
  const rows = rowsOf(c).filter((p: any) => p.state !== 'restricted'); if (!rows.length) throw new Stop('There is no project to share yet.');
  drawProjects(c, rows, true); const a = (await c.ask('Which may connected agents read? Numbers, such as 1 3 (Enter for none): ')).trim(); if (!a) return c.t.write('Nothing changed.\n');
  const picked = a.split(/[\s,]+/).map(x => rows[Number(x) - 1]); if (picked.some(p => !p)) throw new Stop(`Those are not all numbers from 1 to ${rows.length}.`);
  return allow(c, picked.map((p: any) => p.path));
}
const off = (c: Ctx) => { if (said(c) === 'off') return c.t.write('It is already off.\n'); setAll(c.db, false); logAction(c.db, 'Turned off Kaution MCP', 'every project'); c.t.write('Off. No agent can read anything. Your choice of projects is kept for "kaution mcp on".\n'); };
const readList = (c: Ctx) => {
  const l = (c.db.prepare('SELECT ts, client, tool, project, session_id session, bytes FROM memory_reads ORDER BY ts DESC LIMIT ?').all(limit(c.flags, 50)) as any[]).reverse();
  out(c, { reads: l.map(r => ({ ...r, time: new Date(r.ts).toISOString() })) }, () => { head(c, 'What agents read through Kaution MCP'); show(c, [{ h: 'When' }, { h: 'Agent' }, { h: 'Asked for', grow: true }, { h: 'Project' }, { h: 'Bytes', right: true, drop: 1 }], l.map(r => [stamp(r.ts), r.client, r.tool, nameOf(c.db, r.project), r.bytes]), 'Nothing has been read yet.'); });
};
function setup(c: Ctx, way?: string) {
  const ways = connectWays(launch()), pick = way ? ways.filter(w => w.id === way) : ways.filter(w => w.id !== 'copilot'); if (!pick.length) throw new Stop(`"${way}" is not a way to add it. Use ${ways.map(w => w.id).join(', ')}.`);
  out(c, { ways: pick.map(w => ({ id: w.id, name: w.name, note: w.note, text: w.text })) }, () => { head(c, 'Add Kaution MCP to an agent');
    for (const w of pick) { c.t.write(`${paint(c.t, w.name, 'bold')}\n${w.note}\n\n`); for (const l of w.text.split('\n')) c.t.write(`  ${paint(c.t, l, 'cyan')}\n`); for (const x of w.examples ?? []) c.t.write(`\n  ${x.name}:\n  ${paint(c.t, x.text, 'cyan')}\n`); c.t.write('\n'); }
    if (said(c) === 'off') tip(c, 'It is off, so an agent that has it can read nothing yet: kaution mcp allow <project>'); });
}

export default [
  { name: 'mcp', group: 'SHARE', lines: [['mcp', 'Show whether agents can read Kaution, and which projects'], ['mcp projects', 'List every project and whether it is shared'], ['mcp allow <project...>', 'Let connected agents read these projects'], ['mcp allow --all', 'Let them read every project, new ones too'], ['mcp block <project...>', 'Stop sharing these projects'], ['mcp on | off', 'Turn sharing on or off, keeping your choice'], ['mcp reads', 'See what agents read, and when'], ['mcp setup', 'Show how to add Kaution to an agent']],
    more: 'Off at first. Turned on, it shares only the projects you choose, and new ones stay out. Projects set to Restricted, what was said in Restricted sessions and real secret values are never shared. Allowing needs a person at a terminal. An agent starts it with "kaution mcp" or "kaution mcp serve".',
    opts: { all: { about: 'With allow: every project, new ones too' }, only: { about: 'With allow: these projects and no others' }, ...LIMIT, ...JSON_OPT }, examples: ['kaution mcp projects', 'kaution mcp allow shop-api docs-site', 'kaution mcp allow shop-api --only', 'kaution mcp block docs-site', 'kaution mcp setup json'],
    run(c) {
      const [a, ...rest] = c.args; if (a !== 'allow' && (c.flags.all || c.flags.only)) throw new Stop('--all and --only go with: kaution mcp allow');
      if (rest.length && !['allow', 'block', 'setup'].includes(a)) throw new Stop(`"mcp ${a}" takes no name. See: kaution help mcp`);
      switch (a) {
        case undefined: return status(c);
        case 'serve': return runMcp(c.db, c.api, { scan: () => scan(c.db), cwd: process.cwd(), version: c.version });
        case 'projects': { const rows = rowsOf(c); return out(c, { state: said(c), projects: rows }, () => { head(c, 'What connected agents may read', said(c) === 'off' ? 'Kaution MCP is off' : ''); drawProjects(c, rows); tip(c, 'Held back: Restricted sessions, never shared. Change it: kaution mcp allow <project>, kaution mcp block <project>'); }); }
        case 'allow': return allow(c, rest); case 'block': return block(c, rest); case 'on': return on(c); case 'off': return off(c); case 'reads': return readList(c); case 'setup': return setup(c, rest[0]);
        default: throw new Stop(`"mcp ${a}" is not a command. See: kaution help mcp`);
      }
    } },
  { name: 'share', group: null, lines: [['share all on|off|status', 'The same as mcp allow --all, mcp off and mcp'], ['share [folder] on|off|status', 'One project']], more: 'The older way to say "kaution mcp". It still works.', opts: {}, examples: ['kaution share . status', 'kaution share all off'],
    async run(c) {
      const act = c.args.find(a => ['on', 'off', 'status'].includes(a)) ?? 'status', folder = c.args.find(a => a !== act);
      if (folder === 'all') { if (act === 'on') { c.flags.all = true; return allow(c, []); } return act === 'off' ? off(c) : status(c); }
      if (act === 'status' && !folder) return status(c);
      const project = findProject(c.db, folder && !/[\\/]/.test(folder) ? folder : resolve(folder ?? '.'));
      if (act === 'off') { setShared(c.db, project, false); logAction(c.db, 'Stopped connected agents reading a project', project); return c.t.write(`Sharing is off for ${clean(project)}.\n`); }
      if (act === 'on') return allow(c, [project]);
      c.t.write(`${clean(project)}: sharing ${isShared(c.db, project) ? 'on' : isClosed(c.db, project) ? 'off, because you set it to Restricted' : 'off'}\n`);
      for (const r of reads(c.db, project).slice(0, 10)) c.t.write(`  ${stamp(r.ts)}  ${clean(r.client)}  ${r.tool}\n`);
    } },
] satisfies Command[] as Command[];
