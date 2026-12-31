import { GONE_SCHEMA } from './gone.ts';
import { connectorTool } from './names.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { redact } from './detect.ts';
import { shellFacts } from './shell.ts';
import { CHAIN_SCHEMA, watchWrites } from './chain.ts';

// All timestamps are epoch milliseconds.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  path TEXT PRIMARY KEY, dir TEXT,
  label_sens TEXT, label_priv TEXT, label_source TEXT NOT NULL DEFAULT 'auto');
-- the name an agent's own app gives a project folder (the GitHub Copilot app's Projects), shown instead of the folder name
CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, rule TEXT, severity TEXT, title TEXT, detail TEXT, session_id TEXT, project TEXT, first_at INTEGER, last_at INTEGER, state TEXT NOT NULL DEFAULT 'new', ref TEXT); -- ref: what a connector's alert is reviewed as
-- your answer on each thing flagged: real, false, ignored or fixed; none means it still needs a review (src/reviews.ts)
CREATE TABLE IF NOT EXISTS reviews (kind TEXT NOT NULL, ref TEXT NOT NULL, verdict TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, ref));
-- your answer in Access review, one row per recorded call: ok = acknowledged, guard = needs a guardrail (src/access.ts)
-- every answer you gave, with your note and how serious it was then (src/levels.ts)
CREATE TABLE IF NOT EXISTS review_log (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref TEXT NOT NULL, verdict TEXT, note TEXT, level TEXT, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS rl_r ON review_log(kind, ref);
-- names you said not to flag in a project
CREATE TABLE IF NOT EXISTS unflagged (project TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (project, name));
CREATE TABLE IF NOT EXISTS access_reviews (id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('ok', 'guard')), at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS alert_rules (rule TEXT PRIMARY KEY, muted INTEGER);
-- answers KAUTION keeps for itself: whether it runs in the background, and whether the first-start message was shown
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- alerts told as they happened; text: what was said, null for one that was there before real-time alerts were on
CREATE TABLE IF NOT EXISTS alerts_told (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event TEXT, at INTEGER NOT NULL, text TEXT);
CREATE TABLE IF NOT EXISTS audit_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, action TEXT, target TEXT, detail TEXT, via TEXT); -- what was done in KAUTION itself; via: from the command line, else the dashboard
CREATE TABLE IF NOT EXISTS estimated (id TEXT PRIMARY KEY); -- messages whose tokens were worked out from text: the agent records none
CREATE TABLE IF NOT EXISTS project_names (path TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL);
-- names you gave a project (id = its path) or a session (id = its id) here. Only KAUTION shows them: no agent, log or
-- folder is changed, and scans never overwrite them
CREATE TABLE IF NOT EXISTS renames (kind TEXT NOT NULL CHECK (kind IN ('project', 'session')), id TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, id));
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, project_path TEXT, dir TEXT, agent TEXT NOT NULL DEFAULT 'claude-code',
  title TEXT, ai_title TEXT, first_prompt TEXT, last_prompt TEXT,
  started INTEGER, ended INTEGER, model TEXT, summary TEXT,
  claude_bytes INTEGER, du_start_kb INTEGER, du_last_kb INTEGER,
  label_sens TEXT, label_priv TEXT, label_source TEXT NOT NULL DEFAULT 'auto', parent_id TEXT,
  via TEXT); -- via: the tool it ran in ("Copilot CLI", "VS Code", "Claude app"), when the log says
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, session_id TEXT, ts INTEGER, model TEXT,
  in_tok INTEGER, out_tok INTEGER, cache_create INTEGER, cache_read INTEGER);
-- what else decides a call's price (costs.ts): tokens it saved for an hour rather than five minutes, and a multiplier (fast mode, US only)
CREATE TABLE IF NOT EXISTS billing (id TEXT PRIMARY KEY, hour INTEGER, rate REAL);
CREATE TABLE IF NOT EXISTS events (
  uuid TEXT PRIMARY KEY, session_id TEXT, ts INTEGER, kind TEXT, tool TEXT, target TEXT, detail TEXT,
  end_ts INTEGER, failed INTEGER, sub INTEGER); -- sub: done by a subagent
