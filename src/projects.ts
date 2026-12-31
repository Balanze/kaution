// Project pages: the saved session stories, added up.
import type { Db } from './db.ts';
import { redact } from './detect.ts';
import { sensitive, type Dirs } from './sensitive.ts';
import { isOpen } from './reviews.ts';
import { AGENTS, who } from '../web/ui.js';
import { detectAgents, type Found } from './agents.ts';
import { projectName, renamed, appName } from './names.ts';
import { slugOf } from './newcomers.ts';
import { digests } from './digest.ts';

function rows(db: Db, project: string | null): any[] {
  const told = digests(db);
  return (db.prepare(`SELECT s.id, s.project_path project, s.agent, s.via, s.id IN (SELECT session_id FROM sessions_gone) gone, s.model, s.started, s.ended, s.label_sens, s.label_priv, s.label_source,
      r.name title,
      EXISTS (SELECT 1 FROM events WHERE session_id=s.id AND kind='mode' AND (tool='bypassPermissions' OR tool LIKE 'never|danger-full-access|%')) open, c.json claude
    FROM sessions s LEFT JOIN renames r ON r.kind='session' AND r.id=s.id LEFT JOIN summaries c ON c.scope='session' AND c.id=s.id
    WHERE s.project_path IS NOT NULL AND (?1 IS NULL OR s.project_path=?1) ORDER BY s.started DESC`).all(project) as any[]).map(r => {
    const c = r.claude ? JSON.parse(r.claude) : {}, t = told.get(r.id);
    return { ...r, title: r.title ?? t?.title ?? null, goal: c.goal ?? t?.goal ?? null, result: c.result ?? t?.result ?? null, effort: { ...t?.effort }, chapters: t?.chapters.length ?? 0, claude: undefined };
  });
}

function total(sessions: any[]) {
  const sum = (k: string) => sessions.reduce((a, s) => a + (s.effort[k] ?? 0), 0), timed = sessions.filter(s => s.effort.cpu != null);
  return { ...Object.fromEntries(['working', 'waiting', 'out', 'fresh', 'reread', 'calls', 'bytes', 'logBytes', 'files', 'failed'].map(k => [k, sum(k)])),
    cpu: timed.length ? sum('cpu') : null, rss: timed.length ? Math.max(...timed.map(s => s.effort.rss ?? 0)) : null, folder: null };
}

const toLook = (i: any) => i.rank > 1 && isOpen(i.verdict) && !(i.verdict === 'new' && i.level === 'noted'); // not test data, a weak match or a contact detail, a false alert, ignored or fixed
const groupBy = (list: any[], key: string) => { const m = new Map<string, any[]>(); for (const x of list) (m.get(x[key]) ?? m.set(x[key], []).get(x[key])!).push(x); return m; };

function overview(db: Db, p: any, all: any[], items: any[]) {
  const sessions = all.filter(s => s.chapters); // opened and closed without a request: nothing to show
  const last = Math.max(0, ...all.map(s => s.ended ?? 0));
  // your name for it, else the agent app's; `original` is what it was called before you renamed it
  const name = projectName(db, p.path), mine = renamed(db, 'project', p.path) != null;
  return { path: p.path, name, renamed: mine, original: mine ? appName(db, p.path) : null, label_sens: p.label_sens, label_priv: p.label_priv, label_source: p.label_source, last, sessions: sessions.length, empty: all.length - sessions.length,
    agents: [...new Set(sessions.map(s => s.agent))], goal: sessions.findLast(s => s.goal)?.goal ?? '', result: sessions.filter(s => s.result).sort((a, b) => b.ended - a.ended)[0]?.result ?? '',
    effort: total(sessions), look: items.filter(toLook).length, open: sessions.filter(s => s.open).length, secrets: items.filter(i => i.rank === 3 && toLook(i)).length };
}

// Files changed in each project: one changed in several sessions is still one file.
function filesOf(db: Db, project: string | null = null): Map<string, number> {
  const told = digests(db), by = new Map<string, Set<string>>();
  for (const s of db.prepare('SELECT id, project_path p FROM sessions WHERE ?1 IS NULL OR project_path=?1').all(project) as any[]) { const l = told.get(s.id)?.files; if (l?.length) { const all = by.get(s.p) ?? by.set(s.p, new Set()).get(s.p)!; for (const f of l) all.add(f); } }
  return new Map([...by].map(([p, l]) => [p, l.size]));
}

export function projects(db: Db): any[] {
  const files = filesOf(db);
  const by = groupBy(rows(db, null), 'project'), found = groupBy(sensitive(db), 'project');
  return (db.prepare('SELECT * FROM projects').all() as any[]).map(p => overview(db, p, by.get(p.path) ?? [], found.get(p.path) ?? [])).map(o => ({ ...o, effort: { ...o.effort, files: files.get(o.path) ?? 0 } })).sort((a, b) => b.last - a.last);
}

// The tool an agent runs in when its logs don't say: agents that only come as a command-line program, an app or an editor extension.
const CLI_ONLY = new Set(['gemini', 'aider', 'cline-cli', 'codebuff', 'crush', 'cursor-agent', 'devin', 'droid', 'dsh', 'forge', 'grok', 'hermes', 'kimi',
  'mistral-vibe', 'omp', 'openclaude', 'opencode', 'pi', 'qwen', 'zerostack', 'amp', 'goose', 'openclaw', 'command-code']);
