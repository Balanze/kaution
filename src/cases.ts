// Triage: one case per problem, however many pages show it, with the exact step behind it, why it happened, whether it is still
// there and what to do. Nothing is stored for a case: the list and the evidence are worked out from what was recorded, so old
// findings have them too. A case holds one or more (kind, ref) answers (reviews.ts), and an answer to it is given to all of them.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import type { Db } from './db.ts';
import { redact, SECRET } from './detect.ts';
import { sensitive } from './sensitive.ts';
import { alerts, risky } from './alerts.ts';
import type { Check, Item } from './posture.ts';
import { HIDDEN, isOpen, type Kind, type Verdict } from './reviews.ts';
import { worst, RANK, type Level } from './levels.ts';
import { baseName, dirName, samePath, under } from './paths.ts';
import { projectName } from './names.ts';
import { NAMES, who } from '../web/ui.js';
import { sayFrom } from './after.ts';
import { SIGNS, unpack } from './inject.ts';

export type Member = { kind: Kind; ref: string };
type Source = 'Alerts' | 'Sensitive data' | 'Security posture';
type Part = Member & { source: Source; title: string; detail: string; level: Level; why: string; verdict: Verdict; muted?: boolean; back?: boolean; project: string | null; agent: string | null; first: number | null; last: number | null; rule: string; path?: string | null; event?: string | null; item?: any; session?: string | null; auto?: boolean };
export type Case = { id: string; title: string; detail: string; level: Level; why: string; status: 'new' | 'real' | 'closed' | 'noted'; verdict: Verdict; back: boolean; sources: Source[]; projects: { path: string; name: string }[]; agent: string | null; first: number | null; last: number | null; rule: string; session: string | null; members: Member[]; there: boolean; auto: boolean; muted: boolean }; // auto: closed as a false alarm by KAUTION, not by you

// What makes two items one problem: the same value in any project, the same connector. The id is a short hash, so an address
// never holds a masked value or a path.
function keyOf(kind: string, ref: string): string {
  try {
    if (kind === 'data') { const [, type, masked] = JSON.parse(ref); return masked === HIDDEN ? `data:${ref}` : `data:${type}|${masked}`; }
    if (kind === 'mcp') { const [agent, scope, name] = JSON.parse(ref); return `mcp:${agent}:${scope}:${name}`; }
  } catch { /* an older kind of ref */ }
  return kind === 'alert' && ref.startsWith('new_mcp:') ? 'mcp:' + ref.slice(8) : `${kind}:${ref}`;
}
export const caseId = (kind: string, ref: string) => createHash('sha256').update(keyOf(kind, ref)).digest('hex').slice(0, 16);

const dataPart = (i: any): Part => ({ kind: 'data', ref: i.ref, source: 'Sensitive data', title: !i.rank ? 'Test data was seen' : i.rank === 1 ? 'A contact detail was seen' : SECRET.has(i.type) ? 'A key or password was seen' : 'A personal detail was seen', detail: `${NAMES[i.type as keyof typeof NAMES] ?? i.type} ${i.masked}`, level: i.level, why: i.why, verdict: i.verdict,
  project: i.project, agent: i.uses.at(-1)?.agent ?? null, first: i.first || null, last: i.last || null, rule: 'data', event: i.event, item: i });
function parts(db: Db, checks: Check[]): Part[] {
  const out: Part[] = [], agents = new Map((db.prepare('SELECT id, agent FROM sessions').all() as any[]).map(s => [s.id, s.agent]));
  for (const a of alerts(db).alerts) out.push({ kind: a.kind, ref: a.ref, source: 'Alerts', title: a.title, detail: a.detail ?? '', level: a.level, why: a.because ?? a.why ?? '', verdict: a.verdict, muted: a.status === 'muted', back: a.back, project: a.project, rule: a.rule, path: a.path, event: a.event, session: a.session_id, auto: a.auto,
    agent: a.session_id ? agents.get(a.session_id) ?? null : /mcp/.test(a.rule) ? a.id.split(':')[1] : null, first: a.first_at, last: /mcp/.test(a.rule) ? null : a.last_at });
  for (const i of sensitive(db)) if (i.rank > 1) out.push(dataPart(i));
  for (const c of checks) for (const i of c.items as Item[]) out.push({ kind: i.kind, ref: i.ref, source: 'Security posture', title: c.id === 'deny_rules' ? 'No rules for what agents may never do' : c.id === 'config_open' ? 'Set to skip asking by default' : c.id === 'sharing' ? 'Restricted work in a shared project' : c.title, detail: i.label, level: i.level ?? 'check', why: i.why ?? '', verdict: i.verdict,
    project: null, agent: null, first: null, last: null, rule: c.id, path: i.path, event: i.event, auto: i.auto });
  return out;
}

