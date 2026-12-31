// What every agent's reader shares: the audit tables it writes to, scanning for sensitive data, and tailing a log.
import { openSync, readFileSync, readSync, closeSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../db.ts';
import { filesUnder, sizeOf } from '../disk.ts';
import { detect, redact, redactCut, isEnvFile } from '../detect.ts';
import { normPath, trimSep, under, isTemp } from '../paths.ts';
import { shellFacts } from '../shell.ts';
import { outcome } from '../checks.ts';
import { hear, pack } from '../inject.ts';
import { sourceOf } from '../after.ts';
import { turn } from '../turns.ts';
import { due, late, later, read, room } from '../rounds.ts';

export const MAX_DIFF = 20_000;
export const MAX_FILE = 300_000; // shortcut: larger files get no before/after diff, only their list of edits

// Every string inside a value. Scanning JSON text instead would hide secrets behind \\n and \\" escapes.
export function strings(v: unknown): string[] {
  return typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
}
const exitOf = (v: any, deep = 0): number | null => {
  if (!v || typeof v !== 'object' || deep > 4) return null;
  for (const k of ['exit_code', 'exitCode', 'exit', 'returncode', 'returnCode']) if (Number.isInteger(v[k])) return v[k];
  for (const x of Object.values(v)) { const n = exitOf(x, deep + 1); if (n !== null) return n; }
  return null;
};
// What was printed, once: some logs keep the same text twice, for the model and for the screen
const printed = (v: any): string => typeof v?.content === 'string' ? v.content : [...new Set(strings(v))].join('\n');
export const maskAll = (v: any): any => typeof v === 'string' ? redact(v) : Array.isArray(v) ? v.map(maskAll)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAll(x)])) : v;

export function isContextPath(p: string): boolean {
  return /(^|[\\/])(CLAUDE|GEMINI|AGENTS|AGENTS\.override|copilot-instructions)\.md$/.test(p) || /[\\/]\.claude[\\/]projects[\\/][^\\/]+[\\/]memory[\\/]/.test(p);
}

export function toMs(ts: unknown): number | null {
  if (typeof ts === 'number') return ts;
  const n = typeof ts === 'string' ? Date.parse(ts) : NaN;
  return Number.isNaN(n) ? null : n;
}

export const prefixed = (t: string, p: string) => t.replace(/\n$/, '').split('\n').map(l => p + l).join('\n');

// "file:///Users/me/My%20App" (or "file:///c%3A/Users/me/app" on Windows) as a path. Null for folders on another machine.
export const folderOf = (uri: unknown, windows = process.platform === 'win32'): string | null => {
  try { return normPath(trimSep(fileURLToPath(String(uri), { windows }))); } catch { return null; }
};

