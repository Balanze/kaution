// The words of a text that gave an agent orders, for its case page and nowhere else. KAUTION keeps none of them: they are read
// from the agent's own log when the page asks, masked, and with nothing left invisible. Never put them in an alert, a notification,
// an export or what agents can read, or the text would reach the next agent through KAUTION.
import type { Db } from './db.ts';
import { readFileSync, statSync } from 'node:fs';
import { redact } from './detect.ts';
import { excerpt } from './inject.ts';
import { linesOf, logsOf, parts, refIds } from './reveal.ts';

export async function wordsOf(db: Db, step: string): Promise<string | null> {
  const row = db.prepare('SELECT session_id sid FROM heard WHERE ref=?').get(step) as any; if (!row) return null; // only a step that was flagged
  if (/^(own|skill):/.test(step)) { try { const said = excerpt(readFileSync(step.replace(/^(own|skill):/, ''), 'utf8'), { own: true }); return said && redact(said); } catch { return null; } }
  const ids = [...new Set([...refIds(step, row.sid), step.split(':').at(-1)!])].filter(x => x.length > 5), found = (o: any): string | null => {
    for (const id of ids) { const t = parts(o, id).filter(p => !p.given).map(p => p.text).join('\n'), said = t && excerpt(t); if (said) return redact(said); } return null; };
  for (const f of logsOf(db, row.sid.split(/[:/]/).at(-1)!)) {
    try {
      if (/\.(db|sqlite3?|vscdb)$/i.test(f) || statSync(f).size > 400e6) continue;
      if (/\.json$/i.test(f)) { const w = found(JSON.parse(readFileSync(f, 'utf8'))); if (w) return w; continue; }
      for await (const l of linesOf(f)) { if (!ids.some(i => l.includes(i))) continue; let o; try { o = JSON.parse(l); } catch { continue; } const w = found(o); if (w) return w; }
    } catch { /* gone, or being written */ }
  }
  return null;
}