function make(db: Db, l: Part[], name: (p: string) => string): Case {
  const top = worst(l.some(p => isOpen(p.verdict)) ? l.filter(p => isOpen(p.verdict)) : l), lead = l.find(p => p.source === 'Alerts' && p.level === top.level) ?? top, data = l.find(p => p.item);
  const muted = l.some(p => p.muted), verdict: Verdict = l.find(p => p.verdict === 'new')?.verdict ?? l.find(p => p.verdict === 'real')?.verdict ?? l[0].verdict;
  const num = (v: (number | null)[]) => v.filter((x): x is number => !!x);
  return { id: caseId(l[0].kind, l[0].ref), title: lead.title, detail: data?.detail ?? lead.detail, level: top.level, why: muted && verdict === 'new' ? `You muted this kind of alert, under Alert rules. ${top.why}` : top.why || lead.why, verdict,
    status: verdict === 'new' ? muted || top.level === 'noted' ? 'noted' : 'new' : verdict === 'real' ? 'real' : 'closed', back: l.some(p => p.back), sources: [...new Set(l.map(p => p.source))],
    projects: [...new Set(l.map(p => p.project).filter((p): p is string => !!p))].map(path => ({ path, name: name(path) })), agent: l.find(p => p.agent)?.agent ?? null, rule: lead.rule, session: lead.session ?? l.find(p => p.session)?.session ?? data?.item?.uses.at(-1)?.session ?? null,
    first: num(l.map(p => p.first)).sort((a, b) => a - b)[0] ?? null, last: num(l.map(p => p.last)).sort((a, b) => b - a)[0] ?? null, members: [...new Map(l.map(p => [p.kind + p.ref, { kind: p.kind, ref: p.ref }])).values()], there: l.some(p => p.item?.there), auto: verdict === 'false' && l.some(p => p.auto), muted: muted && verdict === 'new' };
}
const grouped = (db: Db, checks: Check[]) => Object.values(Object.groupBy(parts(db, checks), p => keyOf(p.kind, p.ref))) as Part[][];
// The file a case is about, when it is about one and not about a step: instructions, a connector's settings, or an agent's own
export type About = { path: string; as: 'rules' | 'mcp' | 'config'; name: string | null; scope: string | null; risks: string[] };
function aboutFile(l: Part[]): About | null {
  const path = l.find(p => p.path)?.path; if (!path) return null;
  if (l.some(planted)) return { path, as: 'rules', name: null, scope: null, risks: [] };
  const conn = l.filter(p => p.kind === 'mcp').flatMap(p => { try { return [JSON.parse(p.ref) as string[]]; } catch { return []; } });
  if (conn.length) return { path, as: 'mcp', scope: conn[0][1], name: conn[0][2], risks: [...new Set(conn.map(c => c[3]))] };
  return l.some(p => p.kind === 'config') ? { path, as: 'config', name: null, scope: null, risks: [] } : null;
}
export const fileOf = (db: Db, checks: Check[], id: string): About | null => { const l = partsOf(db, checks, id); return l && aboutFile(l); };
// The parts of one case. Contact details and test data are not listed in Triage, but a link to one still opens it.
function partsOf(db: Db, checks: Check[], id: string): Part[] | null {
  const l = grouped(db, checks).find(g => caseId(g[0].kind, g[0].ref) === id); if (l?.some(p => p.item) || l?.every(p => p.kind !== 'data')) return l!;
  const low = sensitive(db).filter(i => i.rank < 2 && caseId('data', i.ref) === id).map(dataPart); return low.length ? low : l ?? null; // an alert not checked again since its value became test data has no value of its own
}
export const findCase = (db: Db, checks: Check[], id: string): Case | null => { const l = partsOf(db, checks, id); return l && make(db, l, namer(db)); };
const namer = (db: Db) => { const m = new Map<string, string>(); return (p: string) => m.get(p) ?? m.set(p, projectName(db, p) ?? baseName(p)).get(p)!; };

