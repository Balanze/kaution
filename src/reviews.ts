// Your own check of what KAUTION flags: each concern starts unreviewed ("new"), and you mark it real, a false alert, or
// ignored (real, but accepted). A real one is marked fixed once dealt with. One answer is used by Alerts, Sensitive data and
// Security posture alike. Kept only in KAUTION's own database.
import { createHash } from 'node:crypto';
import type { Db } from './db.ts';
import { redact } from './detect.ts';
import { RANK, type Level } from './levels.ts';

export const VERDICTS = ['real', 'false', 'ignored', 'fixed'] as const;
export const KINDS = ['data', 'alert', 'mcp', 'config', 'check'] as const;
export type Verdict = typeof VERDICTS[number] | 'new';
export type Kind = typeof KINDS[number];
export type Review = { verdict: Exclude<Verdict, 'new'>; at: number; level?: Level | null }; // level: how serious it was when you answered

// What an answer is tied to. A connector's includes how it is run, so a changed one is reviewed again.
export const dataRef = (project: string | null, type: string, masked: string) => JSON.stringify([project ?? '', type, masked]);
export const mcpRef = (s: { agent: string; scope: string; name: string; command: string | null; args: string[]; url: string | null }, risk: string) =>
  JSON.stringify([s.agent, s.scope, s.name, risk, createHash('sha256').update(JSON.stringify([s.command, s.args, s.url])).digest('hex').slice(0, 12)]);
export const configRef = (g: { agent: string; file: string }) => JSON.stringify([g.agent, g.file]);
export const HIDDEN = '***'; // a short value is masked completely, so different ones look the same

export function reviewsOf(db: Db, kind: Kind): Map<string, Review> {
  return new Map((db.prepare('SELECT r.ref, r.verdict, r.at, (SELECT level FROM review_log l WHERE l.kind=r.kind AND l.ref=r.ref ORDER BY l.id DESC LIMIT 1) level FROM reviews r WHERE r.kind=?').all(kind) as any[]).map(r => [r.ref, { verdict: r.verdict, at: r.at, level: r.level }]));
}
// The answer as it stands: something fixed that is still there or was seen again needs another look, and so does a fully
// hidden value seen again, as it may be a different one. An ignored one comes back only when it got more serious.
export function verdictOf(r: Review | undefined, { last = 0, there = false, hidden = false, level = null }: { last?: number | null; there?: boolean; hidden?: boolean; level?: Level | null } = {}): Verdict {
  if (!r) return 'new';
  if (r.verdict === 'ignored' && r.level && level && RANK[level] < RANK[r.level]) return 'new';
  if ((r.verdict === 'fixed' && there) || ((r.verdict === 'fixed' || hidden) && (last ?? 0) > r.at)) return 'new';
  return r.verdict;
}
export const isOpen = (v: Verdict) => v === 'new' || v === 'real';

// note: in your own words, kept masked. level: how serious it is now. Every answer, taken back ones too, stays in review_log.
export function setReview(db: Db, kind: string, ref: string, verdict: string | null, now = Date.now(), { note, level }: { note?: string | null; level?: Level | null } = {}): void {
  if (!KINDS.includes(kind as Kind) || typeof ref !== 'string' || !ref || ref.length > 4000) throw new Error('bad concern');
  if (verdict && !VERDICTS.includes(verdict as any)) throw new Error('bad answer');
  db.prepare('INSERT INTO review_log(kind, ref, verdict, note, level, at) VALUES (?, ?, ?, ?, ?, ?)').run(kind, ref, verdict || null, redact(String(note ?? '').trim()).slice(0, 2000) || null, level ?? null, now);
  if (!verdict) { db.prepare('DELETE FROM reviews WHERE kind=? AND ref=?').run(kind, ref); return; }
  // a day's alert is dated noon, which can be later than now
  const last = kind === 'alert' ? (db.prepare('SELECT last_at FROM alerts WHERE id=?').get(ref) as any)?.last_at ?? 0 : 0;
  db.prepare('INSERT OR REPLACE INTO reviews VALUES (?, ?, ?, ?)').run(kind, ref, verdict, Math.max(now, last));
}
