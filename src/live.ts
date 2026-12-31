// The dashboard's side of the background thread (watcher.ts): the last thing it found on disk, ready to answer with at once.
import { Worker } from 'node:worker_threads';
import type { Scanned } from './scan.ts';
import type { Ask, News, Snapshot } from './watcher.ts';
import type { Coverage } from './coverage.ts';
import type { Db, ReadState } from './db.ts';
import type { Progress } from './rounds.ts';
import { homedir } from 'node:os';

// first: the first reading since the start; reading: it is not done yet, so the answers are from what was recorded before it
export type Live = { found: () => Snapshot; coverage: () => Promise<Coverage>; first?: Promise<Scanned>; reading?: () => boolean; changed?: () => number; firstTime?: () => boolean; progress?: () => Progress | null; some?: Promise<void> }; // changed: when something new was last read or found. firstTime: the first reading ever is going on, so what is recorded is only a part. some: its first round is done

// What was found is kept for the next start, also over an update: it is only shown until the folders are looked at again, moments
// later. Of another home, or without every list the pages need, it is not used. A list added to Snapshot that they need goes in LISTS.
const LISTS = ['agents', 'mcp', 'skills', 'guards', 'hooks'] as const, mine = () => `|${homedir()}`;
export function keepFound(db: Db, found: Snapshot): void { db.prepare('DELETE FROM last_found WHERE made<>?').run(mine()); db.prepare('INSERT OR REPLACE INTO last_found VALUES (?, ?)').run(mine(), JSON.stringify(found)); }
export function lastFound(db: Db): Snapshot | null {
  try {
    const row = (db.prepare('SELECT made, json FROM last_found').all() as any[]).find(r => r.made.endsWith(mine())), found = row && JSON.parse(row.json);
    return found && LISTS.every(k => Array.isArray(found[k])) ? found : null;
  } catch { return null; }
}

// Answers at once, with what was found last time or, the first time, with nothing yet: opening never waits for a log. If the thread ever stops, so does the program: a dashboard that no longer
// updates would look fine and be wrong.
export function startWatcher(db: string, last: Snapshot | null = null, state: ReadState = 'done'): { live: Live; first: Promise<Scanned>; some: Promise<void> } {
  const w = new Worker(new URL('./watcher.ts', import.meta.url), { workerData: { db, last: !!last } });
  const firstTime = !last || state === 'first'; let found: Snapshot = last ?? { agents: [], mcp: [], skills: [], guards: [], hooks: [] }, reading = true, how: Progress | null = null, changed = Date.now(), checked: Coverage | null = null;
  const waiting: ((c: Coverage) => void)[] = [], ask = (a: Ask) => w.postMessage(a);
  let done!: (s: Scanned) => void; const first = new Promise<Scanned>(r => done = r); let begun!: () => void; const some = new Promise<void>(r => begun = r);
  const live: Live = {
    first, some, reading: () => reading, firstTime: () => reading && firstTime, progress: () => reading ? how : null, changed: () => changed,
    found: () => { ask('found'); return found; },
    coverage: () => { ask('coverage'); return checked ? Promise.resolve(checked) : new Promise(r => waiting.push(r)); },
  };
  w.on('message', (n: News) => {
    if (n.found || n.read || n.ready) changed = Date.now();
    if (n.found) found = n.found;
    if (n.coverage) { checked = n.coverage; for (const r of waiting.splice(0)) r(checked); }
    if (n.progress) { how = n.progress; if (how.round) begun(); }
    if (n.ready) { reading = false; begun(); done(n.ready); }
  });
  w.on('error', e => { console.error('The background scan stopped:', e); process.exit(1); });
  return { live, first, some };
}