// Answers you gave, and calls that only say back what the agent wrote
const OLD = 30 * 86_400_000; // orders in text from longer ago are not looked for: the first reading of years of logs would take minutes
const NOT_RUN = /^\s*(?:<tool_use_error>\s*)?(?:The user doesn't want to|Permission to use |This command requires approval|User (?:rejected|denied|declined)|Tool use was rejected|\[?Request interrupted)/i; // what the agent itself says of a step that never ran
const OWN_WORDS = /^(AskUserQuestion|\w+PlanMode|Todo\w*|Write|Edit|MultiEdit|NotebookEdit|FileChange)$/;
type Edit = { id: string; sid: string; ts: number | null; path: string; op: 'add' | 'update' | 'delete'; created?: boolean;
  text?: string; swaps?: [string, string][]; diff?: string }; // the whole new file, or old/new pairs, or ready-made diff lines

// The database itself failed (busy, full, damaged). Never taken for an odd log: what was not saved must be read again
export const fromDatabase = (e: any): boolean => e?.code === 'ERR_SQLITE_ERROR';
// Logs already reported as unreadable, so each is said once and not at every reading
const reported = new Set<string>();

export class Writer {
  protected agent = 'claude-code'; // whose logs these are, for what is reported as a gap
  protected s: Record<string, any>;
  protected db: Db;
  touched = new Set<string>();
  constructor(db: Db) {
    this.db = db;
    // real transcripts have missing/odd-typed fields; SQLite only binds null/number/string
    const bind = (v: unknown) => v === undefined ? null : typeof v === 'boolean' ? +v : v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
    const p = (sql: string) => { const st = db.prepare(sql); return { run: (...a: unknown[]) => st.run(...(a.map(bind) as any[])), get: (...a: any[]) => st.get(...a) }; };
    this.s = {
      session: p('INSERT OR IGNORE INTO sessions(id, dir) VALUES (?, ?)'),
      setCwd: (st => ({ ...st, run: (cwd: unknown, sid: string) => st.run(typeof cwd === 'string' ? normPath(cwd) : cwd, sid) }))(p('UPDATE sessions SET project_path=? WHERE id=? AND project_path IS NULL')), // one spelling per Windows folder
      times: p('UPDATE sessions SET started=min(coalesce(started, ?1), ?1), ended=max(coalesce(ended, ?1), ?1) WHERE id=?2'),
      title: p('UPDATE sessions SET title=? WHERE id=?'),
      aiTitle: p('UPDATE sessions SET ai_title=? WHERE id=?'),
      lastPrompt: p('UPDATE sessions SET last_prompt=? WHERE id=?'),
      firstPrompt: p('UPDATE sessions SET first_prompt=? WHERE id=? AND first_prompt IS NULL'),
      model: p('UPDATE sessions SET model=? WHERE id=?'),
      msg: p('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET out_tok=max(out_tok, excluded.out_tok)'),
      billing: p('INSERT OR REPLACE INTO billing VALUES (?, ?, ?)'),
      event: p(`INSERT INTO events(uuid, session_id, ts, kind, tool, target, detail, sub) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(uuid) DO UPDATE SET kind=excluded.kind, tool=excluded.tool, target=excluded.target, detail=excluded.detail, sub=excluded.sub`),
      ended: p('UPDATE events SET end_ts=?, failed=? WHERE uuid=?'),
      cmdOf: p('SELECT target FROM events WHERE uuid=?'),
      toolOf: p('SELECT tool FROM events WHERE uuid=?'),
      parent: p('UPDATE sessions SET parent_id=? WHERE id=?'),
      after: p('SELECT after FROM file_versions WHERE session_id=? AND path=? AND last_ts<=?'),
      version: p(`INSERT INTO file_versions VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6) ON CONFLICT DO UPDATE SET
        before=iif(?5 < first_ts, ?3, before), created=iif(?5 < first_ts, ?6, created), first_ts=min(first_ts, ?5),
        after=iif(?5 >= last_ts, ?4, after), last_ts=max(last_ts, ?5)`),
      change: p('INSERT INTO file_changes VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uuid) DO UPDATE SET diff=excluded.diff'),
      noFacts: p('DELETE FROM shell_facts WHERE uuid=?'),
      fact: p('INSERT INTO shell_facts VALUES (?, ?, ?, ?, ?, ?)'),
      isCheck: p("SELECT 1 FROM shell_facts WHERE uuid=? AND op='check'"),
      proof: p(`INSERT INTO check_results VALUES (?, ?, ?, ?) ON CONFLICT(uuid) DO UPDATE SET result=excluded.result, bad=excluded.bad, good=excluded.good WHERE excluded.result != 'unknown'`),
      folder: p('SELECT project_path p FROM sessions WHERE id=?'),
      finding: p('INSERT INTO findings(session_id, ref, field, type, masked, sure, name) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET sure=max(coalesce(sure, 0), excluded.sure), name=coalesce(name, excluded.name)'),
      callOf: p('SELECT tool, target, ts FROM events WHERE uuid=?'),
      heard: p('INSERT INTO heard VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(ref) DO UPDATE SET kind=excluded.kind, name=excluded.name, outside=excluded.outside, signs=excluded.signs, names=excluded.names, partial=excluded.partial'),
      unheard: p('DELETE FROM heard WHERE ref=?'),
      pr: p('INSERT OR IGNORE INTO pr_links VALUES (?, ?)'),
      getOff: p('SELECT offset FROM ingest_state WHERE file=?'),
      setOff: p('INSERT OR REPLACE INTO ingest_state VALUES (?, ?)'),
      getMark: p('SELECT mark FROM log_marks WHERE file=?'),
      setMark: p('INSERT OR REPLACE INTO log_marks VALUES (?, ?)'),
      noMark: p('DELETE FROM log_marks WHERE file=?'),
      gap: p('INSERT OR REPLACE INTO gaps VALUES (?, ?, ?)'),
      agent: p('UPDATE sessions SET agent=? WHERE id=?'),
      via: p('UPDATE sessions SET via=? WHERE id=? AND via IS NULL'), // where it began, if it moved later
      viaNow: p('UPDATE sessions SET via=? WHERE id=? AND via IS NOT ?'),
      bytes: p('UPDATE sessions SET claude_bytes=? WHERE id=?'), // the log's size, whichever agent wrote it
    };
  }

  protected scan(sid: string, ref: string, field: string, v: unknown) {
    for (const f of strings(v).flatMap(detect)) this.s.finding.run(sid, ref, field, f.type, f.masked, +f.sure, f.name);
  }

  // What a call gave back, for every agent: looked through for keys, and for text that gives the agent orders. Call it once the
  // call itself is recorded. The words are not kept, only what was found in them.
  protected heard(sid: string, id: string, v: unknown) {
    this.scan(sid, id, 'tool_result', v); this.listen(sid, id, v);
  }
  protected listen(sid: string, id: string, v: unknown) {
    const call = this.s.callOf.get(id) as any, text = typeof v === 'string' ? v : [...new Set(strings(v))].join('\n');
    if (!call?.tool || text.length < 12 || OWN_WORDS.test(call.tool) || NOT_RUN.test(text) || call.ts && Date.now() - call.ts > OLD) return;
    const from = sourceOf(call.tool, call.target), h = hear(text, { own: /^skill$/i.test(call.tool), names: !!from.outside });
    if (h.signs.length || h.partial || from.outside && h.names.length) this.s.heard.run(id, sid, from.kind, redact(from.name), from.outside, pack(h.signs), redact(h.names.join(' ')), h.partial); else this.s.unheard.run(id);
  }

  // The permission setting a session ran under, stored only when it changes. key groups equal settings; label is what you read.
  private modes = new Map<string, string>();
  protected mode(sid: string, id: string, ts: number | null, key: string, label: string) {
    if (!ts || this.modes.get(sid) === key) return;
    this.modes.set(sid, key);
    this.s.event.run(id, sid, ts, 'mode', key, redact(label), null, 0);
  }

  protected gap(agent: string, type: string, ts: number | null) { this.s.gap.run(agent, type.slice(0, 120), ts); }

  // A log that can't be read is left out and the others go on: made by another user ("sudo claude"), or closed to us by the system.
  // One that was deleted a moment ago is nothing to report.
  protected missed(path: string, e: any): void {
    if (fromDatabase(e)) throw e;
    read(path); // it won't come, so the first reading must not wait for it
    if (e?.code === 'ENOENT' || reported.has(path)) return;
    reported.add(path);
    this.gap(this.agent, `a log that could not be read (${e?.code ?? e?.message ?? e})`, Date.now());
  }
  // One record of a log. An odd one is skipped and reported, and the rest of the log is still read
  protected record(work: () => void): void {
    try { work(); } catch (e: any) {
      if (fromDatabase(e)) throw e;
      this.gap(this.agent, `a record in a shape KAUTION does not know (${e?.message ?? e})`, Date.now());
    }
  }

  protected start(sid: string, agent: string, folder?: string) {
    this.s.session.run(sid, null);
    this.s.agent.run(agent, sid);
    if (folder) this.s.setCwd.run(folder, sid);
    this.touched.add(sid);
  }

  // The tool a session ran in. first: keep what was set first (a session resumed elsewhere began where it began).
  private vias = new Set<string>();
  via(sid: string, via: string | null | undefined, first = true) {
    if (!via || first && this.vias.has(sid)) return;
    this.vias.add(sid);
    if (first) this.s.via.run(via, sid); else this.s.viaNow.run(via, sid, via);
  }

  size(sid: string, files: string[]) { this.s.bytes.run(files.reduce((a, f) => a + (f ? sizeOf(f) : 0), 0), sid); }

  protected ask(id: string, sid: string, ts: number | null, raw: string) {
    const text = raw.trim();
    if (!text) return;
    this.s.event.run(id, sid, ts, 'prompt', null, null, redactCut(text, 20_000));
    this.s.firstPrompt.run(redactCut(text, 2000), sid);
    this.scan(sid, id, 'prompt', text);
  }

  // Files a command wrote and the tests it ran. Every reader calls this for any call that carries a command, whatever the
  // tool is called. The whole command is read here, as only its start is kept. cwd: where it ran, when the log says.
  protected ran(id: string, sid: string, ts: number | null, cmd: unknown, cwd?: unknown) {
    if (typeof cmd !== 'string' || !cmd) return;
    const project = (this.s.folder.get(sid) as any)?.p ?? null, dir = typeof cwd === 'string' && cwd ? normPath(cwd) : project;
    this.s.noFacts.run(id);
    shellFacts(cmd, dir).filter(f => f.op === 'check' || !isTemp(f.what) || under(f.what, project)).forEach((f, i) => this.s.fact.run(id, i, sid, ts, f.op, redact(f.what)));
  }

  // Whether the tests or builds in a command passed. Call it after ran(), with whatever the log holds of what was printed: text,
  // or an object with the text and the exit code somewhere in it. ok: how the command ended, when the log says it outright.
  protected proved(id: string, cmd: unknown, output: unknown, ok: boolean | null = null) {
    if (typeof cmd !== 'string' || output == null || !this.s.isCheck.get(id)) return;
    const code = exitOf(output), o = outcome(cmd, printed(output), code === null ? ok : code === 0);
    this.s.proof.run(id, o.result, o.bad, o.good);
  }

  // One change to one file, for agents that log the change but not the file. The text after it is worked out when possible.
  protected edit({ id, sid, ts, path, op, created, text, swaps, diff }: Edit) {
    const lines = diff ?? (swaps ? swaps.map(([a, b]) => [a && prefixed(a, '-'), b && prefixed(b, '+')].filter(Boolean).join('\n')).join('\n') : prefixed(text ?? '', '+'));
    const bytes = Buffer.byteLength(text ?? swaps?.map(s => s[1]).join('\n') ?? lines.split('\n').filter(l => l[0] === '+').map(l => l.slice(1)).join('\n'));
    this.scan(sid, id, 'tool_input', [text, swaps, diff]);
    this.s.change.run(id, sid, ts, path, op, redactCut(lines, MAX_DIFF) + (lines.length > MAX_DIFF ? '\n…(truncated)' : ''), bytes);
    if (isEnvFile(path)) this.s.finding.run(sid, id, 'file_path', 'env_file', basename(path), 0, null);
    if (isContextPath(path)) this.s.event.run(id + ':ctx', sid, ts, 'memory_update', 'FileChange', path, null, 0);
    if (!ts) return;
    let after: string | null = null;
    if (text !== undefined) after = text.length <= MAX_FILE ? redact(text) : null;
    else if (op === 'delete') after = '';
    else if (swaps) {
      after = (this.s.after.get(sid, path, ts) as any)?.after ?? null;
      for (const [a, b] of swaps) { const from = redact(a); after = after === null || !from || !after.includes(from) ? null : after.replace(from, () => redact(b)); }
    }
    this.s.version.run(sid, path, null, after, ts, created ? 1 : 0);
  }

  // Whether a log needs reading, by when it was last changed and its size: a different one of either means yes. Size too, as some
  // systems write the time down late. Null: nothing new, or not its turn yet (rounds.ts). from: where to go on; a log rewritten
  // in place starts over. mark: taken before the reading, so what is written meanwhile is found next time.
  protected changed(path: string, at?: number): { size: number; from: number; mark: string } | null {
    let st; try { st = statSync(path); } catch (e) { this.missed(path, e); return null; }
    const size = st.size, mark = `${size}:${Math.floor(st.mtimeMs)}`, was = (this.s.getOff.get(path) as any)?.offset as number | undefined, had = (this.s.getMark.get(path) as any)?.mark;
    if (was !== undefined && (had === mark || had === undefined && was === size)) { if (!had) this.s.setMark.run(path, mark); read(path); return null; } // read before marks were kept: only noted
    return due(path, at ?? st.mtimeMs) ? { size, mark, from: was !== undefined && was < size ? was : 0 } : null;
  }
  // Read to its end, or only as far as its turn went
  whole(path: string): boolean { return !!this.s.getMark.get(path); }

  // Read a log whole whenever it changed, for logs whose lines only make sense together. Ids stop repeats from doubling.
  // whole: the file is one JSON value, not one per line.
  protected readAll(path: string, use: (records: any[]) => void, whole = false): number {
    const c = this.changed(path); if (!c) return 0;
    if (c.size > room()) { later(path); return 0; }
    const out: any[] = [];
    let text: string; try { text = readFileSync(path, 'utf8'); } catch (e) { this.missed(path, e); return 0; }
    if (whole) try { out.push(JSON.parse(text)); } catch { return 0; } // still being written: next scan
    else for (const l of text.split('\n')) if (l.trim()) try { const o = JSON.parse(l); if (o && typeof o === 'object') out.push(o); } catch { /* still being written */ }
    turn(this.db, () => { this.record(() => use(out)); this.s.setOff.run(path, c.size); this.s.setMark.run(path, c.mark); });
    read(path);
    return out.length;
  }

  // Incremental tail: only complete lines; a rewritten file is re-read from 0 (PKs dedupe). at: when its group last changed.
  protected readNew(path: string, each: (o: any) => void, at?: number): number {
    const c = this.changed(path, at); if (!c) return 0;
    const off = c.from, all = c.size - off, some = Math.min(all, room());
    const buf = Buffer.alloc(some);
    try {
      const fd = openSync(path, 'r');
      try { readSync(fd, buf, 0, buf.length, off); } finally { closeSync(fd); }
    } catch (e) { this.missed(path, e); return 0; }
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) { (some < all ? later : read)(path); return 0; }
    let n = 0, cut = some < all;
    turn(this.db, more => {
      this.s.noMark.run(path); // until all of it is read
      let at = 0;
      for (let to = 0; at < end; at = to + 1) {
        if (n % 20 === 0 && late()) { cut = true; break; }
        more(() => this.s.setOff.run(path, off + at)); // the next reading goes on from here
        to = buf.indexOf(0x0a, at);
        const raw = buf.toString('utf8', at, to);
        if (!raw || raw.includes('"type":"api-request-blob"') || raw.includes('"type":"api-request"')) continue;
        let o: any;
        try { o = JSON.parse(raw); } catch { continue; }
        if (!o || typeof o !== 'object') continue; // a bare value says nothing
        this.record(() => each(o));
        n++;
      }
      this.s.setOff.run(path, off + Math.min(at, end + 1)); if (!cut) this.s.setMark.run(path, c.mark);
    });
    (cut ? later : read)(path);
    return n;
  }
}

export function dirSize(p: string): number {
  return filesUnder(p).reduce((n, f) => n + sizeOf(f), 0);
}

export function registerProjects(db: Db): void {
  db.exec(`INSERT OR IGNORE INTO projects(path, dir) SELECT project_path, max(dir) FROM sessions WHERE project_path IS NOT NULL GROUP BY project_path;
    UPDATE projects SET dir=(SELECT max(dir) FROM sessions WHERE project_path=projects.path) WHERE dir IS NULL`);
}