CREATE TABLE IF NOT EXISTS file_changes (
  uuid TEXT PRIMARY KEY, session_id TEXT, ts INTEGER, path TEXT, op TEXT, diff TEXT, bytes INTEGER);
-- what a shell command did, worked out from its text (shell.ts): files written or deleted, tests and builds run
CREATE TABLE IF NOT EXISTS shell_facts (uuid TEXT, n INTEGER, session_id TEXT, ts INTEGER, op TEXT, what TEXT, PRIMARY KEY (uuid, n));
-- whether each test or build passed, read from what it printed (checks.ts); the output itself is not kept
CREATE TABLE IF NOT EXISTS check_results (uuid TEXT PRIMARY KEY, result TEXT NOT NULL, bad INTEGER, good INTEGER);
-- lines a session wrote and how many are still in the file (kept.ts). added is null when that can't be told; redone: a later
-- request had much of it written again; sig: what the edits and the file looked like when measured
CREATE TABLE IF NOT EXISTS kept (session_id TEXT, path TEXT, added INTEGER, kept INTEGER, redone INTEGER, last INTEGER, sig TEXT, PRIMARY KEY (session_id, path));
CREATE INDEX IF NOT EXISTS kp_p ON kept(path);
-- what agents sent about their calls to a model (telemetry.ts): a kind, a wait or a value, never any text
CREATE TABLE IF NOT EXISTS telemetry (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, agent TEXT NOT NULL, session_id TEXT, model TEXT, kind TEXT NOT NULL, ms REAL, value REAL);
CREATE INDEX IF NOT EXISTS tl_t ON telemetry(ts);
-- how you rated a session's work: 1 good, 0 not good
CREATE TABLE IF NOT EXISTS ratings (session_id TEXT PRIMARY KEY, good INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS findings (
  id INTEGER PRIMARY KEY, session_id TEXT, ref TEXT, field TEXT, type TEXT, masked TEXT,
  sure INTEGER, name TEXT, -- likely a real one (null: read before that was judged), and what it was assigned to
  UNIQUE(ref, field, type, masked));
-- what an agent read that gave orders, or that came from outside (inject.ts): signs, and the sites, files and packages it named. Never its words
CREATE TABLE IF NOT EXISTS heard (ref TEXT PRIMARY KEY, session_id TEXT, kind TEXT, name TEXT, outside INTEGER, signs TEXT NOT NULL, names TEXT, partial INTEGER);
CREATE INDEX IF NOT EXISTS hd_s ON heard(session_id);
CREATE TABLE IF NOT EXISTS pr_links (session_id TEXT, url TEXT, UNIQUE(session_id, url));
CREATE TABLE IF NOT EXISTS context_versions (
  id INTEGER PRIMARY KEY, project_path TEXT, kind TEXT, path TEXT, hash TEXT, ts INTEGER,
  content TEXT, changed_by_session TEXT, UNIQUE(path, ts));
CREATE TABLE IF NOT EXISTS resource_samples (
  session_id TEXT, ts INTEGER, cpu_pct REAL, cpu_sec REAL, rss_kb INTEGER, children INTEGER, commands TEXT, cpu_delta REAL);
-- masked text of each file before a session first touched it and after its last edit
CREATE TABLE IF NOT EXISTS file_versions (
  session_id TEXT, path TEXT, before TEXT, after TEXT, first_ts INTEGER, last_ts INTEGER, created INTEGER,
  PRIMARY KEY (session_id, path));
CREATE TABLE IF NOT EXISTS stories (session_id TEXT PRIMARY KEY, version INTEGER, built_at INTEGER, json TEXT);
CREATE TABLE IF NOT EXISTS summaries (scope TEXT, id TEXT, json TEXT, made_at INTEGER, PRIMARY KEY (scope, id));
-- kinds of log record an agent wrote that its reader doesn't know
CREATE TABLE IF NOT EXISTS gaps (agent TEXT, type TEXT, last_ts INTEGER, PRIMARY KEY (agent, type));
-- what you said a sensitive item is for; survives re-scans
CREATE TABLE IF NOT EXISTS purposes (project TEXT, type TEXT, masked TEXT, purpose TEXT, PRIMARY KEY (project, type, masked));
-- what agents connected through the MCP connector may read ('*' = every project; off unless listed), the projects left
-- out, the agents that connected, and every read they made
CREATE TABLE IF NOT EXISTS sharing (project TEXT PRIMARY KEY, since INTEGER);
CREATE TABLE IF NOT EXISTS sharing_out (project TEXT PRIMARY KEY, since INTEGER);
CREATE TABLE IF NOT EXISTS sharing_kept (project TEXT PRIMARY KEY, since INTEGER); -- what was shared when it was last turned off, to turn on again
CREATE TABLE IF NOT EXISTS connector_clients (client TEXT PRIMARY KEY, version TEXT, first_at INTEGER, last_at INTEGER);
CREATE TABLE IF NOT EXISTS memory_reads (ts INTEGER, project TEXT, client TEXT, tool TEXT, session_id TEXT, bytes INTEGER);
CREATE TABLE IF NOT EXISTS ingest_state (file TEXT PRIMARY KEY, offset INTEGER);
CREATE TABLE IF NOT EXISTS log_marks (file TEXT PRIMARY KEY, mark TEXT); -- each log's size and when it was last changed, when it was read to its end: the same again means nothing to read
CREATE TABLE IF NOT EXISTS last_found (made TEXT PRIMARY KEY, json TEXT); -- what was on disk when last looked, so the next start can answer at once (live.ts)
${GONE_SCHEMA}
CREATE INDEX IF NOT EXISTS ev_s ON events(session_id, ts);
CREATE INDEX IF NOT EXISTS ev_k ON events(kind, tool, session_id, ts);
CREATE INDEX IF NOT EXISTS fc_s ON file_changes(session_id, ts);
CREATE INDEX IF NOT EXISTS fc_p ON file_changes(path, ts);
CREATE INDEX IF NOT EXISTS sf_s ON shell_facts(session_id, ts);
CREATE INDEX IF NOT EXISTS msg_s ON messages(session_id);
CREATE INDEX IF NOT EXISTS fd_s ON findings(session_id);
CREATE INDEX IF NOT EXISTS rs_s ON resource_samples(session_id, ts);
`;

export type Db = DatabaseSync;

const VERSION = 15; // logs read again: 3 for permission modes, 5 for Copilot CLI and app sessions (mentions, app notices), 6 for the tool each session ran in, 7 and 8 for Copilot's and Codex's connector calls, 9 to drop findings that were only placeholders, 10 for files written by commands, 11 for what decides a call's price, 12 for how likely each key found is real, 13 to drop more placeholders, 14 for text that gives agents orders, 15 to drop private keys that code only makes up

// A version that only judges some found values anew needs only the logs they were found in. Not listed: every log is read again,
// which takes long for someone with many, so list a version here when it can be.
const ONLY: Record<number, string[]> = { 15: ['private_key'] };
const own = (sid: string) => String(sid).split(/[:/]/).at(-1)!, holdsLog = (file: string, sid: string) => own(sid).length > 7 && file.includes(own(sid));
export function readAgain(db: Db, was: number, now = VERSION, only = ONLY): void {
  const types = new Set<string>(); let every = false;
  for (let v = was + 1; v <= now; v++) if (only[v]) only[v].forEach(t => types.add(t)); else every = true;
  // a test-result reading (scan.ts) already done is not asked for a second time
  if (every) { db.exec("UPDATE findings SET ref='old:' || ref WHERE ref NOT LIKE 'ctx:%' AND ref NOT LIKE 'old:%'; DELETE FROM ingest_state WHERE file<>'~checks:2'"); return; }
  const sids = (db.prepare("SELECT DISTINCT session_id sid FROM findings WHERE ref NOT LIKE 'ctx:%' AND type IN (SELECT value FROM json_each(?))").all(JSON.stringify([...types])) as any[]).map(r => String(r.sid)); if (!sids.length) return;
  const files = (db.prepare("SELECT file FROM ingest_state WHERE file NOT LIKE '~%'").all() as any[]).map(r => String(r.file)), again = new Set(files.filter(f => sids.some(s => holdsLog(f, s))));
  if (sids.some(s => !files.some(f => holdsLog(f, s)))) { // in a file with many sessions, or its log is gone: read those that name no session
    const all = (db.prepare('SELECT id FROM sessions').all() as any[]).map(r => String(r.id)); for (const f of files) if (!all.some(s => holdsLog(f, s))) again.add(f);
  }
  const old = db.prepare("UPDATE findings SET ref='old:' || ref WHERE session_id=? AND ref NOT LIKE 'ctx:%' AND ref NOT LIKE 'old:%'"), drop = db.prepare('DELETE FROM ingest_state WHERE file=?');
  for (const s of sids) old.run(s); for (const f of again) drop.run(f);
}

// Upgrade in place. Claude deletes old logs, so nothing already collected is dropped: the logs that
// still exist are read again and update their own rows.
function upgrade(db: Db, path: string): void {
  if (path !== ':memory:' && !existsSync(path + '.bak')) db.prepare('VACUUM INTO ?').run(path + '.bak');
  db.function('redact', (t: any) => t == null ? null : redact(String(t)));
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE events ADD COLUMN end_ts INTEGER;
      ALTER TABLE events ADD COLUMN failed INTEGER;
      ALTER TABLE events ADD COLUMN sub INTEGER;
      ALTER TABLE sessions ADD COLUMN parent_id TEXT;
      ALTER TABLE resource_samples ADD COLUMN cpu_delta REAL;
      UPDATE resource_samples SET cpu_delta = max(0, cpu_sec - coalesce(
        (SELECT p.cpu_sec FROM resource_samples p WHERE p.session_id=resource_samples.session_id AND p.ts<resource_samples.ts ORDER BY p.ts DESC LIMIT 1), cpu_sec));
      -- version 1 stored these unmasked
      UPDATE events SET target=redact(target), detail=redact(detail);
      UPDATE file_changes SET diff=redact(diff);
      UPDATE sessions SET title=redact(title), ai_title=redact(ai_title), first_prompt=redact(first_prompt), last_prompt=redact(last_prompt);
      -- replaced by the re-read; scanClaude drops them once a session's log has been read again
      UPDATE events SET kind='old-prompt' WHERE kind='prompt';
      UPDATE findings SET ref='old:' || ref WHERE ref NOT LIKE 'ctx:%';
      DELETE FROM ingest_state;
      PRAGMA user_version=2;`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Cowork used to be listed as an agent of its own. It is Claude, run in Cowork: its sessions and your answers move over.
function joinCowork(db: Db): void {
  const has = (sql: string) => !!db.prepare(sql).get();
  if (has("SELECT 1 FROM sessions WHERE agent='claude-desktop' LIMIT 1")) db.exec(`BEGIN IMMEDIATE;
    DELETE FROM stories WHERE session_id IN (SELECT id FROM sessions WHERE agent='claude-desktop');
    UPDATE sessions SET agent='claude-code', via='Cowork' WHERE agent='claude-desktop'; COMMIT;`);
  if (has(`SELECT 1 FROM reviews WHERE ref LIKE '["claude-desktop"%' OR ref LIKE '%:claude-desktop:%' LIMIT 1`) || has("SELECT 1 FROM alerts WHERE id LIKE '%:claude-desktop:%' LIMIT 1")) db.exec(`BEGIN IMMEDIATE;
    UPDATE OR IGNORE reviews SET ref=replace(replace(ref, '["claude-desktop"', '["claude-code"'), ':claude-desktop:', ':claude-code:');
    UPDATE OR IGNORE alerts SET id=replace(id, ':claude-desktop:', ':claude-code:'), ref=replace(ref, '["claude-desktop"', '["claude-code"'); COMMIT;`);
}

// Connector calls recorded under their agent's one tool for them ("CallMcpTool") get the connector's name (names.ts), from
// the arguments kept with each. Those may be cut short, so they are searched, not parsed.
function nameConnectorCalls(db: Db): void {
  const say = (t: string, keys: string) => new RegExp(`"(?:${keys})":"([^"\\\\]+)"`).exec(t)?.[1];
  const todo = (db.prepare("SELECT uuid, session_id sid, tool, detail FROM events WHERE kind='tool' AND (tool LIKE '%mcp%' AND detail LIKE '%server%' OR tool LIKE '%dynamic%tool%' AND detail LIKE '%namespace%' OR tool LIKE 'mcp--%' OR tool LIKE '@%/%' OR tool LIKE '%\\_\\_\\_%' ESCAPE '\\') AND tool NOT LIKE 'mcp\\_\\_%' ESCAPE '\\'").all() as any[])
    .map(e => ({ ...e, to: connectorTool(e.tool, { server: say(e.detail ?? '', 'server|serverName|server_name|serverIdentifier|serverId|providerIdentifier|namespace'), tool: say(e.detail ?? '', 'toolName|tool_name') }) })).filter(e => e.to !== e.tool);
  if (!todo.length) return;
  const set = db.prepare('UPDATE events SET tool=? WHERE uuid=?'), again = db.prepare('DELETE FROM stories WHERE session_id=?');
  db.exec('BEGIN IMMEDIATE'); for (const e of todo) set.run(e.to, e.uuid); for (const sid of new Set(todo.map(e => e.sid))) again.run(sid); db.exec('COMMIT');
}

// Cursor's chats are read once more when they were recorded wrongly: a turn's steps under one id, so most were lost, or a
// look at a connector's tools counted as a call to it. The read replaces both.
function readCursorAgain(db: Db): void {
  if (db.prepare("SELECT 1 FROM events WHERE uuid LIKE 'cursor:%/s:r' OR uuid LIKE 'cursor:%/t:t' UNION SELECT 1 FROM messages WHERE id LIKE 'cursor:%/s' LIMIT 1").get()) db.exec("DELETE FROM ingest_state WHERE file LIKE '%state.vscdb'");
  const looks = (db.prepare("SELECT uuid, session_id sid, detail FROM events WHERE kind='tool' AND uuid LIKE 'cursor%' AND tool LIKE 'mcp\\_\\_%' ESCAPE '\\' AND length(detail) < 600").all() as any[])
    .filter(e => { try { return Object.keys(JSON.parse(e.detail)).sort().join() === 'namespace,toolName'; } catch { return false; } });
  if (!looks.length) return;
  const set = db.prepare("UPDATE events SET tool='GetDynamicTools' WHERE uuid=?"), again = db.prepare('DELETE FROM stories WHERE session_id=?');
  db.exec('BEGIN IMMEDIATE'); for (const e of looks) { set.run(e.uuid); again.run(e.sid); } db.exec('COMMIT');
}

// Commands recorded before their files were worked out, for sessions whose log is gone. Only the start of each was kept; the
// read that follows an upgrade does the rest again from the logs that are still there.
function readCommandsAgain(db: Db): void {
  const put = db.prepare('INSERT OR IGNORE INTO shell_facts VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const e of db.prepare("SELECT e.uuid, e.session_id sid, e.ts, e.target, s.project_path cwd FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' AND e.target IS NOT NULL AND (e.tool IN ('Bash', 'Command', 'PowerShell') OR e.tool LIKE '%terminal%' OR e.tool LIKE '%shell%')").all() as any[])
      shellFacts(e.target.length < 2000 ? e.target : e.target.replace(/\n[^\n]*$/, ''), e.cwd).forEach((f, i) => put.run(e.uuid, i, e.sid, e.ts, f.op, redact(f.what)));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// How far the logs have been read. first: never all of them, so what is recorded is only a part. again: all of them once, and an
// update has them read again. done: all of them, so only what changed since is read.
export type ReadState = 'first' | 'again' | 'done';
export function readState(db: Db): ReadState {
  if (!db.prepare("SELECT 1 FROM settings WHERE key='all_read'").get()) return 'first';
  return db.prepare("SELECT 1 FROM ingest_state WHERE file NOT LIKE '~%' LIMIT 1").get() || !db.prepare('SELECT 1 FROM sessions LIMIT 1').get() ? 'done' : 'again';
}
export const allRead = (db: Db) => { if (!db.prepare("SELECT 1 FROM settings WHERE key='all_read'").get()) db.prepare("INSERT INTO settings VALUES ('all_read', ?)").run(String(Date.now())); };

export function openDb(path: string): Db {
  if (path !== ':memory:') {
    if (isMainThread) process.umask(0o077); // set for the whole process, and a thread may not; the DB holds prompts and diffs: owner-only, including -wal/-shm/.bak
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path, { timeout: 5000 }); // `scan` can run while `start` is writing
  const was = (db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='sessions'").get() as any).n > 0
    ? (db.prepare('PRAGMA user_version').get() as any).user_version : VERSION;
  if (was < 2) upgrade(db, path);
  else if (was < VERSION) readAgain(db, was); // ids make the re-read add only what is new
  const older = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='sessions'").get() && !db.prepare("SELECT 1 FROM sqlite_master WHERE name='log_marks'").get();
  // NORMAL: with WAL the file can't be damaged by a crash. Only a power cut can lose the last moments, and logs are read again from where they were saved
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; ${SCHEMA} PRAGMA user_version=${VERSION};`);
  if (older && db.prepare('SELECT 1 FROM sessions LIMIT 1').get()) allRead(db); // from before this was kept
  if (!(db.prepare('PRAGMA table_info(sessions)').all() as any[]).some(c => c.name === 'via')) db.exec('ALTER TABLE sessions ADD COLUMN via TEXT');
  if (!(db.prepare('PRAGMA table_info(alerts)').all() as any[]).some(c => c.name === 'ref')) db.exec('ALTER TABLE alerts ADD COLUMN ref TEXT');
  if (!(db.prepare('PRAGMA table_info(alerts)').all() as any[]).some(c => c.name === 'level')) db.exec('ALTER TABLE alerts ADD COLUMN level TEXT; ALTER TABLE alerts ADD COLUMN because TEXT; ALTER TABLE alerts ADD COLUMN event TEXT'); // because: why it has that level; event: the step
  if (!(db.prepare('PRAGMA table_info(findings)').all() as any[]).some(c => c.name === 'sure')) db.exec('ALTER TABLE findings ADD COLUMN sure INTEGER; ALTER TABLE findings ADD COLUMN name TEXT');
  if (!(db.prepare('PRAGMA table_info(audit_actions)').all() as any[]).some(c => c.name === 'via')) db.exec('ALTER TABLE audit_actions ADD COLUMN via TEXT');
  db.exec(CHAIN_SCHEMA); watchWrites(db); // before anything below changes a record
  if (was < 10) readCommandsAgain(db);
  joinCowork(db); nameConnectorCalls(db); readCursorAgain(db);
  return db;
}

// After the first read since an upgrade: what a log that is still there no longer shows was not a real finding. One whose log
// is gone can't be looked at again, so it stays.
export function settleFindings(db: Db): void {
  const old = db.prepare("SELECT DISTINCT session_id sid FROM findings WHERE ref LIKE 'old:%'").all() as any[]; if (!old.length) return;
  const files = (db.prepare('SELECT file FROM ingest_state').all() as any[]).map(r => String(r.file));
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { sid } of old) {
      const read = files.some(f => holdsLog(f, String(sid)));
      if (!read) db.prepare("INSERT OR IGNORE INTO findings(session_id, ref, field, type, masked) SELECT session_id, substr(ref, 5), field, type, masked FROM findings WHERE session_id=? AND ref LIKE 'old:%'").run(sid);
      db.prepare("DELETE FROM findings WHERE session_id=? AND ref LIKE 'old:%'").run(sid);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
