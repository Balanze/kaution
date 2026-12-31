// One chapter of a session, step by step in the order it happened, with what was found at each step. The steps come from what
// was recorded. The words around a value a command printed are not kept, so they are read again from the agent's own log when
// the chapter is opened, and masked before they are sent. The real value is never sent from here: only reveal.ts does that.
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { Db } from './db.ts';
import { accessItems } from './access.ts';
import { caseId } from './cases.ts';
import { redact } from './detect.ts';
import { around, linesOf, logsOf, parts, refIds } from './reveal.ts';
import { MAX_BYTES } from './sensitive.ts';
import { getStory, groupOf, OPEN } from './story.ts';

const LONG = 2000, LINE = 220; // most of a step's text, and of one line around a value
const cut = (t: string | null | undefined, n = LONG) => { const s = redact(t); return s.length > n ? s.slice(0, n) + '…' : s; };
const TIME = 'SELECT coalesce((SELECT ts FROM events WHERE uuid=?1), (SELECT ts FROM file_changes WHERE uuid=?1)) ts';
const REFUSED = ['stopped', 'feedback', 'declined'];

type Flag = { kind: 'data'; type: string; masked: string; field: string; ref: string; case: string; verdict: string; rank: number; level: string; purpose: string }
  | { kind: 'access'; key: string; tier: string; action: string; state: string; matched: string };