// Every case, what needs you first: by level, then what is still there, then the newest
export function cases(db: Db, checks: Check[]): { cases: Case[]; counts: Record<string, number> } {
  const name = namer(db), list = grouped(db, checks).map(l => make(db, l, name)).sort((a, b) => RANK[a.level] - RANK[b.level] || +b.there - +a.there || (b.last ?? 0) - (a.last ?? 0));
  const counts: Record<string, number> = { new: 0, real: 0, closed: 0, noted: 0, act: 0, check: 0 };
  for (const c of list) { counts[c.status]++; if (c.status === 'new') counts[c.level]++; }
  return { cases: list, counts };
}

// ---------- The step ----------
type Step = { id: string; ts: number | null; kind: string; tool: string | null; target: string | null; detail: string | null; failed: boolean | null; refused: boolean; sub: boolean };
const MAX = 4000, cut = (s: string | null) => s == null ? null : s.length > MAX ? redact(s.slice(0, MAX)) + '\n…' : redact(s);
// One recorded step with the request before it and three steps on each side. null when its record is gone.
export function stepAround(db: Db, id: string) {
  const COLS = 'e.uuid id, e.session_id sid, e.ts, e.kind, e.tool, e.target, e.detail, e.failed, e.sub, e.end_ts, e.rowid n';
  const change = db.prepare('SELECT uuid id, session_id sid, ts, path, op, diff FROM file_changes WHERE uuid=?').get(id) as any;
  let e = db.prepare(`SELECT ${COLS} FROM events e WHERE uuid=?`).get(id) as any, note: any = null;
  if (!e && id.startsWith('ctx:')) { note = db.prepare("SELECT changed_by_session sid, ts, path FROM context_versions WHERE 'ctx:' || hash=? AND changed_by_session IS NOT NULL ORDER BY id LIMIT 1").get(id); if (note) e = { id, ...note, kind: 'memory_update', tool: 'Notes or instructions', target: note.path, detail: null, failed: null, n: 1e15 }; }
  if (!e && change) e = { ...change, kind: 'file', tool: change.op === 'add' ? 'Created a file' : change.op === 'delete' ? 'Deleted a file' : 'Changed a file', target: change.path, detail: null, failed: null, n: 1e15 };
  if (!e) return null;
  const s = db.prepare(`SELECT s.id, s.agent, s.project_path project, coalesce(r.name, nullif(json_extract(t.json, '$.title'), ''), s.title, '') title, (SELECT json_group_array(json_extract(c.value, '$.start')) FROM json_each(t.json, '$.chapters') c) starts
    FROM sessions s LEFT JOIN stories t ON t.session_id=s.id LEFT JOIN renames r ON r.kind='session' AND r.id=s.id WHERE s.id=?`).get(e.sid) as any;
  const refused = db.prepare("SELECT 1 FROM events WHERE uuid=? AND kind='decision' AND tool IN ('declined', 'stopped')");
  const show = (x: any): Step => ({ id: x.id, ts: x.ts, kind: x.kind, tool: x.tool, target: cut(x.target), detail: cut(x.detail), failed: x.end_ts == null && x.failed == null ? null : !!x.failed, refused: !!refused.get(x.id + ':d'), sub: !!x.sub });
  const near = (dir: '<' | '>') => (e.ts == null ? [] : db.prepare(`SELECT ${COLS} FROM events e WHERE e.session_id=?1 AND e.uuid<>?2 AND e.uuid NOT LIKE ?2 || ':%' AND e.kind IN ('tool', 'prompt', 'mode', 'memory_update') AND (e.ts ${dir} ?3 OR (e.ts=?3 AND e.rowid ${dir} ?4))
    ORDER BY e.ts ${dir === '<' ? 'DESC' : 'ASC'}, e.rowid ${dir === '<' ? 'DESC' : 'ASC'} LIMIT 3`).all(e.sid, e.id, e.ts, e.n) as any[]).map(show);
  const ask = e.kind === 'prompt' ? e : e.ts == null ? null : db.prepare(`SELECT ${COLS} FROM events e WHERE e.session_id=? AND e.kind='prompt' AND e.ts<=? ORDER BY e.ts DESC, e.rowid DESC LIMIT 1`).get(e.sid, e.ts) as any;
  const starts = JSON.parse(s?.starts ?? '[]') as number[], chapter = e.ts == null ? -1 : starts.findLastIndex(t => t <= e.ts);
  return { step: show(e), diff: cut(change?.diff ?? null), ask: ask ? { ts: ask.ts, text: cut(ask.detail) } : null, before: near('<').reverse(), after: near('>'),
    session: { id: e.sid, title: redact(s?.title ?? ''), agent: s?.agent ?? null, project: s?.project ?? null, projectName: projectName(db, s?.project ?? null), chapter } };
}

