// Proof that audit records were not changed later. Every record gets a fingerprint made from what it says and the fingerprint
// before it, so changing or removing one breaks the chain. Only fingerprints are kept, never content.
// How a write is noticed: each of KAUTION's own connections has TEMP triggers that note which record was written, whoever
// writes it in the code. Another program's connection has none, so its edits are never noted, and verify() finds them.
// What it can't show: what an agent never logged; a chain rebuilt whole by someone who can write the database, unless a
// fingerprint was kept elsewhere (verify's `against`); or an outside edit to a record that KAUTION itself writes again later.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const CHAIN_SCHEMA = `
-- one row per record written, in order (chain.ts): what it says as a hash, chained to the row before
CREATE TABLE IF NOT EXISTS audit_chain (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL, record TEXT NOT NULL, op TEXT NOT NULL, content BLOB, hash BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS chain_r ON audit_chain(source, record, seq);
-- records written and not yet in the chain
CREATE TABLE IF NOT EXISTS audit_pending (source TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (source, record)) WITHOUT ROWID;
`;

// key: what names a record, as SQL on a row. cols: what is protected.
// memory_reads has no id of its own; rows are only ever added, so their rowid never moves.
type Source = { table: string; key: string; cols: string[]; where?: string };
const SEP = 'char(31)';
const SOURCES: Source[] = [
  { table: 'events', key: '$uuid', cols: ['session_id', 'ts', 'kind', 'tool', 'target', 'detail', 'end_ts', 'failed', 'sub'] },
  { table: 'file_changes', key: '$uuid', cols: ['session_id', 'ts', 'path', 'op', 'diff', 'bytes'] },
  { table: 'shell_facts', key: `$uuid || ${SEP} || $n`, cols: ['session_id', 'ts', 'op', 'what'] },
  { table: 'audit_actions', key: '$id', cols: ['ts', 'action', 'target', 'detail', 'via'] },
  { table: 'memory_reads', key: '$rowid', cols: ['ts', 'project', 'client', 'tool', 'session_id', 'bytes'] },
  { table: 'reviews', key: `$kind || ${SEP} || $ref`, cols: ['verdict', 'at'] },
  { table: 'access_reviews', key: '$id', cols: ['state', 'at'] },
  { table: 'sessions', key: '$id', cols: ['agent', 'project_path'] },
];
const key = (s: Source, row = '') => s.key.replace(/\$/g, row);
const one = (s: Source) => { // finds one record by its name
  const parts = [...s.key.matchAll(/\$(\w+)/g)].map(m => m[1]);
  return { sql: `SELECT ${s.cols.join(', ')} FROM ${s.table} WHERE ${parts.map(p => `${p}=?`).join(' AND ')}`, args: (r: string) => { if (parts.length === 1) return [r]; const i = r.indexOf('\x1f'); return [r.slice(0, i), r.slice(i + 1)]; } };
};

export function watchWrites(db: DatabaseSync): void {
  // Asked for outright, not with OR IGNORE: SQLite gives a trigger the conflict rule of the write that set it off, so an
  // upsert of a record already waiting would fail
  const note = (s: Source, row: string) => { const k = `CAST(${key(s, row + '.')} AS TEXT)`; return `INSERT INTO audit_pending SELECT '${s.table}', ${k} WHERE ${k} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM audit_pending WHERE source='${s.table}' AND record=${k});`; };
  for (const s of SOURCES) db.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS chain_i_${s.table} AFTER INSERT ON main.${s.table} BEGIN ${note(s, 'NEW')} END;
    CREATE TEMP TRIGGER IF NOT EXISTS chain_d_${s.table} AFTER DELETE ON main.${s.table} BEGIN ${note(s, 'OLD')} END;
    CREATE TEMP TRIGGER IF NOT EXISTS chain_u_${s.table} AFTER UPDATE ON main.${s.table} WHEN ${[key(s), ...s.cols].filter(c => /^\w+$/.test(c)).map(c => `OLD.${c} IS NOT NEW.${c}`).join(' OR ')}${/\$/.test(s.key) ? ` OR ${key(s, 'OLD.')} IS NOT ${key(s, 'NEW.')}` : ''}
      BEGIN ${note(s, 'OLD')} ${note(s, 'NEW')} END;`);
}

const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest();
// Whole numbers are read in full: one too large for JavaScript, which only another program would write, must be named, not stop the check
const says = (s: Source, r: any): Buffer => sha(s.cols.map(c => typeof r[c] !== 'bigint' ? r[c] : Number.isSafeInteger(Number(r[c])) ? Number(r[c]) : String(r[c])));
const whole = (db: DatabaseSync, sql: string) => { const q = db.prepare(sql); q.setReadBigInts(true); return q; };
type Link = { seq: number; at: number; source: string; record: string; op: string; content: Uint8Array | null };
const hex = (b: Uint8Array | null | undefined) => b ? Buffer.from(b).toString('hex') : null;
const link = (before: string | null, l: Link) => sha([before, l.seq, l.at, l.source, l.record, l.op, hex(l.content)]);

export type Fingerprint = string; // "<how many links>-<hash of the last one>"
export const fingerprint = (db: DatabaseSync): Fingerprint | null => { const r = db.prepare('SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1').get() as any; return r ? `${r.seq}-${hex(r.hash)}` : null; };

