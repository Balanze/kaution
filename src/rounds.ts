// The first reading of all logs, in rounds: the newest first and only for a moment, then more, then everything. So what you did last
// shows within seconds, however many logs there are or how large one is, and nothing is left out in the end.
// Every reader asks here before it opens a log (writer.ts, generic.ts). Outside a round the answer is always yes.
import { statSync } from 'node:fs';

const DAY = 86_400_000;
export type Round = { days: number; each: number }; // logs changed in the last `days`; ms for each step, so no agent waits for another's logs
export const ROUNDS: Round[] = [{ days: 1, each: 600 }, { days: 7, each: 2000 }, { days: Infinity, each: Infinity }];
export type Progress = { read: number; total: number; round: number }; // logs read whole, of those found so far; round: how many are done
const ROOM = 8 << 20; // bytes of one log in a timed round: the rest of a larger one waits for the last

let now: { since: number; each: number; until: number } | null = null, tell: ((p: Progress) => void) | null = null, done = 0;
const seen = new Set<string>(), left = new Set<string>();
export const progress = (): Progress => ({ read: seen.size - left.size, total: seen.size, round: done });

export function inRounds<T>(say: typeof tell, work: (round: (r: Round, read: () => void) => void) => T): T {
  seen.clear(); left.clear(); done = 0; tell = say;
  try { return work((r, read) => { now = { since: r.days === Infinity ? -Infinity : Date.now() - r.days * DAY, each: r.each, until: 0 }; read(); done++; }); } finally { now = tell = null; }
}
export const timed = () => !!now && now.each !== Infinity;
// The clock of a step starts with its first log, not while its folders are looked through
export const nextStep = () => { if (now) now.until = 0; };
export const late = () => timed() && now!.until > 0 && performance.now() > now!.until;
export const room = () => timed() ? ROOM : Infinity;

// May this log be read now? at: when it was last changed, or the group of logs it belongs with
export function due(file: string, at: number): boolean {
  if (!now) return true;
  seen.add(file); if (timed() && !now.until) now.until = performance.now() + now.each;
  if (at >= now.since && !late()) return true;
  left.add(file); return false;
}
export const later = (file: string) => { if (now) { seen.add(file); left.add(file); } };
export const read = (file: string) => { if (now) { seen.add(file); left.delete(file); tell?.(progress()); } };

// Logs that build on each other are due together, by the latest change to any of them. Empty outside a timed round
export function together(files: { path: string; key: string }[]): Map<string, number> {
  const at = new Map<string, number>(); if (!timed()) return at;
  for (const f of files) try { at.set(f.key, Math.max(at.get(f.key) ?? 0, statSync(f.path).mtimeMs)); } catch { /* gone meanwhile */ }
  return at;
}