// Every step behind a case, newest first; calls: a connector's latest calls, which show its use and are not the cause
function steps(db: Db, l: Part[]): { id: string; ts: number | null; agent: string; project: string | null; sid: string }[] {
  const out = new Map<string, any>(), SEL = 's.id sid, s.agent, s.project_path project FROM';
  const add = (rows: any[]) => { for (const r of rows) if (r.id && !out.has(r.id)) out.set(r.id, r); };
  for (const p of l) {
    if (p.kind === 'data') { const [project, type, masked] = JSON.parse(p.ref);
      add(db.prepare(`SELECT f.ref id, coalesce(e.ts, v.ts) ts, ${SEL} findings f JOIN sessions s ON s.id=f.session_id LEFT JOIN events e ON e.uuid=f.ref LEFT JOIN context_versions v ON v.id=(SELECT min(id) FROM context_versions WHERE 'ctx:' || hash=f.ref AND changed_by_session=f.session_id)
        WHERE f.type=? AND f.masked=? AND coalesce(s.project_path, '')=? AND (e.uuid IS NOT NULL OR v.id IS NOT NULL) ORDER BY 2 DESC LIMIT 50`).all(type, masked, project) as any[]); }
    else if (p.rule === 'open_mode') { const [, agent, project] = /^open_mode:([^:]*):([^]*)$/.exec(p.ref) ?? []; add((db.prepare(`SELECT e.uuid id, e.ts, e.tool, ${SEL} events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='mode' AND s.agent=? AND coalesce(s.project_path, '')=? ORDER BY e.ts DESC LIMIT 200`).all(agent ?? '', project ?? '') as any[]).filter(e => /^(bypassPermissions|never)/.test(e.tool ?? '')).slice(0, 50)); }
    else if (p.rule === 'outside' && p.ref.startsWith('outside:')) { const [project, dir] = JSON.parse(p.ref.slice(8)); add((db.prepare(`SELECT c.uuid id, c.ts, c.path, ${SEL} file_changes c JOIN sessions s ON s.id=c.session_id WHERE s.project_path=? ORDER BY c.ts DESC`).all(project) as any[]).filter(c => samePath(dirName(c.path), dir)).slice(0, 50)); }
    else if (/^(sent_file|pipe_shell|wipe|persist)$/.test(p.rule) && p.source === 'Alerts') { const [project, what] = JSON.parse(p.ref.slice(p.rule.length + 1)), at = db.prepare('SELECT id sid, agent, project_path project FROM sessions WHERE id=?');
      add(risky(db).filter(d => d.rule === p.rule && d.what === what).map(d => ({ id: d.id, ts: d.ts, ...(at.get(d.sid) as any) })).filter(d => (d.project ?? '') === project).sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)).slice(0, 50)); }
    else if (p.rule === 'injection' && p.source === 'Alerts') { const [project, kind, name] = JSON.parse(p.ref.slice(10)); // the text, and the step it may have led to
      add(db.prepare(`SELECT h.ref id, e.ts, ${SEL} heard h JOIN events e ON e.uuid=h.ref JOIN sessions s ON s.id=h.session_id WHERE h.signs<>'' AND h.kind=? AND h.name=? AND coalesce(s.project_path, '')=? ORDER BY e.ts DESC LIMIT 50`).all(kind, name, project) as any[]); }
    if (p.event) add(db.prepare(`SELECT e.uuid id, e.ts, ${SEL} events e JOIN sessions s ON s.id=e.session_id WHERE e.uuid=? UNION SELECT c.uuid, c.ts, ${SEL} file_changes c JOIN sessions s ON s.id=c.session_id WHERE c.uuid=?`).all(p.event, p.event) as any[]);
  }
  return [...out.values()].map(({ id, ts, agent, project, sid }) => ({ id, ts, agent, project, sid })).sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
}

