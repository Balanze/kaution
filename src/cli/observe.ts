// What agents worked on: projects, agents, sessions, one session, search.
import { alerts } from '../alerts.ts';
import { getStory } from '../story.ts';
import { closedProjects, isShared, readable } from '../memory.ts';
import { ago, clean, fit, paint, stamp, wrap, type Cell } from '../term.ts';
import { agentName, AGENT, code, DATES, filters, findProject, findSession, gate, HELD, head, isOpen, JSON_OPT, LIMIT, limit, nameOf, out, PROJECT, range, s, SEVERITY, shortPath, show, Stop, tip, type Command, type Ctx } from './kit.ts';
import { dur, num } from '../../web/ui.js';

const label = (l: string | null): Cell => l === 'Restricted' ? { v: l, c: 'red' } : l === 'Confidential' ? { v: l, c: 'yellow' } : l;
const line = (c: Ctx, k: string, v: string | null | undefined) => { if (!v) return; const l = wrap(v, Math.max(20, Math.min(c.t.width, 110) - 12)); c.t.write(l.map((x, i) => `${paint(c.t, (i ? '' : k).padEnd(11), 'dim')} ${x}`).join('\n') + '\n'); };
const title = (c: Ctx, x: string) => c.t.write(`\n${paint(c.t, x, 'bold')}\n`);

const sessionRows = (c: Ctx, list: any[]) => { const g = gate(c); const rows = list.map(x => ({ id: x.id as string, code: code(x.id), agent: x.agent as string, project: x.project as string | null, projectName: nameOf(c.db, x.project), title: g.ok(x.project, x.id) ? (x.title || x.goal || x.snippet || '') as string : HELD, started: x.started as number, ended: x.ended as number, label: x.label_sens as string | null })); return { rows, say: g.say }; };
const drawSessions = (c: Ctx, rows: ReturnType<typeof sessionRows>['rows'], none: string) => show(c, [{ h: 'Id' }, { h: 'Last active' }, { h: 'Agent' }, { h: 'Project', drop: 2 }, { h: 'What was asked', grow: true }, { h: 'Label', drop: 3 }],
  rows.map(r => [{ v: r.code, c: 'cyan' }, ago(r.ended ?? r.started), agentName(r.agent), r.projectName, r.title || 'Untitled', label(r.label)]), none);

