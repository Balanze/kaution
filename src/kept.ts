// What became of the lines a session wrote: how many are still in the file, and whether a later request had them written
// again. Worked out from the recorded edits and the files on disk, so it needs no git. Only counts are kept.
import { readFileSync, statSync } from 'node:fs';
import type { Db } from './db.ts';
import { redact } from './detect.ts';
import { isCode, isTemp, under } from './paths.ts';
import { MAX_FILE } from './sources/writer.ts';

const DAY = 86_400_000, EVERY = 600_000;
const words = (l: string) => { const t = l.trim(); return t.length > 3 && /[\p{L}\p{N}]/u.test(t) ? t : null; }; // a lone bracket is in every file
type Turn = { sid: string; added: number; redone: number };
type Line = { turn: Turn; ts: number };

// lines: how many each line stands for; a cut diff can't be followed, so its file is left out from there on
export function follow(changes: { sid: string; ts: number; op: string; diff: string }[], asked: (sid: string, ts: number) => number) {
  const live = new Map<string, Line[]>(), turns = new Map<string, Turn>(), left = new Map<string, Map<string, number>>();
  const mine = (sid: string) => left.get(sid) ?? left.set(sid, new Map()).get(sid)!;
  for (const c of changes) {
    const add: string[] = [], del: string[] = [];
    for (const l of c.diff.split('\n')) { const w = words(l.slice(1)); if (w) (l[0] === '+' ? add : l[0] === '-' ? del : []).push(w); }
    if (c.op === 'delete' || (c.op === 'Write' || c.op === 'add') && !del.length) for (const [k, v] of live) del.push(...Array(v.length).fill(k)); // the whole file, written again
    const had = new Map<string, number>(); for (const l of del) had.set(l, (had.get(l) ?? 0) + 1);
    const fresh = add.filter(l => { const n = had.get(l) ?? 0; if (n) had.set(l, n - 1); return !n; }); // on both sides: it did not change
    const key = `${c.sid}|${asked(c.sid, c.ts)}`, turn = turns.get(key) ?? turns.set(key, { sid: c.sid, added: 0, redone: 0 }).get(key)!;
    for (const [l, n] of had) for (let i = 0; i < n; i++) {
      const was = live.get(l)?.pop(); if (!was) continue;
      if (was.turn === turn) turn.added--; else if (c.ts - was.ts < DAY) was.turn.redone++;
      if (was.turn.sid === c.sid) { const m = mine(c.sid); m.set(l, (m.get(l) ?? 1) - 1); } // a session is judged on what it left behind
    }
    for (const l of fresh) { turn.added++; live.get(l)?.push({ turn, ts: c.ts }) ?? live.set(l, [{ turn, ts: c.ts }]); const m = mine(c.sid); m.set(l, (m.get(l) ?? 0) + 1); }
  }
  // done again: a later request replaced at least a quarter of what an earlier one wrote in this file, and no fewer than 3 lines
  const redone = new Set([...turns.values()].filter(t => t.redone >= Math.max(3, t.added / 4)).map(t => t.sid));
  return { left, redone };
}

const last = new WeakMap<Db, number>();
export function measureKept(db: Db, now = Date.now(), every = EVERY): number {
  if (now - (last.get(db) ?? 0) < every) return 0;
  last.set(db, now);
  const was = new Map((db.prepare('SELECT path, max(sig) sig FROM kept GROUP BY path').all() as any[]).map(r => [r.path, r.sig]));
  const files = db.prepare(`SELECT c.path, count(*) n, max(c.ts) ts, min(s.project_path) project FROM file_changes c JOIN sessions s ON s.id=c.session_id
    WHERE c.path IS NOT NULL AND c.ts IS NOT NULL GROUP BY c.path`).all() as any[];
  const read = db.prepare('SELECT session_id sid, ts, op, diff FROM file_changes WHERE path=? AND ts IS NOT NULL ORDER BY ts, rowid'), prompts = db.prepare("SELECT ts FROM events WHERE session_id=? AND kind IN ('prompt', 'old-prompt') AND ts IS NOT NULL ORDER BY ts");
  const times = new Map<string, number[]>(), there = new Map<string, boolean>();
  const isThere = (p: string) => { let v = there.get(p); if (v === undefined) { try { v = statSync(p).isDirectory(); } catch { v = false; } there.set(p, v); } return v; };
  const asked = (sid: string, ts: number) => { let l = times.get(sid); if (!l) times.set(sid, l = (prompts.all(sid) as any[]).map(r => r.ts)); let n = 0; while (n < l.length && l[n] <= ts) n++; return n; };
  const put = db.prepare('INSERT OR REPLACE INTO kept VALUES (?, ?, ?, ?, ?, ?, ?)'), out = db.prepare('DELETE FROM kept WHERE path=?');
  const rows: any[] = [];
  for (const f of files) {
    if (!isCode(f.path) || isTemp(f.path) && !under(f.path, f.project)) continue;
    let st: { size: number; mtimeMs: number; isFile(): boolean } | null = null; try { st = statSync(f.path); } catch { /* gone */ }
    // a project folder or a worktree that is gone or not plugged in says nothing about the work
    const tree = /^(.*[\\/]\.?worktrees[\\/][^\\/]+)[\\/]/.exec(f.path)?.[1], known = !!st || (!!f.project && isThere(f.project) && (!tree || isThere(tree)));
    const sig = `${f.n}:${f.ts}:${st ? `${st.size}:${Math.floor(st.mtimeMs)}` : known ? 'gone' : 'away'}`;
    if (was.get(f.path) === sig) continue;
    const list = read.all(f.path) as any[], cut = list.findIndex(c => c.diff == null || c.diff.endsWith('…(truncated)'));
    const { left, redone } = follow(cut < 0 ? list : list.slice(0, cut), asked), partly = new Set(cut < 0 ? [] : list.slice(cut).map(c => c.sid));
    let text: string | null = known ? '' : null;
    if (st) try { text = st.isFile() && st.size <= MAX_FILE ? redact(readFileSync(f.path, 'utf8')) : null; } catch { text = null; } // masked, as the recorded lines are
    const has = new Map<string, number>(); for (const l of (text ?? '').split('\n')) { const w = words(l); if (w) has.set(w, (has.get(w) ?? 0) + 1); }
    for (const sid of new Set(list.map(c => c.sid))) {
      let added = 0, kept = 0; for (const [l, n] of left.get(sid) ?? []) if (n > 0) { added += n; kept += Math.min(n, has.get(l) ?? 0); }
      const sure = text !== null && !partly.has(sid) && added > 0;
      rows.push([sid, f.path, sure ? added : null, sure ? kept : null, partly.has(sid) ? null : +redone.has(sid), Math.max(...list.filter(c => c.sid === sid).map(c => c.ts)), sig]);
    }
  }
  if (!rows.length) return 0;
  db.exec('BEGIN IMMEDIATE');
  try { for (const p of new Set(rows.map(r => r[1]))) out.run(p); for (const r of rows) put.run(...r as [any]); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return rows.length;
}