// What access review holds for a session, by step
function accessIn(db: Db, s: any): Map<string, Flag[]> {
  const out = new Map<string, Flag[]>();
  for (const i of accessItems(db, { project: s.project ?? undefined })) for (const { id, sid, state } of i.calls) {
    if (sid !== s.id) continue;
    const step = id.replace(/#\d+$/, '');
    (out.get(step) ?? out.set(step, []).get(step)!).push({ kind: 'access', key: i.key, tier: i.tier, action: i.action, state, matched: redact(i.action === 'run' ? i.matched : i.target).slice(0, 300) });
  }
  return out;
}
const chapterAt = (starts: number[], ts: number) => Math.max(0, starts.findLastIndex(t => t <= ts));

// The step a call is, and the chapter it is in, for a link to it
export function placeOf(db: Db, session: string, call: string): { chapter: number; step: string } | null {
  const step = call.replace(/#\d+$/, ''), ts = (db.prepare(TIME).get(step) as any)?.ts;
  if (ts == null) return null;
  const starts = (db.prepare("SELECT json_extract(c.value, '$.start') t FROM stories s, json_each(s.json, '$.chapters') c WHERE s.session_id=?").all(session) as any[]).map(r => r.t);
  return starts.length ? { chapter: chapterAt(starts, ts), step } : null;
}

// How many things from access review still need you, by chapter
export function accessLeft(db: Db, s: any): number[] {
  const starts = s.chapters.map((c: any) => c.start), keys: Set<string>[] = starts.map(() => new Set()), at = db.prepare(TIME);
  if (!starts.length) return [];
  for (const [step, l] of accessIn(db, s)) for (const f of l) if (f.kind === 'access' && f.state === 'pending') { const ts = (at.get(step) as any)?.ts; if (ts != null) keys[chapterAt(starts, ts)].add(f.key); }
  return keys.map(k => k.size);
}

export function chapter(db: Db, id: string, n: number): any | null {
  const s = getStory(db, id), c = s?.chapters[n]; if (!c) return null;
  const from = n ? c.start : -Infinity, until = s.chapters[n + 1]?.start ?? Infinity, mine = (x: any) => x.ts >= from && x.ts < until;
  const events = (db.prepare('SELECT uuid, ts, kind, tool, target, detail, end_ts, failed, sub FROM events WHERE session_id=? AND ts IS NOT NULL ORDER BY ts, rowid').all(id) as any[]).filter(mine);
  const changes = (db.prepare('SELECT uuid, ts, path, op, diff FROM file_changes WHERE session_id=? AND ts IS NOT NULL ORDER BY ts, rowid').all(id) as any[]).filter(mine);
  const checks = new Map((db.prepare(`SELECT f.uuid, f.what, k.result, k.bad FROM shell_facts f LEFT JOIN check_results k ON k.uuid=f.uuid WHERE f.session_id=? AND f.op='check'`).all(id) as any[]).map(k => [k.uuid, k]));
  const refused = new Set(events.filter(e => e.kind === 'decision' && e.uuid.endsWith(':d') && REFUSED.includes(e.tool)).map(e => e.uuid.slice(0, -2)));
  const access = accessIn(db, s), found = new Map<string, Flag[]>();
  for (const a of s.alerts) if (a.chapter === n) {
    const l = found.get(a.event) ?? found.set(a.event, []).get(a.event)!;
    if (!l.some(f => f.kind === 'data' && f.type === a.type && f.masked === a.masked && f.field === a.field)) l.push({ kind: 'data', type: a.type, masked: a.masked, field: a.field, ref: a.event, case: caseId('data', a.ref), verdict: a.verdict, rank: a.rank, level: a.level, purpose: a.purpose });
  }
  const flags = (step: string) => [...found.get(step) ?? [], ...access.get(step) ?? []];

  const edits = Map.groupBy(changes, x => x.uuid as string), items: any[] = [];
  const size = (l: any[] = []) => { let add = 0, del = 0; for (const x of l) for (const t of (x.diff ?? '').split('\n')) if (t[0] === '+') add++; else if (t[0] === '-') del++; return add + del ? { add, del } : {}; };
  for (const e of events) {
    const at = { step: e.uuid, ts: e.ts, sub: !!e.sub, flags: flags(e.uuid) };
    if (e.kind === 'prompt' || e.kind === 'old-prompt' || e.kind === 'command') items.push({ ...at, k: 'ask', shell: e.tool === 'shell', text: redact(e.uuid === c.step ? c.request : [e.kind === 'command' && e.tool !== 'shell' ? e.tool : '', e.detail].filter(Boolean).join(' ')) });
    else if (e.kind === 'reply') { if (e.detail) items.push({ ...at, k: 'say', text: redact(e.detail) }); }
    else if (e.kind === 'decision') items.push({ ...at, k: 'decision', what: e.tool, text: redact(e.detail) });
    else if (e.kind === 'mode') items.push({ ...at, k: 'mode', text: e.target ?? e.tool, open: OPEN.test(e.tool ?? '') });
    else if (e.kind === 'tool') {
      const k = checks.get(e.uuid), files = edits.get(e.uuid);
      items.push({ ...at, k: 'do', tool: e.tool, group: files || k ? files ? 'changed' : 'tested' : groupOf(e.tool ?? ''), text: cut(e.target ?? files?.[0].path ?? e.detail), about: e.target ? cut(e.detail, 200) : '', ms: e.end_ts ? e.end_ts - e.ts : null,
        failed: k?.result === 'failed' || !!e.failed, refused: refused.has(e.uuid), ended: e.end_ts != null || e.failed != null, ...(k ? { check: { result: k.result ?? null, bad: k.bad } } : {}), ...(files ? { op: files[0].op, ...size(files) } : {}) });
    } else if (at.flags.length) items.push({ ...at, k: 'do', tool: e.tool ?? e.kind, group: 'other', text: cut(e.target ?? e.detail), about: '', ms: null, failed: false, refused: false, ended: true });
  }
  // a file changed with no call of its own in the log
  const seen = new Set(events.map(e => e.uuid));
  for (const [uuid, l] of edits) if (!seen.has(uuid)) items.push({ step: uuid, ts: l[0].ts, sub: false, flags: flags(uuid), k: 'do', tool: 'FileChange', group: 'changed', text: l[0].path, about: '', ms: null, failed: false, refused: false, ended: true, op: l[0].op, ...size(l) });
  items.sort((a, b) => a.ts - b.ts);
  return { n, of: s.chapters.length, title: c.title, kind: c.kind, start: c.start, working: c.working, waiting: c.waiting, files: c.files, agent: s.agent, items };
}

// The line a found value is on, with the ones before and after, by step: { step: [{ type, masked, field, lines }] }. lines is
// null when it can't be shown: the log is gone, or the agent keeps it in a way that isn't read line by line.
export async function foundAt(db: Db, id: string, n: number): Promise<Record<string, any[]> | null> {
  const s = getStory(db, id); if (!s?.chapters[n]) return null;
  const want = new Map<string, any>();
  for (const a of s.alerts) if (a.chapter === n && a.type !== 'env_file') want.set([a.event, a.type, a.masked, a.field].join('|'), { step: a.event, type: a.type, masked: a.masked, field: a.field, lines: null });
  if (!want.size) return {};
  const byId = new Map<string, any[]>(); // what a log line calls a step
  for (const w of want.values()) for (const i of refIds(w.step, id)) (byId.get(i) ?? byId.set(i, []).get(i)!).push(w);
  const ids = [...byId.keys()].sort((a, b) => b.length - a.length), any = new RegExp(ids.map(i => i.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  let left = want.size;
  for (const file of logsOf(db, id)) {
    if (!left) break;
    for await (const line of records(file)) {
      const here = new Set(line.match(any)); if (!here.size) continue;
      let o: any; try { o = JSON.parse(line); } catch { continue; }
      for (const i of here) {
        const l = byId.get(i)!.filter(w => !w.lines); if (!l.length) continue;
        const texts = parts(o, i);
        for (const w of l) {
          // what a step was given and what it returned can be in one record: look in the right half first
          const sorted = w.field === 'tool_result' ? [...texts.filter(t => !t.given), ...texts.filter(t => t.given)] : texts;
          for (const t of sorted) { const hit = around(t.text, w.type, w.masked)[0]; if (hit) { w.lines = excerpt(hit.before, w.masked, hit.after); left--; break; } }
        }
      }
      if (!left) break;
    }
  }
  const out: Record<string, any[]> = {};
  for (const { step, ...w } of want.values()) (out[step] ??= []).push(w);
  return out;
}
// A log is a record a line, or one JSON document
async function* records(file: string) {
  if (/\.jsonl$/i.test(file)) return yield* linesOf(file);
  try { if (statSync(file).size < 50 * MAX_BYTES) yield await readFile(file, 'utf8'); } catch { /* gone, or being written */ }
}
// The masked line and its neighbours. before and after are already masked.
function excerpt(before: string, masked: string, after: string): string[] {
  const a = before.split('\n'), b = after.split('\n'), tail = a.pop()!, head = b.shift()!;
  const mid = (tail.length > LINE ? '…' + tail.slice(-LINE) : tail) + masked + (head.length > LINE ? head.slice(0, LINE) + '…' : head), side = (t: string) => t.length > LINE ? t.slice(0, LINE) + '…' : t;
  return [...a.slice(-1).map(side), mid, ...b.slice(0, 1).map(side)];
}
