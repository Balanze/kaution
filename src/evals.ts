// How well each agent, model and project did, from what was recorded: no grading by another model.
// Whether the work held up: its last test or build, the lines still in the files, files a later request had done again, and
// your own rating. How it went: one-shot, failed steps, retries.
// one-shot: a session with one request and no failed step. retry: the same tool on the same target again after it failed.
import type { Db } from './db.ts';
import { type Range, where } from './filters.ts';
import { isCode } from './paths.ts';

const DAY = 86_400_000;
export type Tested = 'passed' | 'failed' | 'untested' | 'unrecorded';

// For each session that changed code: how its last test or build after the last change ended. Null for one that changed none.
// untested: none ran after it. unrecorded: one ran but its result isn't in the log, or this agent never records its commands.
function tested(db: Db, ids: Set<string>, agentOf: Map<string, string>): Map<string, Tested> {
  const lastEdit = new Map<string, number>(), checks = new Map<string, { ts: number; what: string; result: string | null }[]>(), out = new Map<string, Tested>();
  const never = new Set((db.prepare("SELECT uuid FROM events WHERE kind='decision' AND tool IN ('stopped', 'feedback', 'declined') AND uuid LIKE '%:d'").all() as any[]).map(r => String(r.uuid).slice(0, -2)));
  const edit = (sid: string, ts: number, path: string) => { if (ids.has(sid) && ts && path && isCode(path)) lastEdit.set(sid, Math.max(lastEdit.get(sid) ?? 0, ts)); };
  for (const c of db.prepare('SELECT session_id sid, ts, path FROM file_changes').all() as any[]) edit(c.sid, c.ts, c.path);
  const facts = db.prepare('SELECT f.uuid, f.session_id sid, f.ts, f.op, f.what, k.result FROM shell_facts f LEFT JOIN check_results k ON k.uuid=f.uuid ORDER BY f.ts, f.rowid').all() as any[];
  const runs = new Set(facts.filter(f => f.op === 'check').map(f => f.uuid)); // what a test run writes is its report, not the work
  for (const f of facts) if (!never.has(f.uuid) && ids.has(f.sid)) {
    if (f.op === 'check') checks.get(f.sid)?.push({ ts: f.ts, what: f.what, result: f.result }) ?? checks.set(f.sid, [{ ts: f.ts, what: f.what, result: f.result }]);
    else if (!runs.has(f.uuid)) edit(f.sid, f.ts, f.what);
  }
  const tells = new Set((db.prepare("SELECT DISTINCT s.agent FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' AND e.tool IN ('Bash', 'PowerShell', 'Command', 'CommandRead')").all() as any[]).map(r => r.agent));
  for (const [sid, at] of lastEdit) {
    const after = (checks.get(sid) ?? []).filter(c => c.ts >= at), i = after.findLastIndex(c => c.result === 'passed' || c.result === 'failed'),
      known = after.slice(i + 1).some(c => c.what === after[i]?.what) ? undefined : after[i]; // run again since, and that result is unclear
    out.set(sid, known ? known.result as Tested : after.length || !tells.has(agentOf.get(sid)!) ? 'unrecorded' : 'untested');
  }
  return out;
}

