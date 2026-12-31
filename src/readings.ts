// CPU and memory are read every few seconds while an agent works (claude-code-procs.ts). Pages show them by the minute, so readings
// older than a day are kept as one a minute: the CPU time of all of them added up, and the highest of the rest.
import type { Db } from './db.ts';
import { turn } from './turns.ts';

const MINUTE = 60_000, DAY = 86_400_000;

export function thinReadings(db: Db, now = Date.now()): void {
  const before = Math.floor((now - DAY) / MINUTE) * MINUTE; // whole minutes only, so none is thinned while it is still being filled
  const sessions = db.prepare('SELECT DISTINCT session_id id FROM resource_samples WHERE ts<?').all(before) as { id: string }[];
  const crowded = db.prepare(`SELECT ts/${MINUTE} minute, min(ts) ts, max(cpu_pct) cpu, max(cpu_sec) seconds, max(rss_kb) memory, max(children) children, max(commands) commands, sum(cpu_delta) used
    FROM resource_samples WHERE session_id=? AND ts<? GROUP BY 1 HAVING count(*)>1`);
  const remove = db.prepare('DELETE FROM resource_samples WHERE session_id=? AND ts>=? AND ts<?');
  const add = db.prepare('INSERT INTO resource_samples(session_id, ts, cpu_pct, cpu_sec, rss_kb, children, commands, cpu_delta) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const { id } of sessions) {
    const minutes = crowded.all(id, before) as any[];
    if (!minutes.length) continue;
    turn(db, pause => {
      for (const m of minutes) {
        remove.run(id, m.minute * MINUTE, (m.minute + 1) * MINUTE);
        add.run(id, m.ts, m.cpu, m.seconds, m.memory, m.children, m.commands, m.used);
        pause(() => {}); // each minute is done whole, so there is nothing to save first
      }
    });
  }
}