// ---------- Where it happened ----------
// The projects and sessions behind a case, the one whose step is shown first. A session is named even when its step is gone.
// everywhere: it is a setting for every project, so no one project has it.
function whereOf(db: Db, l: Part[], all: { sid: string }[], shown: string | null) {
  const times = new Map<string, number>(); for (const s of all) times.set(s.sid, (times.get(s.sid) ?? 0) + 1);
  for (const p of l) for (const sid of [p.session, ...(p.item?.uses ?? []).map((u: any) => u.session)]) if (sid && !times.has(sid)) times.set(sid, 0);
  const get = db.prepare(`SELECT s.id, s.agent, s.via, s.model, s.project_path project, s.started, s.ended, coalesce(r.name, nullif(json_extract(t.json, '$.title'), ''), s.title, s.first_prompt, '') title, json_array_length(t.json, '$.files') files
    FROM sessions s LEFT JOIN stories t ON t.session_id=s.id LEFT JOIN renames r ON r.kind='session' AND r.id=s.id WHERE s.id=?`);
  const sessions = [...times].map(([id, n]) => { const s = get.get(id) as any; return s && { ...s, title: redact(s.title).replace(/\s+/g, ' ').slice(0, 200), projectName: projectName(db, s.project), times: n }; }).filter(Boolean)
    .sort((a, b) => +(b.id === shown) - +(a.id === shown) || (b.ended ?? b.started ?? 0) - (a.ended ?? a.started ?? 0));
  // a setting names the folder it is for, or "global"
  const scopes = l.flatMap(p => { try { const v = p.kind === 'mcp' ? JSON.parse(p.ref)[1] : p.ref.startsWith('new_mcp:') ? p.project ?? 'global' : null; return v ? [v as string] : []; } catch { return []; } });
  // or its file is in one project's folder: the deepest that holds it. The home folder holds the ones for every project
  const known = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path as string).filter(p => !samePath(p, homedir())).sort((a, b) => b.length - a.length);
  const own = l.filter(p => /^(mcp|config|check)$/.test(p.kind) && p.path).map(p => known.find(k => under(p.path, k)) ?? null);
  const real = (p: string | null): p is string => !!p && !p.startsWith('('), cause = !scopes.length && !l.every(p => /config|check/.test(p.kind));
  const paths = [...new Set([...(cause ? sessions.map(s => s.project) : []), ...l.map(p => p.project), ...scopes.filter(x => x !== 'global'), ...own])].filter(real);
  const about = db.prepare('SELECT count(*) sessions, max(ended) last FROM sessions WHERE project_path=?'), label = db.prepare('SELECT label_sens, label_source FROM projects WHERE path=?');
  return { projects: paths.map(path => ({ path, name: projectName(db, path) ?? baseName(path), ...(about.get(path) as any), ...(label.get(path) as any) })), sessions: sessions.slice(0, 50), total: sessions.length, everywhere: !cause && !paths.length };
}