const state = (c: Ctx, may: Set<string>, shut: Set<string>, p: string) => shut.has(p) ? 'restricted' : may.has(p) ? 'allowed' : 'not allowed';
const SORTS = ['recent', 'name', 'sessions', 'alerts'];
export default [
  { name: 'projects', group: 'OBSERVE', lines: [['projects [name]', 'List all projects, or show one in detail']], opts: { ...AGENT, since: { value: 'when', about: 'Only used since then: 7d, 2026-12-01, …' }, label: { value: 'name', about: 'Only with this label', of: ['Public', 'Internal', 'Confidential', 'Restricted'] },
    mcp: { value: 'state', about: 'Only ones agents may read through Kaution MCP, or may not', of: ['allowed', 'blocked'] }, search: { value: 'text', about: 'Only with this in the name or folder' }, sort: { value: 'by', about: `Order: ${SORTS.join(', ')}`, of: SORTS }, ...LIMIT, ...JSON_OPT },
    examples: ['kaution projects', 'kaution projects shop-api', 'kaution projects --mcp allowed', 'kaution projects --agent codex --since 7d --sort sessions'],
    run(c) {
      const open = alerts(c.db).alerts.filter(isOpen), may = readable(c.db), shut = closedProjects(c.db);
      if (c.args.length) return one(c, findProject(c.db, c.args.join(' ')), open);
      const f = c.flags, from = f.since ? range(f, '7d').from : undefined, agent = f.agent ? filters(c, 'all').agent : undefined, q = f.search?.toLowerCase();
      const all = c.api.projects().filter((p: any) => p.sessions).map((p: any) => ({ name: p.name ?? nameOf(c.db, p.path), path: p.path as string, agents: p.agents as string[], sessions: p.sessions as number, last: p.last as number, alerts: open.filter(a => a.project === p.path).length, label: p.label_sens as string | null, mcp: state(c, may, shut, p.path) }))
        .filter((p: any) => (!agent || p.agents.includes(agent)) && (!from || p.last >= from) && (!f.label || p.label === f.label) && (!f.mcp || (f.mcp === 'allowed') === (p.mcp === 'allowed')) && (!q || `${p.name} ${p.path}`.toLowerCase().includes(q)));
      const by: Record<string, (a: any, b: any) => number> = { recent: (a, b) => b.last - a.last, name: (a, b) => a.name.localeCompare(b.name), sessions: (a, b) => b.sessions - a.sessions, alerts: (a, b) => b.alerts - a.alerts || b.last - a.last };
      all.sort(by[f.sort ?? 'recent']); const list = all.slice(0, limit(f, 50));
      out(c, { total: all.length, projects: list }, () => {
        head(c, s(all.length, 'project'));
        show(c, [{ h: 'Project', grow: true }, { h: 'Agents', grow: true, drop: 2 }, { h: 'Sessions', right: true }, { h: 'Last used' }, { h: 'Alerts', right: true }, { h: 'Label', drop: 3 }, { h: 'Kaution MCP', drop: 1 }],
          list.map((p: any) => [p.name, p.agents.map(agentName).join(', '), p.sessions, ago(p.last), p.alerts ? { v: p.alerts, c: 'red' } : 0, label(p.label), p.mcp === 'allowed' ? { v: p.mcp, c: 'green' } : p.mcp]), 'No project fits.');
        if (list.length < all.length) tip(c, `${all.length - list.length} more: --limit ${all.length}`);
        tip(c, 'One project: kaution projects <name>. What agents may read: kaution mcp projects');
      });
    } },
  { name: 'agents', group: 'OBSERVE', lines: [['agents', 'List agents, their activity, connectors and skills']], opts: { ...JSON_OPT }, examples: ['kaution agents', 'kaution agents --json'],
    run(c) {
      const home = c.api.home(), mcp = c.api.mcp(), skills = c.api.skills(), open = alerts(c.db).alerts.filter(isOpen), ran = new Map((c.db.prepare('SELECT id, agent FROM sessions').all() as any[]).map(r => [r.id, r.agent]));
      const has = (l: any[], id: string) => l.filter(x => x.agent === id || x.readBy?.includes(id)).length;
      const list = home.agents.map((a: any) => ({ id: a.id, name: a.name === a.id ? agentName(a.id) : a.name, read: !!a.read, runsOn: a.under ?? null, sessions: a.sessions, projects: a.projects, last: a.last ?? null, connectors: has(mcp, a.under ?? a.id), skills: has(skills.filter((k: any) => !k.pack), a.under ?? a.id), alerts: open.filter(x => ran.get(x.session_id) === a.id).length }));
      out(c, { agents: list }, () => {
        head(c, s(list.length, 'agent'), 'found on this computer');
        show(c, [{ h: 'Agent', grow: true }, { h: 'Sessions', right: true }, { h: 'Projects', right: true, drop: 2 }, { h: 'Connectors', right: true, drop: 1 }, { h: 'Skills', right: true, drop: 1 }, { h: 'Alerts', right: true }, { h: 'Last used' }],
          list.map((a: any) => [a.name + (a.runsOn ? ` (runs on ${agentName(a.runsOn)})` : a.read ? '' : ' (history not read yet)'), a.sessions, a.projects, a.connectors, a.skills, a.alerts ? { v: a.alerts, c: 'red' } : 0, ago(a.last)]), 'No coding agent was found on this computer.');
        tip(c, 'What each did: kaution audit --agent <name>. Limits to give one: kaution guardrails <name>');
      });
    } },
  { name: 'sessions', group: 'OBSERVE', lines: [['sessions', 'List recent sessions']], opts: { ...PROJECT, ...AGENT, ...DATES, ...LIMIT, ...JSON_OPT }, examples: ['kaution sessions', 'kaution sessions --project . --since 30d', 'kaution sessions --agent codex --limit 100'],
    run(c) {
      const f = filters(c, 'all'), n = limit(c.flags, 20), r = c.api.search({ kind: 'sessions', sort: 'newest', limit: Math.min(n, 500), project: f.project, agent: f.agent, from: f.from, to: f.to } as any), { rows, say } = sessionRows(c, r.sessions);
      out(c, { total: r.total.sessions, sessions: rows }, () => { head(c, s(r.total.sessions, 'session'), f.said); drawSessions(c, rows, 'No session fits.'); if (rows.length < r.total.sessions) tip(c, `${r.total.sessions - rows.length} older: --limit ${Math.min(500, r.total.sessions)}`); tip(c, 'One session: kaution show <id>'); });
      say();
    } },
  { name: 'show', group: 'OBSERVE', lines: [['show <session>', 'Show one session: request, result, files, commands, risks']], more: 'Use an id from "kaution sessions", or the agent\'s own session id. Sensitive values are always masked.', opts: { ...JSON_OPT }, examples: ['kaution show 3fa9c1b', 'kaution show 3fa9c1b --json'],
    run(c) {
      if (!c.args[0]) throw new Stop('Which session? Type an id from: kaution sessions');
      const id = findSession(c.db, c.args[0]), st = getStory(c.db, id); if (!st) throw new Stop('Nothing was asked in that session, so there is nothing to show.');
      const g = gate(c); if (!g.ok(st.project, id)) throw new Stop('No person is at a terminal, and Kaution MCP does not share this session. See: kaution mcp');
      const open = alerts(c.db).alerts.filter(a => a.session_id === id && isOpen(a)), goal = st.claude?.goal ?? st.goal, result = st.claude?.result ?? st.result;
      const ran = (c.db.prepare("SELECT ts, tool, target, failed FROM events WHERE session_id=? AND kind='tool' AND target IS NOT NULL AND (tool IN ('Bash', 'PowerShell', 'Command') OR tool LIKE '%shell%' OR tool LIKE '%terminal%') ORDER BY ts").all(id) as any[]).map(e => ({ at: e.ts, command: e.target as string, failed: !!e.failed }));
      const data = { id, code: code(id), agent: st.agent, project: st.project, title: st.title, model: st.model, started: st.started, ended: st.ended, goal, result, requests: st.chapters.map((x: any) => ({ at: x.start, title: x.title, files: x.files, failed: x.failed })),
        effort: st.effort, files: st.files.map((x: any) => ({ path: x.path, created: x.created, deleted: x.deleted, added: x.added, removed: x.removed })), commands: ran, permissions: st.permissions, alerts: open.map(a => ({ id: code(a.kind + a.ref), severity: a.severity, title: a.title, detail: a.detail })) };
      out(c, data, () => {
        head(c, clean(st.title) || 'Untitled session', data.code);
        line(c, 'Agent', `${agentName(st.agent)}${st.model ? `, ${st.model}` : ''}`); line(c, 'Project', nameOf(c.db, st.project)); line(c, 'When', `${stamp(st.started)} to ${stamp(st.ended)}`);
        line(c, 'Asked', goal); line(c, 'Result', result);
        line(c, 'Effort', `${dur(st.effort.working)} of work, ${num((st.effort.fresh ?? 0) + (st.effort.reread ?? 0) + (st.effort.out ?? 0))} tokens, ${s(st.effort.failed ?? 0, 'failed step')}`);
        const loose = st.permissions?.modes?.filter((m: any) => m.open) ?? []; if (loose.length) c.t.write(`${paint(c.t, 'Permission '.padEnd(11), 'dim')} ${paint(c.t, `ran without asking: ${loose.map((m: any) => clean(m.label)).join(', ')}`, 'yellow')}\n`);
        if (data.requests.length > 1) { title(c, s(data.requests.length, 'request')); show(c, [{ h: 'When' }, { h: 'Request', grow: true }, { h: 'Files', right: true, drop: 1 }, { h: 'Failed', right: true, drop: 1 }], data.requests.slice(-15).map((x: any) => [stamp(x.at), x.title, x.files, x.failed ? { v: x.failed, c: 'red' } : 0]), ''); }
        if (data.files.length) { title(c, s(data.files.length, 'file')); show(c, [{ h: 'File', grow: true, end: true }, { h: 'Added', right: true }, { h: 'Removed', right: true }, { h: 'Note', drop: 1 }], data.files.slice(0, 25).map((x: any) => [shortPath(x.path, st.project), { v: x.added, c: 'green' }, { v: x.removed, c: 'red' }, x.created ? 'new' : x.deleted ? 'deleted' : null]), ''); }
        if (ran.length) { title(c, s(ran.length, 'command')); show(c, [{ h: 'When' }, { h: 'Command', grow: true }, { h: 'Result' }], ran.slice(-15).map(x => [stamp(x.at), x.command, x.failed ? { v: 'failed', c: 'red' } : null]), ''); }
        if (open.length) { title(c, s(open.length, 'open alert')); show(c, [{ h: 'Id' }, { h: 'Severity' }, { h: 'Alert', grow: true }, { h: 'Detail', grow: true }], data.alerts.map(a => [{ v: a.id, c: 'cyan' }, { v: a.severity, c: SEVERITY[a.severity] }, a.title, a.detail]), ''); }
        tip(c, `Every step, in order: kaution audit ${data.code}`);
      });
    } },
  { name: 'search', group: 'OBSERVE', lines: [['search <words>', 'Search every project, session, connector and skill']], more: 'Finds the closest words too. "Quoted words" must match as written, and -word leaves results out.', opts: { kind: { value: 'what', about: 'Only one kind', of: ['projects', 'sessions', 'mcp', 'skills', 'alerts'] }, ...PROJECT, ...AGENT, ...DATES, ...LIMIT, ...JSON_OPT },
    examples: ['kaution search login timeout', 'kaution search deploy --kind sessions --since 30d', 'kaution search stripe --project shop-api'],
    run(c) {
      const q = c.args.join(' ').trim(); if (!q) throw new Stop('What to search for? For example: kaution search login timeout');
      const f = filters(c, 'all'), n = limit(c.flags, 10), r = c.api.search({ q, kind: c.flags.kind ?? 'all', limit: Math.min(n, 500), project: f.project, agent: f.agent, from: f.from, to: f.to } as any), g = gate(c);
      const sessions = r.sessions.map((x: any) => { const ok = g.ok(x.project, x.id); return { id: x.id, code: code(x.id), agent: x.agent, project: x.project, projectName: nameOf(c.db, x.project), title: ok ? x.title || x.snippet : HELD, text: ok ? x.snippet : HELD, ended: x.ended }; });
      const found = { q, total: r.total, sessions, projects: r.projects.map((p: any) => ({ name: p.name, path: p.path, sessions: p.sessions, last: p.last })), connectors: r.mcp.map((x: any) => ({ name: x.name, agents: x.agent, source: x.source })), skills: r.skills.map((x: any) => ({ name: x.name, agent: x.agent, source: x.source })),
        alerts: r.alerts.map((x: any) => ({ severity: x.severity, title: x.name, detail: x.project && !g.ok(x.project) ? HELD : x.line, project: x.project })), suggest: r.suggest };
      out(c, found, () => {
        const none = !sessions.length && !found.projects.length && !found.connectors.length && !found.skills.length && !found.alerts.length;
        head(c, none ? `Nothing found for "${clean(q)}"` : `Results for "${clean(q)}"`, f.said);
        const part = (name: string, n: number, shown: number) => { if (c.t.tty) c.t.write(`${paint(c.t, name, 'bold')} ${paint(c.t, n > shown ? `${shown} of ${n}` : String(n), 'dim')}\n`); };
        if (sessions.length) { part('Sessions', r.total.sessions, sessions.length); show(c, [{ h: 'Id' }, { h: 'Last active' }, { h: 'Agent', drop: 2 }, { h: 'Project', drop: 1 }, { h: 'Session', grow: true }, { h: 'Match', grow: true, drop: 3 }], sessions.map((x: any) => [{ v: x.code, c: 'cyan' }, ago(x.ended), agentName(x.agent), x.projectName, x.title || 'Untitled', x.text === x.title ? null : x.text]), ''); }
        if (found.projects.length) { part('Projects', r.total.projects, found.projects.length); show(c, [{ h: 'Project', grow: true }, { h: 'Sessions', right: true }, { h: 'Last used' }], found.projects.map((p: any) => [p.name, p.sessions, ago(p.last)]), ''); }
        if (found.connectors.length) { part('MCP connectors', r.total.mcp, found.connectors.length); show(c, [{ h: 'Connector', grow: true }, { h: 'Agent' }, { h: 'From', grow: true, drop: 1 }], found.connectors.map((x: any) => [x.name, agentName(x.agents), x.source]), ''); }
        if (found.skills.length) { part('Skills', r.total.skills, found.skills.length); show(c, [{ h: 'Skill', grow: true }, { h: 'Agent' }, { h: 'From', grow: true, drop: 1 }], found.skills.map((x: any) => [x.name, agentName(x.agent), x.source]), ''); }
        if (found.alerts.length) { part('Alerts', r.total.alerts, found.alerts.length); show(c, [{ h: 'Severity' }, { h: 'Alert', grow: true }, { h: 'Detail', grow: true }], found.alerts.map((x: any) => [{ v: x.severity, c: SEVERITY[x.severity] }, x.title, x.detail]), ''); }
        if (found.suggest.length) tip(c, `Did you mean ${found.suggest.map(([, w]: [string, string]) => `"${w}"`).join(', ')}?`);
      });
      g.say();
    } },
] satisfies Command[] as Command[];

