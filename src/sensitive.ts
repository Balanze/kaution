// Where each sensitive item is stored, how it got there and what it is probably for.
// Local rules only: nothing here is sent anywhere, and only files named in a finding are opened, to see if it is still there.
import { readFileSync, statSync, existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Db } from './db.ts';
import { SECRET, SENSITIVE_PII, locate } from './detect.ts';
import { recomputeLabels } from './labels.ts';
import { isContextPath } from './sources/writer.ts';
import { under, isTemp } from './paths.ts';
import { reviewsOf, verdictOf, dataRef, HIDDEN } from './reviews.ts';
import { inGit, judgeValue, sentTo, sureByType } from './levels.ts';
import { named } from './access.ts';

export type Dirs = { claude: string; codex: string; gemini: string; copilot: string; vscode: string };
export const PURPOSES: Record<string, string> = {
  account: 'A login this project uses', personal: 'A personal or contact detail', test: 'Test data', config: 'App settings', memory: 'Notes for the agent',
  docs: 'Documentation', code: 'Part of the code', typed: 'Something you told the agent', command: 'Used or shown by a command', web: 'From a web page',
  service: 'Returned by a connected tool', temp: 'A temporary working file', unknown: 'Unknown',
};
export const MAX_BYTES = 1 << 20;

const WROTE = /^(Edit|MultiEdit|Write|NotebookEdit|FileChange)$/;
function how(f: any): string {
  if (f.field === 'prompt') return 'typed';
  if (f.field === 'history') return 'history';
  if (f.field === 'context') return 'memory';
  if (f.field === 'file_path' || WROTE.test(f.tool)) return 'wrote';
  if (f.tool === 'Read') return 'read';
  if (/^(Bash|BashOutput|Command|CommandRead|Grep|Glob|Monitor)$/.test(f.tool)) return f.field === 'tool_result' ? 'output' : 'command';
  if (/^Web(Fetch|Search)$|browser|chrome|firecrawl/i.test(f.tool)) return 'web';
  return f.tool ? 'service' : 'unknown';
}

const isTest = (p: string) => /(^|[\\/])(tests?|specs?|__tests__|fixtures?|mocks?|__mocks__|testdata|\w+Tests)[\\/]|[._-](test|spec|mock)s?\.\w+$|Tests?\.\w+$/.test(p);
const kindOf = (p: string) => isContextPath(p) ? 'memory'
  : /(^|[\\/])\.env(\.[\w-]+)?$|\.(json|ya?ml|toml|plist|xcconfig|ini|conf|cfg|properties|tf|tfvars|entitlements)$|\.config\.\w+$/.test(p) ? 'config'
  : /\.(md|mdx|txt|rst|adoc|pdf|html?)$/i.test(p) ? 'docs' : /\.\w{1,6}$/.test(p) ? 'code' : 'unknown';

// A guess. One real-looking file outweighs any number of test files.
export function purposeOf(type: string, masked: string, paths: string[], ways: Set<string>, project = ''): string {
  if (type === 'email' && /@((.*\.)?(example|test|localhost|acme)\b)/.test(masked)) return 'test';
  if (masked === 'AKIA…LE') return 'test'; // AWS's own documentation key
  const lasting = paths.filter(p => !isTemp(p) || (project && under(p, project)));
  if (lasting.length && lasting.every(isTest)) return 'test';
  const kinds = new Set(lasting.filter(p => !isTest(p)).map(kindOf));
  if (ways.has('memory')) kinds.add('memory');
  for (const k of ['config', 'memory', 'docs', 'code']) if (kinds.has(k)) return k;
  if (ways.has('typed') || ways.has('history')) return 'typed';
  if (ways.has('command') || ways.has('output')) return 'command';
  return ways.has('web') ? 'web' : ways.has('service') ? 'service' : paths.length && !lasting.length ? 'temp' : 'unknown';
}

// Sign-in files, session keys, shell captures and databases are never opened, even when a session read one.
export const NEVER = /(^|[\\/])auth\.json$|\.key$|[\\/](shell[-_]snapshots|session-env)[\\/]|\.sqlite(-wal|-shm)?$/;
function look(path: string, type: string, masked: string): { state: string; line?: number } {
  if (!isAbsolute(path) || NEVER.test(path)) return { state: 'unchecked' };
  try {
    const st = statSync(path);
    if (type === 'env_file') return { state: 'there' };
    if (!st.isFile() || st.size > MAX_BYTES) return { state: 'unchecked' };
    const line = locate(readFileSync(path, 'utf8'), type, masked);
    return line ? { state: 'there', line } : { state: 'removed' };
  } catch (e: any) { return { state: e.code === 'ENOENT' ? 'gone' : 'unchecked' }; }
}

export const keyOf = dataRef;

