// Which sessions their agent no longer has. KAUTION keeps its copy when a log goes, so it has to say that the original is gone.
// Every reader says which log a session is in (own). A session is gone when none of its logs is there: you deleted it, or the
// agent cleaned it up; the disk can't tell which. A log that can't be reached or read is never taken for a deleted one.
import { statSync } from 'node:fs';
import { join, parse } from 'node:path';
import type { Db } from './db.ts';

export const GONE_SCHEMA = `
-- the logs each session is in. there: 0 when a log that holds many sessions no longer holds this one. session_id '': the log was read for this
CREATE TABLE IF NOT EXISTS session_logs (session_id TEXT NOT NULL, file TEXT NOT NULL, there INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (session_id, file));
CREATE INDEX IF NOT EXISTS sl_f ON session_logs(file);
CREATE TABLE IF NOT EXISTS sessions_gone (session_id TEXT PRIMARY KEY, at INTEGER); -- at: when that was noticed; null: gone before KAUTION looked`;

const said = new WeakMap<Db, Set<string>>(); // readers name every log on every scan: each is written once
export function own(db: Db, sid: string, file: string): void {
  const s = said.get(db) ?? said.set(db, new Set()).get(db)!, k = `${sid}\n${file}`; if (s.has(k)) return;
  db.prepare('INSERT OR IGNORE INTO session_logs(session_id, file) VALUES (?, ?)').run(sid, file); s.add(k);
}

// A log that can hold many sessions was read whole: these are in it, and any other it held was taken out.
export const listed = (db: Db, file: string) => !!db.prepare("SELECT 1 FROM session_logs WHERE session_id='' AND file=?").get(file);
export function holds(db: Db, file: string, sids: string[], whole: boolean): void {
  if (whole) db.prepare('UPDATE session_logs SET there=0 WHERE file=?').run(file);
  const put = db.prepare('INSERT INTO session_logs VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET there=1');
  for (const sid of ['', ...sids]) put.run(sid, file);
}

// true: there, false: not there, null: can't tell (no permission, or its drive or network share is not connected)
function there(file: string): boolean | null {
  const at = (p: string) => { try { statSync(p); return true; } catch (e: any) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? false : null; } };
  const f = at(file); return f === false && !at(parse(file).root) ? null : f;
}

// Sessions recorded before this was: the logs already read say where they were, by the session's id in the path.
function before(db: Db, claudeDir: string): void {
  const ids = new Map<string, string>();
  for (const s of db.prepare('SELECT id, dir FROM sessions WHERE id NOT IN (SELECT session_id FROM session_logs)').all() as any[]) {
    ids.set(String(s.id).split(':').at(-1)!, s.id);
    if (s.dir) own(db, s.id, join(claudeDir, 'projects', s.dir, s.id + '.jsonl'));
  }
  for (const { file } of db.prepare("SELECT file FROM ingest_state WHERE file NOT LIKE '~%'").all() as any[]) {
    if (/[\\/]subagents[\\/]/.test(file)) continue; // a helper's log, not the session's own
    for (const part of file.split(/[\\/]/)) for (const id of [part, part.replace(/\.\w+$/, ''), /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\.\w+$)/.exec(part)?.[0]]) { const sid = id && id.length > 7 && ids.get(id); if (sid) own(db, sid, file); }
  }
}

const EVERY = 20_000, looked = new WeakMap<Db, number>(); // scans run every second while agents work
// After every reader has run. A session that comes back (restored, or moved to the archive) is no longer marked.
export function settleGone(db: Db, claudeDir: string, now = Date.now()): void {
  if (now - (looked.get(db) ?? 0) < EVERY) return; looked.set(db, now);
  db.exec('BEGIN IMMEDIATE');
  try {
    const first = !db.prepare("SELECT 1 FROM ingest_state WHERE file='~gone:1'").get();
    if (first) { before(db, claudeDir); db.exec("INSERT INTO ingest_state VALUES ('~gone:1', 1)"); }
    const files = new Map<string, boolean | null>(), here = new Map<string, boolean>();
    for (const r of db.prepare("SELECT l.session_id sid, l.file, l.there FROM session_logs l JOIN sessions s ON s.id=l.session_id").all() as any[]) {
      if (r.there && !files.has(r.file)) files.set(r.file, there(r.file));
      here.set(r.sid, !!here.get(r.sid) || !!r.there && files.get(r.file) !== false);
    }
    const was = new Set((db.prepare('SELECT session_id FROM sessions_gone').all() as any[]).map(r => r.session_id)), add = db.prepare('INSERT INTO sessions_gone VALUES (?, ?)'), back = db.prepare('DELETE FROM sessions_gone WHERE session_id=?');
    for (const [sid, h] of here) if (!h && !was.has(sid)) add.run(sid, first ? null : now); else if (h && was.has(sid)) back.run(sid);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); said.delete(db); looked.delete(db); throw e; }
}

// null: still there, or not known
export const goneOf = (db: Db, sid: string): { at: number | null } | null => { const r = db.prepare('SELECT at FROM sessions_gone WHERE session_id=?').get(sid) as any; return r ? { at: r.at } : null; };