function one(c: Ctx, path: string, open: any[]) {
  const p = c.api.project(path), mine = open.filter(a => a.project === path); if (!p) throw new Stop('That project is no longer recorded.');
  const { rows, say } = sessionRows(c, p.list.map((x: any) => ({ ...x, project: path })).slice(0, limit(c.flags, 10))), g = gate(c), ok = g.ok(path);
  const by = Object.entries(Object.groupBy(p.list as any[], (x: any) => x.agent as string)).map(([k, l]) => ({ agent: k, sessions: l!.length }));
  const data = { name: p.name ?? nameOf(c.db, path), path, sessions: p.sessions, last: p.last, agents: by, label: p.label_sens, privacy: p.label_priv, files: p.effort.files, working: p.effort.working, sensitiveValues: p.look, ranWithoutAsking: p.open, mcp: p.closed ? 'restricted' : isShared(c.db, path) ? 'allowed' : 'not allowed', readByAgents: p.reads.length,
    alerts: mine.map(a => ({ id: code(a.kind + a.ref), severity: a.severity, title: a.title, detail: ok ? a.detail : HELD })), recent: rows };
  out(c, data, () => {
    head(c, clean(data.name)); line(c, 'Folder', path); line(c, 'Agents', by.map(x => `${agentName(x.agent)} ${x.sessions}`).join(', ')); line(c, 'Last used', `${stamp(p.last)} (${ago(p.last)})`);
    line(c, 'Work', `${s(p.sessions, 'session')}, ${dur(p.effort.working)}, ${s(p.effort.files, 'file')} changed`); line(c, 'Label', `${p.label_sens ?? 'none'}, ${p.label_priv ?? 'none'}`);
    line(c, 'Kaution MCP', data.mcp === 'allowed' ? `connected agents may read it; last ${s(p.reads.length, 'read')} kept` : data.mcp === 'restricted' ? 'never shared: you set it to Restricted' : 'not shared');
    if (mine.length) { title(c, s(mine.length, 'open alert')); show(c, [{ h: 'Id' }, { h: 'Severity' }, { h: 'Alert', grow: true }, { h: 'Detail', grow: true }], data.alerts.map(a => [{ v: a.id, c: 'cyan' }, { v: a.severity, c: SEVERITY[a.severity] }, a.title, a.detail]), ''); }
    title(c, 'Latest sessions'); drawSessions(c, rows, 'None.');
    tip(c, `Everything done here: kaution audit --project ${fit(clean(data.name), 40)} --since 30d`);
  });
  say();
}