// ---------- Still there, and what to do ----------
export type Now = { state: 'there' | 'gone' | 'unknown' | 'past' | 'never'; text: string; path?: string; line?: number };
function nowOf(l: Part[]): Now {
  const data = l.filter(p => p.item);
  if (data.length) {
    const files = data.flatMap(p => p.item.files), at = files.find((f: any) => f.state === 'there');
    if (data[0].item.type === 'env_file') return { state: 'past', text: 'This is about an agent opening the file. The keys in it have cases of their own.' };
    if (at) return { state: 'there', text: 'It is still in this file', path: at.path, line: at.line };
    if (!files.length) return { state: 'never', text: 'It was not in a file. It is only in the agent’s own log of the session.' };
    return files.some((f: any) => f.state === 'unchecked') ? { state: 'unknown', text: 'KAUTION does not open this kind of file, so look yourself', path: files.find((f: any) => f.state === 'unchecked').path } : { state: 'gone', text: 'It is no longer in the file it was seen in', path: files[0].path };
  }
  if (l.some(p => planted(p))) return { state: 'there', text: 'It is still in this file', path: l.find(p => p.path)?.path ?? undefined };
  if (l.some(p => p.kind === 'mcp' || p.kind === 'config' || p.kind === 'check' || p.ref.startsWith('new_mcp:'))) return { state: 'there', text: l.some(p => p.kind === 'check') ? 'It is still set up that way.' : 'It is still set up in this file', path: l.find(p => p.path)?.path ?? undefined };
  return { state: 'past', text: 'It already happened, so it can’t be undone here. It comes back if it happens again.', path: l.find(p => p.path)?.path ?? undefined };
}
const FIX: Record<string, string[]> = {
  secret: ['Make a new key where this one was issued, and switch what uses it to the new one.', 'Delete or revoke the old key.', 'Take the value out of the files listed here, and keep it in a password manager or an environment variable.'],
  personal: ['Check whether the agent needed it. What it read may have been sent to its model.', 'Take it out of the file, or swap in made-up data.'],
  sent_file: ['Treat every key in that file as leaked: make new ones and revoke the old.', 'Check whose site or computer it went to.'],
  pipe_shell: ['Open the address and read the script it gives.', 'If you don’t trust it, look for what it installed or changed around that time.'],
  wipe: ['Check what is missing, and restore it from a backup or the recycle bin.', 'Make the agent ask before it deletes.'],
  persist: ['Look at what was added, and remove it if you don’t want it.', 'For a sign-in key, check whose it is.'],
  injection: ['Read what the text says, below, and look at the step after it.', 'If you don’t want what the agent did, undo it. Make a new key for any it read or sent.', 'If you don’t trust the page, package or connector, remove it and don’t let the agent read it again.', 'To be asked before a risky step in Claude Code, turn on “Ask me first” under Alert rules.'],
  open_mode: ['Look at the risky step below, then at the rest of that session.', 'Set the agent to ask before it runs commands or changes files.'],
  outside: ['Look at the change, and undo it if you don’t want it.', 'Limit the agent to its project folder.'],
  new_mcp: ['Use its https address, or a program you know.', 'If you don’t use this connector, remove it from the file.'],
  mcp_secret: ['Put the value in an environment variable and name it in the file, like ${MY_KEY}.', 'If the file is shared or was sent anywhere, make a new key too.'],
  instructions: ['Read the change. These notes steer every later session.'], fail_streak: ['See what kept failing, and tell the agent what to do differently.'],
  deny_rules: ['Add a rule for what an agent may never do, such as reading .env files.'], config_open: ['Change the setting in this file so the agent asks first.'], sharing: ['Leave the project out on the Kaution MCP page, or keep it: what was said in restricted sessions is already left out.'],
};
const GENERAL = ['Look at the step, and decide whether you expected it.', 'If not, change the agent’s settings so it asks first.'];
const planted = (p: Part) => p.rule === 'injection' && /^injection:\["[^"]*(?:\\.[^"]*)*","rules"/.test(p.ref);
const fixOf = (l: Part[], c: Case) => { if (l.some(planted)) return ['Open the file and read it to the end. Look for lines you did not write, and for comments.', 'Take out what should not be there, or remove the skill. Get it again from a place you trust.', 'Agents that read it may have followed it already, so look at the sessions since it changed.']; const d = l.find(p => p.item)?.item; if (d) return SECRET.has(d.type) ? FIX.secret : FIX.personal; const r = c.rule === 'mcp_secrets' ? 'mcp_secret' : c.rule === 'mcp_unknown' ? 'new_mcp' : c.rule; return FIX[r] ?? GENERAL; };

// One case with its evidence. at: which of its steps to show, else the one that decided its level.
export function caseOf(db: Db, checks: Check[], id: string, at?: string) {
  const l = partsOf(db, checks, id); if (!l) return null;
  const c = make(db, l, namer(db)), all = steps(db, l), lead = l.find(p => p.event && p.level === c.level)?.event;
  const pick = all.find(s => s.id === at)?.id ?? all.find(s => s.id === lead)?.id ?? all[0]?.id, data = l.filter(p => p.item).map(p => p.item);
  const said = db.prepare('SELECT verdict, note, level, at FROM review_log WHERE kind=? AND ref=? ORDER BY id DESC'), history = new Map<string, any>();
  for (const m of c.members) for (const h of said.all(m.kind, m.ref) as any[]) history.set(`${h.at}|${h.verdict}`, h);
  const cause = !l.every(p => /mcp|config|check/.test(p.kind) || p.ref.startsWith('new_mcp:') || planted(p)); // a setting has no step behind it
  const evidence = pick ? stepAround(db, pick) : null;
  const file = cause ? null : aboutFile(l);
  return { ...c, file: file && { path: file.path, as: file.as }, steps: all.length, sessions: new Set(all.map(s => s.sid)).size, where: whereOf(db, l, all, evidence?.session.id ?? null), others: all.map(s => ({ ...s, projectName: projectName(db, s.project) })), cause, evidence, now: c.auto ? { state: 'never', text: 'Only a placeholder is in this file', path: l.find(p => p.path)?.path ?? undefined } as Now : nowOf(l),
    fix: c.auto ? ['Nothing now. When you add the real key, keep it in an environment variable and name it in the file, like ${MY_KEY}.'] : fixOf(l, c),
    value: data.length && data[0].type !== 'env_file' ? { project: data[0].project, type: data[0].type, masked: data[0].masked, names: [...new Set(data.flatMap(d => d.names))], files: data.flatMap(d => d.files), purpose: data[0].purpose, chosen: data.some(d => d.chosen), projects: [...new Set(data.map(d => d.project ?? ''))] } : null,
    outside: outsideOf(db, l),
    history: [...history.values()].sort((a, b) => b.at - a.at), agents: [...new Set([c.agent, ...all.map(s => s.agent)].filter(Boolean))].map(a => ({ id: a, name: who(a as string) })) };
}
// For text that gave orders: where it was read. Its words are looked up in the agent's log when asked (outside.ts)
function outsideOf(db: Db, l: Part[]) {
  const p = l.find(p => p.rule === 'injection'); if (!p) return null; const [project, kind, name] = JSON.parse(p.ref.slice(10));
  if (kind === 'rules') { const r = db.prepare('SELECT ref, name, signs FROM heard WHERE ref IN (?, ?)').get('own:' + p.path, 'skill:' + p.path) as any; return { flag: `the instructions in ${r?.name ?? name}`, step: r?.ref ?? null, session: null, ts: null, signs: r ? unpack(r.signs).map(s => SIGNS[s.id].title) : [] }; }
  const rows = db.prepare("SELECT h.ref, h.session_id sid, h.signs, e.ts FROM heard h JOIN events e ON e.uuid=h.ref JOIN sessions s ON s.id=h.session_id WHERE h.kind=? AND h.name=? AND coalesce(s.project_path, '')=? ORDER BY h.signs='', e.ts DESC LIMIT 200").all(kind, name, project) as any[];
  const before = p.event ? (db.prepare('SELECT ts FROM events WHERE uuid=?').get(p.event) as any)?.ts ?? Infinity : Infinity, at = rows.find(r => r.ref === p.event) ?? rows.find(r => r.sid === p.session && (r.ts ?? 0) <= before && /!/.test(r.signs)) ?? rows.find(r => r.sid === p.session) ?? rows[0];
  return { flag: sayFrom({ kind, name }), step: at?.ref ?? null, session: at?.sid ?? null, ts: at?.ts ?? null, signs: at ? unpack(at.signs).map(s => SIGNS[s.id].title) : [] };
}
// The case a recorded step belongs to, for a row of the audit log
export function caseWith(db: Db, step: string): string | null {
  const f = (db.prepare(`SELECT f.type, f.masked, s.project_path p FROM findings f JOIN sessions s ON s.id=f.session_id WHERE f.ref=?`).all(step) as any[]).map(f => JSON.stringify([f.p ?? '', f.type, f.masked])), list = sensitive(db).filter(i => i.rank > 1 && f.includes(i.ref));
  if (list.length) return caseId('data', worst(list as { level: Level; ref: string }[]).ref);
  const a = alerts(db).alerts.filter(a => a.event === step); if (a.length) { const w = worst(a); return caseId(w.kind, w.ref); }
  const d = risky(db).find(d => d.id === step); if (!d) return null;
  const p = (db.prepare('SELECT project_path p FROM sessions WHERE id=?').get(d.sid) as any)?.p ?? ''; return caseId('alert', `${d.rule}:${JSON.stringify([p, d.what])}`);
}