type Row = { id: string; agent: string; model: string | null; project: string | null; started: number | null };
export function evals(db: Db, r: Range = {}, now = Date.now()) {
  const [w, a] = where(r);
  const sessions = db.prepare(`SELECT s.id, s.agent, s.model, s.project_path project, s.started FROM sessions s ${w}`).all(...a) as Row[];
  const ids = new Set(sessions.map(s => s.id));
  const ev = new Map<string, any[]>();
  for (const e of db.prepare("SELECT session_id, ts, end_ts, kind, tool, target, failed FROM events WHERE kind IN ('prompt','tool','decision') ORDER BY session_id, ts").all() as any[])
    if (ids.has(e.session_id)) (ev.get(e.session_id) ?? ev.set(e.session_id, []).get(e.session_id)!).push(e);
  const firstEdit = new Map((db.prepare('SELECT session_id, min(ts) t, count(*) n FROM file_changes GROUP BY session_id').all() as any[]).map(x => [x.session_id, x]));
  const tok = new Map((db.prepare('SELECT session_id, sum(in_tok+out_tok+cache_read+cache_create) t, sum(out_tok) o FROM messages GROUP BY session_id').all() as any[]).map(x => [x.session_id, x]));
  const ended = tested(db, ids, new Map(sessions.map(s => [s.id, s.agent]))), rated = new Map((db.prepare('SELECT session_id, good FROM ratings').all() as any[]).map(x => [x.session_id, x.good]));
  // lines are counted a day after they were written, so today's work isn't judged before anyone had time to change it
  const left = new Map((db.prepare(`SELECT session_id, sum(CASE WHEN last < ${now - DAY} THEN added END) added, sum(CASE WHEN last < ${now - DAY} THEN kept END) kept, count(redone) files, sum(redone) redone FROM kept GROUP BY session_id`).all() as any[]).map(x => [x.session_id, x]));
  const per = sessions.map(s => {
    const list = ev.get(s.id) ?? [], tools = list.filter(e => e.kind === 'tool'), prompts = list.filter(e => e.kind === 'prompt');
    const failed = tools.filter(e => e.failed).length, declined = list.filter(e => e.kind === 'decision' && e.tool === 'declined').length;
    let retries = 0;
    tools.forEach((e, i) => { if (e.failed && tools.slice(i + 1, i + 4).some(x => x.tool === e.tool && x.target === e.target)) retries++; });
    const fe = firstEdit.get(s.id), t0 = prompts[0]?.ts ?? s.started, tk = tok.get(s.id);
    return { ...s, prompts: prompts.length, tools: tools.length, failed, declined, retries, oneShot: prompts.length === 1 && !failed,
      changes: fe?.n ?? 0, toFirstEdit: fe && t0 ? Math.max(0, fe.t - t0) : null, tokens: tk?.t ?? 0, out: tk?.o ?? 0,
      tested: ended.get(s.id) ?? null, added: left.get(s.id)?.added ?? 0, kept: left.get(s.id)?.kept ?? 0, files: left.get(s.id)?.files ?? 0, redone: left.get(s.id)?.redone ?? 0, good: rated.get(s.id) ?? null };
  }).filter(s => s.prompts || s.tools);
  const median = (xs: number[]) => { if (!xs.length) return null; const v = [...xs].sort((x, y) => x - y), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
  // Each share comes with what it is out of, so a page can say so and leave out what rests on too little.
  const quality = (l: typeof per) => {
    const n = (k: Tested) => l.filter(s => s.tested === k).length, sum = (k: 'added' | 'kept' | 'files' | 'redone') => l.reduce((x, s) => x + s[k], 0), votes = l.filter(s => s.good != null);
    return { tests: { passed: n('passed'), failed: n('failed'), untested: n('untested'), unrecorded: n('unrecorded') }, lines: { added: sum('added'), kept: sum('kept'), sessions: l.filter(s => s.added).length },
      files: { all: sum('files'), redone: sum('redone'), sessions: l.filter(s => s.files).length }, rated: { all: votes.length, good: votes.filter(s => s.good).length } };
  };
  const steps = (l: typeof per) => { const tools = l.reduce((x, s) => x + s.tools, 0); return { oneShot: l.length ? l.filter(s => s.oneShot).length / l.length : 0, failRate: tools ? l.reduce((x, s) => x + s.failed, 0) / tools : 0, retries: l.reduce((x, s) => x + s.retries, 0), declined: l.reduce((x, s) => x + s.declined, 0), changes: l.reduce((x, s) => x + s.changes, 0) }; };
  const roll = (key: 'agent' | 'model' | 'project') => {
    const g = new Map<string, typeof per>();
    for (const s of per) { const k = s[key] ?? 'unknown'; (g.get(k) ?? g.set(k, []).get(k)!).push(s); }
    return [...g].map(([k, l]) => {
      const tools = l.reduce((x, s) => x + s.tools, 0), failed = l.reduce((x, s) => x + s.failed, 0), changes = l.reduce((x, s) => x + s.changes, 0), tokens = l.reduce((x, s) => x + s.tokens, 0);
      return { key: k, sessions: l.length, oneShot: l.filter(s => s.oneShot).length / l.length, toolCalls: tools, failRate: tools ? failed / tools : 0,
        declined: l.reduce((x, s) => x + s.declined, 0), retries: l.reduce((x, s) => x + s.retries, 0), changes,
        tokensPerChange: changes ? Math.round(tokens / changes) : null, toFirstEdit: median(l.map(s => s.toFirstEdit).filter((x): x is number => x != null)),
        promptsPerSession: l.reduce((x, s) => x + s.prompts, 0) / l.length, ...quality(l) };
    }).sort((x, y) => y.sessions - x.sessions);
  };
  // Every session that changed code, newest first, for the page's timeline and its lists of what to look at
  const titles = db.prepare("SELECT coalesce((SELECT name FROM renames WHERE kind='session' AND id=s.id), title, ai_title, first_prompt) t FROM sessions s WHERE id=?");
  const coded = per.filter(s => s.tested && s.started).sort((x, y) => y.started! - x.started!).slice(0, 1000)
    .map(s => ({ id: s.id, agent: s.agent, started: s.started!, tested: s.tested!, title: String((titles.get(s.id) as any)?.t ?? '').replace(/\s+/g, ' ').slice(0, 120), changes: s.changes, added: s.added, kept: s.added ? s.kept / s.added : null, good: s.good == null ? null : !!s.good }));
  return { sessions: per.length, all: { ...quality(per), ...steps(per) }, coded, byAgent: roll('agent'), byModel: roll('model'), byProject: roll('project'),
    worst: per.filter(s => s.failed).sort((x, y) => y.failed - x.failed).slice(0, 10).map(s => ({ id: s.id, agent: s.agent, project: s.project, failed: s.failed, tools: s.tools })) };
}

// Your rating of a session's work: true good, false not good, null takes it back
export function rate(db: Db, id: string, good: boolean | null, now = Date.now()): void {
  if (!db.prepare('SELECT 1 FROM sessions WHERE id=?').get(id)) throw new Error('That session is not in KAUTION.');
  if (good === null) db.prepare('DELETE FROM ratings WHERE session_id=?').run(id); else db.prepare('INSERT OR REPLACE INTO ratings VALUES (?, ?, ?)').run(id, +good, now);
}
