// Alerts told as they happen (tell.ts), for a band that is open: a look every two seconds at one small table, read only, so any
// number of sessions can have it open. New is what comes after it started.
import { DatabaseSync } from 'node:sqlite';

export type Told = { n: number; id: string; at: number; text: string };
export function watchTold(file: string, say: (t: Told) => void, beat?: () => void, every = 2000): () => void {
  let db: DatabaseSync | null = null, from = -1, k = 0;
  const look = () => {
    try {
      db ??= new DatabaseSync(file, { readOnly: true, timeout: 500 });
      if (from < 0) from = (db.prepare('SELECT max(n) n FROM alerts_told').get() as any)?.n ?? 0;
      else for (const t of db.prepare('SELECT n, id, at, text FROM alerts_told WHERE n>? AND text IS NOT NULL ORDER BY n').all(from) as any[] as Told[]) { from = t.n; say(t); }
    } catch { try { db?.close(); } catch { /* opened again next time */ } db = null; } // not made yet, or replaced
    if (beat && ++k % 15 === 0) beat(); // the reader may be gone: writing is how that is found out (cli.ts ends at EPIPE)
  };
  look(); const t = setInterval(look, every); return () => { clearInterval(t); try { db?.close(); } catch { /* closed */ } };
}
