// For asking first (ask-first.ts): did a text this session read give orders that the next step follows? Read from what KAUTION
// recorded, so it is the same for every agent whose log it reads, listed or not. It knows what was read up to the last look at the
// logs: seconds ago while KAUTION runs, and nothing new while it does not.
import { existsSync } from 'node:fs';
import { sayFrom, type Deed } from './after.ts';
import { judge } from './chains.ts';
import { unpack } from './inject.ts';
import { dataFile } from './own.ts';

export type Found = { from: string; did?: string; why: string; keys: boolean };
export function recorded(dbFile: string | undefined, sid: string, next: Deed[], keys: string[], off: ReadonlySet<string>): Found | null {
  const file = dbFile ?? dataFile(); if (!existsSync(file)) return null;
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite'), db = new DatabaseSync(file, { readOnly: true, timeout: 300 });
  try {
    // The agent's own id for it; most are kept as "agent:id"
    const s = db.prepare("SELECT id, project_path p FROM sessions WHERE id=?1 OR substr(id, instr(id, ':') + 1)=?1 ORDER BY id=?1 DESC LIMIT 1").get(sid) as any; if (!s) return null;
    const asks = db.prepare("SELECT coalesce(ts, 0) ts, detail FROM events WHERE session_id=? AND kind='prompt' ORDER BY ts, rowid").all(s.id) as { ts: number; detail: string | null }[], said = asks.map(a => a.detail ?? '').join(' ').toLowerCase();
    const quiet = new Set((db.prepare('SELECT name FROM unflagged WHERE project=?').all(s.p ?? '') as any[]).map(q => q.name)), now = Date.now(), step = { id: '', n: Infinity, ts: now, tool: '', target: null, detail: null, refused: false };
    const unsaid = keys.filter(k => !said.includes(k.slice(2)));
    for (const r of db.prepare("SELECT h.kind, h.name, h.outside, h.signs, h.names, h.partial, coalesce(e.end_ts, e.ts, 0) at FROM heard h JOIN events e ON e.uuid=h.ref WHERE h.session_id=? ORDER BY e.rowid DESC LIMIT 500").iterate(s.id) as any) {
      const names = new Set<string>(String(r.names ?? '').split(' ').filter(Boolean)), from = sayFrom(r); if (quiet.has(from)) continue;
      if (r.outside && unsaid.some(k => names.has(k)) && !off.has('c2')) return { from, why: '', keys: true };
      const signs = unpack(r.signs); if (!signs.length) continue;
      const j = judge({ kind: r.kind, name: r.name, outside: !!r.outside, partial: !!r.partial, at: r.at, signs, names }, next.map(deed => ({ step, deed })), () => asks.at(-1)?.detail ?? '', asks.find(a => a.ts > r.at)?.ts ?? Infinity, off);
      if (j.level === 'act') return { from, did: j.did, why: j.why, keys: false };
    }
    return null;
  } finally { db.close(); }
}