// Every sensitive item, most serious first. `check` also looks at the files and logs on disk.
export function sensitive(db: Db, { project, check }: { project?: string; check?: boolean } = {}): any[] {
  const found = db.prepare(`SELECT f.type, f.masked, f.field, f.ref event, f.sure, f.name, f.session_id sid, s.project_path project, s.agent, e.tool, coalesce(e.target, v.path) target, coalesce(e.ts, v.ts) ts,
      coalesce(nullif(json_extract(t.json, '$.title'), ''), json_extract(t.json, '$.goal'), '') title
    FROM findings f JOIN sessions s ON s.id=f.session_id LEFT JOIN events e ON e.uuid=f.ref LEFT JOIN stories t ON t.session_id=s.id
      LEFT JOIN context_versions v ON f.field='context' AND v.id=(SELECT min(id) FROM context_versions WHERE 'ctx:' || hash = f.ref AND changed_by_session=f.session_id)
    WHERE ?1 IS NULL OR s.project_path=?1 ORDER BY ts`).all(project ?? null) as any[];
  const chapters = new Map<string, number[]>();
  for (const c of db.prepare(`SELECT t.session_id sid, json_extract(c.value, '$.start') start FROM stories t, json_each(t.json, '$.chapters') c
    WHERE t.session_id IN (SELECT session_id FROM findings)`).all() as any[]) (chapters.get(c.sid) ?? chapters.set(c.sid, []).get(c.sid)!).push(c.start);
  const chosen = new Map((db.prepare('SELECT * FROM purposes').all() as any[]).map(p => [keyOf(p.project, p.type, p.masked), p.purpose]));

  const said = reviewsOf(db, 'data'), quiet = new Set((db.prepare('SELECT project, name FROM unflagged').all() as any[]).map(q => JSON.stringify([q.project, q.name])));
  const step = db.prepare("SELECT uuid event, tool, target, coalesce(target, '') || ' ' || coalesce(detail, '') text, detail FROM events WHERE uuid=? AND kind='tool'");
  const items = new Map<string, any>();
  for (const f of found) {
    const k = keyOf(f.project, f.type, f.masked), way = how(f);
    let it = items.get(k);
    if (!it) items.set(k, it = { project: f.project, type: f.type, masked: f.masked, files: new Map(), uses: new Map(), ways: new Set(), last: 0, first: f.ts ?? 0, sure: false, names: new Set(), event: null, calls: [] });
    it.ways.add(way); if ((f.ts ?? 0) >= it.last || !it.event) it.event = f.event; it.last = Math.max(it.last, f.ts ?? 0);
    it.sure ||= f.sure == null ? sureByType(f.type) : !!f.sure; if (f.name) it.names.add(f.name);
    if (f.field === 'tool_input' && f.sure !== 0) it.calls.push(f.event);
    const path = ['wrote', 'read', 'memory'].includes(way) ? f.target : null;
    if (path) { const p = it.files.get(path); if (!p) it.files.set(path, { path, how: way }); else if (way === 'wrote') p.how = way; }
    const chapter = f.ts && way !== 'memory' ? chapters.get(f.sid)?.findLastIndex(t => t <= f.ts) ?? -1 : -1;
    const u = `${f.sid}|${chapter}|${way}`;
    if (!it.uses.has(u)) it.uses.set(u, { session: f.sid, title: f.title, agent: f.agent, how: way, chapter, ts: f.ts, event: f.event });
  }

  // every agent names its log after the session
  const files = check ? (db.prepare('SELECT file FROM ingest_state').all() as any[]).map(r => r.file as string).filter(f => existsSync(f)) : [];
  const logs = new Map<string, boolean>();
  const hasLog = (sid: string) => { if (!logs.has(sid)) logs.set(sid, files.some(f => f.includes(sid))); return logs.get(sid); };
  const rank = (i: any) => i.purpose === 'test' ? 0 : SECRET.has(i.type) ? 3 : SENSITIVE_PII.has(i.type) ? 2 : 1;
  return [...items].map(([k, { ways, ...i }]) => {
    const files = [...i.files.values()], mine = chosen.get(k), fixed = said.get(k)?.verdict === 'fixed'; // one marked fixed is always looked at, so it can't hide while still there
    const { names, calls, ...rest } = i, skip = [...names].find(n => quiet.has(JSON.stringify([i.project ?? '', n])));
    const sends = i.sure && SECRET.has(i.type) ? sentTo(i.masked, calls.slice(-200).flatMap((id: string) => { const e = step.get(id) as any; return e ? [{ event: e.event, tool: e.tool ?? '', text: e.text, runs: named(e.tool ?? '', e.target, e.detail).filter(([a]) => a === 'run').map(([, t]) => t) }] : []; })) : [];
    return { ...rest, names: [...names], skip, sends, hidden: i.masked === HIDDEN, purpose: mine ?? purposeOf(i.type, i.masked, files.map(f => f.path), ways, i.project ?? ''), chosen: !!mine,
      files: files.map(f => check || fixed || (i.sure && SECRET.has(i.type) && !skip) ? { ...f, ...look(f.path, i.type, i.masked) } : f),
      uses: [...i.uses.values()].map((u: any) => check ? { ...u, log: hasLog(u.session) } : u) };
  }).map(i => ({ ...i, rank: rank(i), there: i.files.some((f: any) => f.state === 'there' && i.type !== 'env_file') })) // an .env file being there is no problem in itself
    .map(({ skip, ...i }) => { const ref = keyOf(i.project, i.type, i.masked), files = i.files.filter((f: any) => f.state === 'there');
      const j = judgeValue({ type: i.type, masked: i.masked, sure: i.sure, purpose: i.purpose, test: i.purpose === 'test', quiet: skip, sends: i.sends, shared: i.type === 'env_file' ? null : files.find((f: any) => inGit(f.path))?.path ?? null });
      return { ...i, ref, level: j.level, why: j.why, event: j.event ?? i.event, verdict: verdictOf(said.get(ref), { ...i, level: j.level }) }; })
    .sort((a, b) => b.rank - a.rank || +b.there - +a.there || b.last - a.last);
}

export function setPurpose(db: Db, project: string | null, type: string, masked: string, purpose: string | null): void {
  if (typeof type !== 'string' || typeof masked !== 'string') throw new Error('bad item');
  if (!purpose) db.prepare('DELETE FROM purposes WHERE project=? AND type=? AND masked=?').run(project ?? '', type, masked);
  else {
    if (!Object.hasOwn(PURPOSES, purpose)) throw new Error('bad purpose');
    db.prepare('INSERT OR REPLACE INTO purposes VALUES (?, ?, ?, ?)').run(project ?? '', type, masked, purpose);
  }
  recomputeLabels(db);
}
