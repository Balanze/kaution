// Turns one session's rows into the story the dashboard shows. One object feeds all three views, and it is
// saved, so a session stays readable after the agent deletes its log. Everything in it is already masked.
import { goneOf } from './gone.ts';
import type { Db } from './db.ts';
import { redact } from './detect.ts';
import { contextAt } from './context.ts';
import { sensitive, keyOf } from './sensitive.ts';
import { lineDiff, hunks } from '../web/diff.js';
import { samePath, under } from './paths.ts';
import { projectName, renamed } from './names.ts';
import { COWORK } from './sources/others.ts';

const VERSION = 7; // raise when the shape or rules below change: saved stories are then rebuilt
const AWAY = 10 * 60_000; // a longer silence means the Mac slept or a prompt sat unanswered, not work
const MAX_DIFF_LINES = 400;
export const OPEN = /^(bypassPermissions|never\|danger-full-access\b)/; // settings under which nothing asks you first

const GROUPS: [string, RegExp][] = [
  ['changed', /^(Edit|MultiEdit|Write|NotebookEdit|FileChange)$/], ['ran', /^(Bash|PowerShell|Command|BashOutput|KillShell|Monitor)$/],
  ['read', /^(Read|Grep|Glob|LS|CommandRead)$/], ['web', /^(WebFetch|WebSearch)$|browser|chrome|firecrawl/i],
  ['delegated', /^(Agent|Task)$/], ['skill', /^Skill$/], ['asked', /^(AskUserQuestion|ExitPlanMode)$/],
];
export const groupOf = (tool: string) => GROUPS.find(([, re]) => re.test(tool))?.[0] ?? 'other';
const plain = (t: string) => t.replace(/@"[^"]*[\\/]([^"\\/]+)"/g, '$1').replace(/@\S*[\\/](\S+)/g, '$1').replace(/```[\s\S]*?```/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(^|\s)[#>|]+(?=\s)/g, '$1').replace(/\*\*|`/g, '').replace(/[ \t]+/g, ' ').trim();

// The first whole sentences that fit; falls back to a cut at a word. A request can be pasted whole as one code block: then
// what is in the block is the request.
export function opening(text: string, n: number): string {
  return (cut(text, n) || cut(text.replace(/^\s*```.*$/gm, '').replace(/^#+ .*\n+(?=\S)/gm, ''), n)).replace(/^[a-z](?![A-Z])/, c => c.toUpperCase()); // not iOS, iPhone
}
function cut(text: string, n: number): string {
  const t = plain(text).split(/\n\s*\n|\n[-*\d]/).map(p => p.replace(/\s+/g, ' ').trim()).find(p => p.length > 3) ?? '';
  if (t.length <= n) return t;
  let out = '';
  for (const s of t.match(/\S[\s\S]*?[.!?]+(?=\s|$)/g) ?? []) { if ((out + ' ' + s).length > n) break; out += ' ' + s; }
  return out.trim() || t.slice(0, n).replace(/\s+\S*$/, '') + '…';
}

// A stored edit as [op, line] pairs. '@@' lines only say where in the file it was.
const editLines = (diff: string) => diff.split('\n').filter(l => l && !l.startsWith('@@')).map(l => /^[+-]/.test(l) ? [l[0], l.slice(1)] : [' ', l.replace(/^ /, '')]);

export type Chapter = {
  step: string | null; title: string; kind: string; request: string; start: number; end: number; working: number; waiting: number;
  out: number; fresh: number; reread: number; calls: number; cpu: number | null; rss: number | null; files: number; bytes: number; failed: number;
  decisions: any[]; items: any[]; alerts: any[];
};

export function buildStory(db: Db, id: string): any {
  const all = (sql: string) => db.prepare(sql).all(id) as any[];
  const s = db.prepare('SELECT * FROM sessions WHERE id=?').get(id) as any;
  const events = all("SELECT rowid, * FROM events WHERE session_id=? AND ts IS NOT NULL ORDER BY ts, rowid");
  const messages = all('SELECT ts, out_tok, in_tok + cache_create fresh, cache_read FROM messages WHERE session_id=? AND ts IS NOT NULL ORDER BY ts');
  const samples = all('SELECT ts, rss_kb, cpu_delta, cpu_pct FROM resource_samples WHERE session_id=? ORDER BY ts');
  const changes = all('SELECT uuid, ts, path, op, diff, bytes FROM file_changes WHERE session_id=? ORDER BY ts');
  const findings = all(`SELECT f.type, f.masked, f.field, f.ref, coalesce(e.ts, 0) ts, e.tool, e.target FROM findings f
    LEFT JOIN events e ON e.uuid=f.ref WHERE f.session_id=? AND f.field != 'history' ORDER BY ts`);

  // ---- files written by commands, and tests and builds. A command you refused never ran.
  const never = new Set(events.filter(e => e.kind === 'decision' && e.uuid.endsWith(':d') && ['stopped', 'feedback', 'declined'].includes(e.tool)).map(e => e.uuid.slice(0, -2)));
  const facts = all('SELECT f.uuid, f.ts, f.op, f.what, e.end_ts, k.result, k.bad, k.good FROM shell_facts f LEFT JOIN events e ON e.uuid=f.uuid LEFT JOIN check_results k ON k.uuid=f.uuid WHERE f.session_id=? ORDER BY f.ts, f.rowid').filter(f => !never.has(f.uuid));
  const byShell = facts.filter(f => f.op === 'write').map(f => ({ ts: f.ts, path: f.what }));
  const checks = facts.filter(f => f.op === 'check').map(f => ({ what: f.what, ts: f.ts, failed: f.result === 'failed' ? true : f.result === 'passed' ? false : null, bad: f.bad, good: f.good }));
  const commands = events.filter(e => e.kind === 'tool' && groupOf(e.tool) === 'ran' && !never.has(e.uuid)).length;

  // ---- chapters: each thing the user asked for starts one
  const opens = (e: any) => e.kind === 'prompt' || e.kind === 'old-prompt' || e.kind === 'command' || (e.kind === 'decision' && (e.tool === 'approved' || e.tool === 'feedback'));
  const flagged = new Set(findings.map(f => f.ref)); // steps something was found in: always listed, so a link to one can show it
  const starts = events.filter(opens);
  if (events.length && (!starts.length || starts[0].ts > events[0].ts)) starts.unshift({ ts: events[0].ts, kind: 'start' });
  let chapters: Chapter[] = starts.map(e => ({
    kind: e.kind === 'decision' ? e.tool : e.kind === 'old-prompt' ? 'prompt' : e.tool === 'shell' ? 'shell' : e.kind,
    title: e.kind === 'start' ? 'Getting started' : e.tool === 'approved' ? 'Carry out the approved plan'
      : e.tool === 'shell' ? `You ran ${cut(e.detail ?? '', 70)}` : e.kind === 'command' ? `${e.tool} ${cut(e.detail ?? '', 60)}`.trim() : opening(e.detail ?? '', 90) || 'Continue',
    step: e.uuid ?? null, request: e.detail ?? '', start: e.ts, end: e.ts, working: 0, waiting: 0, out: 0, fresh: 0, reread: 0, calls: 0, cpu: null, rss: null,
    files: 0, bytes: 0, failed: 0, decisions: [], items: [], alerts: [],
  }));
  // whatever came before the first request belongs to it, unless Claude did work there
  if (chapters[0]?.kind === 'start' && chapters[1] && !messages.some(m => m.ts < chapters[1].start)) chapters.shift();
  const at = (ts: number) => { let i = chapters.length - 1; while (i > 0 && chapters[i].start > ts) i--; return chapters[i]; };

  for (const e of events) {
    const c = at(e.ts);
    if (e.kind === 'reply' && e.detail) c.items.push({ say: e.detail, ts: e.ts, step: e.uuid });
    else if (e.kind === 'decision' && !opens(e)) {
      const d = { what: e.tool, text: e.detail, ts: e.ts };
      c.decisions.push(d); c.items.push({ decision: d });
    } else if (e.kind === 'tool') {
      if (e.failed) c.failed++;
      const g = e.sub ? 'subagent' : groupOf(e.tool);
      let last = c.items.at(-1);
      if (!last?.steps) c.items.push(last = { steps: [] });
      let group = last.steps.find((x: any) => x.group === g);
      if (!group) last.steps.push(group = { group: g, n: 0, failed: 0, list: [] });
      group.n++; if (e.failed) group.failed++;
      if (group.list.length < 60 || flagged.has(e.uuid)) group.list.push({ step: e.uuid, tool: e.tool, text: (e.target ?? '').slice(0, 300), failed: !!e.failed, ms: e.end_ts ? e.end_ts - e.ts : null });
    }
  }
  // "yes"-style prompts or commands that led to nothing are folded into the chapter before
  chapters = chapters.filter((c, i) => i === 0 || c.items.length || messages.some(m => m.ts >= c.start && m.ts < (chapters[i + 1]?.start ?? Infinity)));

  // ---- effort
  for (const m of messages) { const c = at(m.ts); if (c) { c.out += m.out_tok; c.fresh += m.fresh; c.reread += m.cache_read; c.calls++; } }
  for (const f of changes) { const c = at(f.ts); if (c) c.bytes += f.bytes ?? 0; }
  for (const r of samples) {
    const c = at(r.ts); if (!c) continue;
    c.cpu = (c.cpu ?? 0) + (r.cpu_delta ?? 0); c.rss = Math.max(c.rss ?? 0, r.rss_kb);
  }
  chapters.forEach((c, i) => {
    const until = chapters[i + 1]?.start ?? Infinity;
    const mine = events.filter(e => e.ts >= c.start && e.ts < until);
    const asks = mine.filter(e => e.kind === 'tool' && !e.sub && groupOf(e.tool) === 'asked' && e.end_ts).map(e => [e.ts, e.end_ts]);
    const marks = [...new Set([c.start, ...mine.flatMap(e => e.end_ts ? [e.ts, e.end_ts] : [e.ts]), ...messages.filter(m => m.ts >= c.start && m.ts < until).map(m => m.ts)])].sort((a, b) => a - b);
    for (let k = 1; k < marks.length; k++) {
      const gap = marks[k] - marks[k - 1], mid = marks[k - 1] + gap / 2;
      if (asks.some(([a, b]) => mid > a && mid < b)) c.waiting += gap;
      else if (gap <= AWAY) c.working += gap;
    }
    c.end = Math.max(c.start, Math.min(marks.at(-1)!, s.ended ?? Infinity)); // a command left running can finish long after the session
    c.files = new Set([...changes, ...byShell].filter(f => f.ts >= c.start && f.ts < until).map(f => f.path)).size;
  });

  const alerts = findings.map(f => ({ type: f.type, masked: f.masked, field: f.field, where: f.target, tool: f.tool, event: f.ref, ts: f.ts, chapter: f.ts ? chapters.indexOf(at(f.ts)) : -1 }));
  for (const a of alerts) chapters[a.chapter]?.alerts.push(a);

  // ---- before and after
  const versions = new Map(all('SELECT * FROM file_versions WHERE session_id=? ORDER BY first_ts').map(v => [v.path, v]));
  const files: any[] = [...new Set([...versions.keys(), ...changes.map(c => c.path)])].map(path => {
    const v = versions.get(path), known = v && v.after != null && (v.before != null || v.created);
    // logged without the file's full contents: show each edit instead, in order
    const d: any[] = known ? lineDiff(v.before ?? '', v.after) : changes.filter(c => c.path === path).flatMap(c => editLines(c.diff ?? ''));
    const h = known ? hunks(d) : d;
    return { path, created: !!v?.created, deleted: changes.findLast(c => c.path === path)?.op === 'delete', edits: !known,
      added: d.filter(l => l[0] === '+').length, removed: d.filter(l => l[0] === '-').length,
      diff: h.slice(0, MAX_DIFF_LINES), cut: h.length > MAX_DIFF_LINES, inProject: !!s.project_path && under(path, s.project_path) };
  });

  // A file only commands wrote: its name is known, not what is in it. One made and removed again was never a result.
  const left = new Map<string, boolean>();
  for (const f of facts) if (f.op === 'write') { const k = [...left.keys()].find(p => samePath(p, f.what)) ?? f.what; left.set(k, true); }
    else if (f.op === 'delete') for (const p of left.keys()) if (samePath(p, f.what) || under(p, f.what)) left.set(p, false);
  for (const [path, there] of left) if (there && !files.some(f => samePath(f.path, path)))
    files.push({ path, created: false, deleted: false, edits: true, added: 0, removed: 0, diff: [], cut: false, inProject: !!s.project_path && under(path, s.project_path), shell: true });

  const perMinute = (rows: any[], add: (into: any[], r: any) => void, zero: any[]) => {
    const m = new Map<number, any[]>();
    for (const r of rows) { const k = Math.floor(r.ts / 60_000) * 60_000; let v = m.get(k); if (!v) m.set(k, v = [k, ...zero]); add(v, r); }
    return [...m.values()];
  };
  // ---- permissions: each setting with how long it was in effect, and the steps refused
  const modes = events.filter(e => e.kind === 'mode'), byId = new Map(events.map(e => [e.uuid, e]));
  // time under each setting counts like working time: gaps of activity, not a session left open for days
  const held = new Map<string, any>(modes.map(m => [m.tool, { key: m.tool, label: m.target, ms: 0, open: OPEN.test(m.tool) }]));
  const ticks = [...new Set([...events.map(e => e.ts), ...messages.map(m => m.ts)])].sort((a, b) => a - b);
  for (let k = 1, i = -1; k < ticks.length; k++) {
    while (modes[i + 1] && modes[i + 1].ts <= ticks[k - 1]) i++;
    if (i >= 0 && ticks[k] - ticks[k - 1] <= AWAY) held.get(modes[i].tool).ms += ticks[k] - ticks[k - 1];
  }
  // a refusal is a decision on a tool's result; a plan or question turned down is not one
  const refused = events.filter(e => e.kind === 'decision' && e.uuid.endsWith(':d') && ['stopped', 'feedback', 'declined'].includes(e.tool)
    && !/^(ExitPlanMode|AskUserQuestion)$/.test(byId.get(e.uuid.slice(0, -2))?.tool ?? ''));
  const by = (d: any) => d.tool === 'declined' ? (d.detail?.replace(/^Blocked by /, '') ?? 'you') : 'you';
  const permissions = { modes: [...held.values()], refused: Object.entries(Object.groupBy(refused, by)).map(([who, l]) => ({ who, n: l!.length })) };

  const sum = (k: keyof Chapter) => chapters.reduce((a, c) => a + ((c[k] as number) ?? 0), 0);
  const replies = events.filter(e => e.kind === 'reply' && !e.sub && e.detail);
  const asked = chapters.find(c => c.kind === 'prompt');
  return {
    id, agent: s.agent ?? 'claude-code', title: redact(s.title ?? s.ai_title ?? ''), project: s.project_path, model: s.model, started: s.started, ended: s.ended, parent: s.parent_id,
    goal: opening(asked?.request ?? s.first_prompt ?? '', 260), result: opening(replies.at(-1)?.detail ?? '', 320),
    effort: {
      working: sum('working'), waiting: sum('waiting'), out: sum('out'), fresh: sum('fresh'), reread: sum('reread'), calls: sum('calls'),
      cpu: samples.length ? sum('cpu') : null, rss: samples.length ? Math.max(...chapters.map(c => c.rss ?? 0)) : null,
      bytes: sum('bytes'), logBytes: s.claude_bytes, files: files.length, failed: sum('failed'),
      folder: s.du_start_kb == null ? null : (s.du_last_kb - s.du_start_kb) * 1024,
    },
    chapters, files, checks, commands, alerts, permissions, prs: all('SELECT url FROM pr_links WHERE session_id=?').map(r => r.url),
    series: {
      tokens: perMinute(messages, (v, m) => { v[1] += m.out_tok; v[2] += m.fresh; v[3] += m.cache_read; }, [0, 0, 0]),
      machine: perMinute(samples, (v, r) => { v[1] = Math.max(v[1], r.cpu_pct); v[2] = Math.max(v[2], r.rss_kb); }, [0, 0]),
      changes: changes.map(c => [c.ts, c.path]),
    },
  };
}

// Rebuild what a scan touched, plus anything saved by an older version of this file.
export function saveStories(db: Db, touched: Iterable<string>): number {
  const ids = new Set(touched);
  for (const r of db.prepare('SELECT id FROM sessions WHERE id NOT IN (SELECT session_id FROM stories WHERE version=?)').all(VERSION) as any[]) ids.add(r.id);
  const put = db.prepare('INSERT OR REPLACE INTO stories VALUES (?, ?, ?, ?)');
  const exists = db.prepare('SELECT 1 FROM sessions WHERE id=?');
  let n = 0;
  for (const id of ids) if (exists.get(id)) { put.run(id, VERSION, Date.now(), JSON.stringify(buildStory(db, id))); n++; }
  return n;
}

export function getStory(db: Db, id: string): any {
  const r = db.prepare('SELECT json, built_at FROM stories WHERE session_id=?').get(id) as any;
  if (!r) return null;
  const c = db.prepare("SELECT json, made_at FROM summaries WHERE scope='session' AND id=?").get(id) as any;
  const label = db.prepare('SELECT label_sens, label_priv, label_source FROM sessions WHERE id=?').get(id) as any;
  const via = (db.prepare('SELECT via FROM sessions WHERE id=?').get(id) as any)?.via ?? null;
  const story = JSON.parse(r.json);
  const context = story.project && via !== COWORK ? contextAt(db, story.project, story.started ?? Date.now(), story.agent) : [];
  const why = new Map(story.alerts.length ? sensitive(db, { project: story.project ?? undefined }).map(i => [i.ref, i]) : []);
  for (const a of story.alerts) { a.ref = keyOf(story.project, a.type, a.masked); const i = why.get(a.ref); a.purpose = i?.purpose ?? 'unknown'; a.verdict = i?.verdict ?? 'new'; a.rank = i?.rank ?? 0; a.level = i?.level ?? 'noted'; }
  // names are looked up each time, not saved with the story: a rename shows at once and survives rebuilds
  const mine = renamed(db, 'session', id);
  const vote = db.prepare('SELECT good FROM ratings WHERE session_id=?').get(id) as any;
  return { ...story, via, gone: goneOf(db, id), good: vote ? !!vote.good : null, title: mine ?? story.title, recorded: story.title, renamed: mine != null, projectName: projectName(db, story.project), built: r.built_at, label: { ...label, closed: !!story.project && !!db.prepare("SELECT 1 FROM projects WHERE path=? AND label_sens='Restricted' AND label_source='user'").get(story.project) }, context, claude: c ? { ...JSON.parse(c.json), at: c.made_at, stale: story.ended > c.made_at } : null };
}