const APP_ONLY: Record<string, string> = { cursor: 'Cursor app', windsurf: 'Windsurf app', kiro: 'Kiro app', zed: 'Zed app', warp: 'Warp app', antigravity: 'Antigravity app' };
const EDITOR_ONLY = new Set(['continue', 'kilo-code', 'amazon-q']);
export const viaOf = (agent: string, via: string | null): string | null => via ?? (CLI_ONLY.has(agent) ? 'CLI' : APP_ONLY[agent] ?? (EDITOR_ONLY.has(agent) ? 'VS Code' : null));
export const isCli = (via: string | null) => !!via && /\bCLI\b/.test(via);

// Agents that only run on another one's engine: no sessions of their own, so they are listed under that agent, and named
// where it matters ("Used by"). Known by their files (host), or by the engine's log naming them as what started it ("Agency CLI").
export function runsUnder(db: Db, found: Found[]): Map<string, string> {
  const told = digests(db), own = new Set((db.prepare('SELECT id, agent FROM sessions WHERE project_path IS NOT NULL').all() as any[]).filter(s => told.get(s.id)?.chapters.length).map(s => s.agent));
  const via = db.prepare('SELECT DISTINCT agent, via FROM sessions WHERE via IS NOT NULL').all() as any[], out = new Map<string, string>();
  for (const a of found) if (a.isNew && !own.has(a.id)) {
    const host = a.host ?? via.find(v => slugOf(v.via) === a.id)?.agent;
    if (host && host !== a.id && found.some(f => f.id === host)) out.set(a.id, host);
  }
  return out;
}

// Agents on this Mac, what each one did, and which projects it worked on.
// known: the agents found, when they were already looked for
export function home(db: Db, dirs?: Dirs, known?: Found[]): any {
  const list = projects(db).filter(p => p.sessions), all = rows(db, null).filter(s => s.chapters), by = groupBy(all, 'agent');
  const found: any[] = known ? [...known] : dirs ? detectAgents(dirs, undefined, undefined, undefined, process.env) : [];
  for (const id of by.keys()) if (!found.some(a => a.id === id)) found.push({ id, name: who(id), read: true, where: null, changed: null, places: [] }); // its folder is gone, its sessions are kept here
  const under = runsUnder(db, found);
  const agents = found.map(a => { // Custom: an agent with no entry in ui.js's AGENTS, found by what it leaves on disk
    const mine = by.get(a.id) ?? [];
    const via = [...groupBy(mine.map(s => ({ ...s, v: viaOf(a.id, s.via) ?? (a.id in AGENTS ? 'Not recorded' : 'Custom') })), 'v')].map(([name, l]) => ({ name, cli: isCli(name), sessions: l.length, last: Math.max(...l.map(s => s.ended ?? 0)) }))
      .sort((x, y) => y.sessions - x.sessions);
    return { ...a, under: under.get(a.id) ?? null, via, cli: via.filter(v => v.cli).reduce((n, v) => n + v.sessions, 0), sessions: mine.length, projects: new Set(mine.map(s => s.project)).size, last: mine.length ? Math.max(...mine.map(s => s.ended ?? 0)) : a.changed, working: total(mine).working, out: total(mine).out };
  }).sort((a, b) => +b.read - +a.read || b.sessions - a.sessions || (b.last ?? 0) - (a.last ?? 0));
  const count = (p: any) => Object.fromEntries([...groupBy(all.filter(s => s.project === p.path), 'agent')].map(([k, v]) => [k, v.length]));
  return { agents, projects: list.map(p => ({ path: p.path, name: p.name, sessions: p.sessions, look: p.look, secrets: p.secrets, by: count(p) }))
    .sort((a, b) => b.sessions - a.sessions || String(Object.keys(a.by)).localeCompare(String(Object.keys(b.by)))) };
}

export function project(db: Db, path: string): any {
  const p = db.prepare('SELECT * FROM projects WHERE path=?').get(path) as any;
  if (!p) return null;
  const all = rows(db, path), items = sensitive(db, { project: path }), o = overview(db, p, all, items);
  const n = new Map<string, number>();
  for (const i of items) if (toLook(i)) for (const id of new Set(i.uses.map((u: any) => u.session)) as Set<string>) n.set(id, (n.get(id) ?? 0) + 1);
  // a session can run for days, so each chapter counts on the day it began
  const days = new Map<number, any>();
  for (const c of db.prepare(`SELECT json_extract(c.value, '$.start') start, json_extract(c.value, '$.working') working, json_extract(c.value, '$.out') out, json_extract(c.value, '$.cpu') cpu, json_extract(c.value, '$.files') files
    FROM stories t JOIN sessions s ON s.id=t.session_id, json_each(t.json, '$.chapters') c WHERE s.project_path=?`).all(path) as any[]) {
    const day = new Date(c.start).setHours(0, 0, 0, 0), d = days.get(day) ?? days.set(day, { day, working: 0, out: 0, cpu: null, files: 0 }).get(day);
    d.working += c.working; d.out += c.out; d.files += c.files; if (c.cpu != null) d.cpu = (d.cpu ?? 0) + c.cpu;
  }
  return { ...o, effort: { ...o.effort, files: filesOf(db, path).get(path) ?? 0 }, days: [...days.values()].sort((a, b) => a.day - b.day),
    list: all.filter(s => s.chapters).map(s => ({ ...s, title: redact(s.title), look: n.get(s.id) ?? 0 })) };
}
