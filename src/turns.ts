// Several KAUTION programs write one database: the dashboard, its background thread, an agent's connector, a command. Only one
// can write at a time, and one that waits looks again only every 100 ms, so a long reading that writes without a pause would keep
// the others out until they give up ("database is locked"). After about a second of writing, it pauses long enough for them.
import type { DatabaseSync } from 'node:sqlite';

export const TURN = 1000; // ms of writing before a pause
const PAUSE = 110;
let written = 0;
const cell = new Int32Array(new SharedArrayBuffer(4));

// One write of `work`, all or nothing. `more`: called now and then inside a long one; it saves what is done so far and goes on.
export function turn<T>(db: DatabaseSync, work: (more: (save: () => void) => void) => T): T {
  let from = 0;
  const begin = () => { db.exec('BEGIN IMMEDIATE'); from = performance.now(); };
  const commit = () => { db.exec('COMMIT'); written += performance.now() - from; if (written >= TURN) { written = 0; Atomics.wait(cell, 0, 0, PAUSE); } };
  begin();
  try {
    const r = work(save => { if (written + performance.now() - from < TURN) return; save(); commit(); begin(); });
    commit(); return r;
  } catch (e) { if (db.isTransaction) db.exec('ROLLBACK'); throw e; }
}