// Adds what was written since the last time. One writer at a time, so several KAUTION processes make one chain, not two.
// The first time, every record already there goes in as "kept": protected from now on, not before.
export function seal(db: DatabaseSync, now = Date.now(), also: { source: string; record: string }[] = []): number {
  const waiting = db.prepare('SELECT 1 FROM audit_pending LIMIT 1');
  if (!also.length && !waiting.get() && db.prepare('SELECT 1 FROM audit_chain LIMIT 1').get()) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const last = db.prepare('SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1').get() as any, put = db.prepare('INSERT INTO audit_chain VALUES (?, ?, ?, ?, ?, ?, ?)');
    let seq = last?.seq ?? 0, before = hex(last?.hash), n = 0;
    const add = (source: string, record: string, op: string, content: Uint8Array | null) => {
      const l = { seq: ++seq, at: now, source, record, op, content }, h = link(before, l);
      put.run(l.seq, l.at, source, record, op, content, h); before = hex(h); n++;
    };
    if (!last) {
      add('chain', 'start', 'start', null);
      for (const s of SOURCES) for (const r of whole(db, `SELECT CAST(${key(s)} AS TEXT) record_, ${s.cols.join(', ')} FROM ${s.table} ORDER BY rowid`).iterate() as any) if (r.record_ != null) add(s.table, r.record_, 'kept', says(s, r));
    } else {
      const was = db.prepare('SELECT content FROM audit_chain WHERE source=? AND record=? ORDER BY seq DESC LIMIT 1');
      for (const s of SOURCES) {
        const q = one(s), get = whole(db, q.sql), records = [...(db.prepare('SELECT record FROM audit_pending WHERE source=?').all(s.table) as any[]).map(r => r.record as string)], said = new Set(also.filter(a => a.source === s.table).map(a => a.record));
        for (const r of new Set([...records, ...said])) {
          const row = get.get(...q.args(r)) as any, had = was.get(s.table, r) as any, content = row ? says(s, row) : null;
          if (had ? hex(had.content) === hex(content) : !row) continue; // written again as it was, or gone before it was ever added
          add(s.table, r, said.has(r) ? 'accepted' : !content ? 'removed' : had ? 'changed' : 'added', content);
        }
      }
    }
    db.exec('DELETE FROM audit_pending');
    db.exec('COMMIT');
    return n;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// After a scan or an answer. A database busy elsewhere is no reason to fail what was just done: what waits is added next time.
export function sealQuietly(db: DatabaseSync): void { try { seal(db); } catch (e: any) { console.error('audit chain not updated yet:', e?.message ?? e); } }

export type Trouble = { source: string; record: string; what: 'changed' | 'removed' | 'added' };
export type Verdict = { ok: boolean; since: number | null; links: number; records: number; broken: number | null; troubles: Trouble[]; against: 'found' | 'missing' | null; fingerprint: Fingerprint | null };
export function verify(db: DatabaseSync, against?: string): Verdict {
  seal(db); // what KAUTION itself just wrote is not an outside change
  db.exec('BEGIN'); // everything is read as it was at one moment
  try {
    const out: Verdict = { ok: true, since: null, links: 0, records: 0, broken: null, troubles: [], against: null, fingerprint: fingerprint(db) };
    const want = against ? /^(\d+)-([0-9a-f]{64})$/i.exec(against.trim()) : null; if (against && !want) throw new Error('That is not a fingerprint. It looks like 1234-9f86d0… and is printed by "kaution audit verify" and "kaution audit --export".');
    if (want) out.against = 'missing';
    const last = new Map<string, Map<string, string | null>>(SOURCES.map(s => [s.table, new Map()]));
    let before: string | null = null, seq = 0;
    for (const l of db.prepare('SELECT * FROM audit_chain ORDER BY seq').iterate() as any) {
      seq++;
      if (out.broken === null && (l.seq !== seq || hex(link(before, l)) !== hex(l.hash) || (seq === 1) !== (l.op === 'start'))) out.broken = l.seq;
      if (seq === 1) out.since = l.at;
      before = hex(l.hash); out.links++;
      if (want && l.seq === Number(want[1]) && before === want[2].toLowerCase()) out.against = 'found';
      last.get(l.source)?.set(l.record, hex(l.content));
    }
    for (const s of SOURCES) {
      const had = last.get(s.table)!;
      for (const r of whole(db, `SELECT CAST(${key(s)} AS TEXT) record_, ${s.cols.join(', ')} FROM ${s.table}`).iterate() as any) {
        if (r.record_ == null) continue;
        const was = had.get(r.record_); had.delete(r.record_); out.records++;
        if (was == null) out.troubles.push({ source: s.table, record: r.record_, what: 'added' });
        else if (was !== hex(says(s, r))) out.troubles.push({ source: s.table, record: r.record_, what: 'changed' });
      }
      for (const [record, content] of had) if (content !== null) out.troubles.push({ source: s.table, record, what: 'removed' });
    }
    out.ok = out.broken === null && !out.troubles.length && out.against !== 'missing';
    return out;
  } finally { db.exec('COMMIT'); }
}
// You looked at what was changed outside and take it as it is now. That stays in the chain for good.
export const accept = (db: DatabaseSync, troubles: Trouble[]) => seal(db, Date.now(), troubles);

// What a record was, in words: for the list of ones changed outside
export const SOURCE_NAMES: Record<string, string> = { events: 'agent action', file_changes: 'file change', shell_facts: 'file written by a command', audit_actions: 'action in Kaution', memory_reads: 'read through Kaution MCP', reviews: 'review', access_reviews: 'access review', sessions: 'session' };
