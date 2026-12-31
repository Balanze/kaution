// The shared reader for every agent beyond the first four. A provider knows where one agent keeps its sessions and turns
// each log into plain records (a request, a reply, tokens, a tool call); this file stores them the same way for all of
// them, masked, so every page treats them alike. Logs are opened read-only and only read again when they change.
import { canon } from '../canon.ts';
import { connectorTool } from '../names.ts';
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.ts';
import { redact, redactCut } from '../detect.ts';
import { normPath } from '../paths.ts';
import { entries, statOf } from '../disk.ts';
import { fromDatabase, Writer, maskAll, toMs, registerProjects } from './writer.ts';
import { holds, listed } from '../gone.ts';
import { turn } from '../turns.ts';
import { due, later, read, room } from '../rounds.ts';
import { editorUserDir, VSCODE_BUILDS } from '../platform.ts';

type Env = Record<string, string | undefined>;
export type Ctx = { home: string; os: NodeJS.Platform; env: Env; editors: string[]; data: string; config: string };

// Where things are, for providers: the home folder, every VS Code-style editor's user folder, XDG data and config.
export function ctxOf(home = homedir(), os: NodeJS.Platform = process.platform, env: Env = process.env): Ctx {
  return {
    home, os, env, editors: VSCODE_BUILDS.map(b => editorUserDir(b, os, home, env)),
    data: env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(home, '.local', 'share'),
    config: env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, '.config'),
  };
}

export type Rec =
  | { k: 'prompt'; id: string; ts: number | null; text: string }
  | { k: 'reply'; id: string; ts: number | null; text: string }
  | { k: 'usage'; id: string; ts: number | null; model?: string | null; input: number; output: number; cacheRead?: number; cacheWrite?: number; estimated?: boolean }
  | { k: 'tool'; id: string; ts: number | null; name: string; args?: any; end?: number | null; failed?: boolean; call?: string; output?: any }; // output: what a command printed, read for its result and not kept

// One session as a provider read it. cwd: the folder it worked in; without one, it is grouped under `group` (or the agent).
export type Parsed = { sid: string; cwd?: string | null; group?: string | null; title?: string | null; model?: string | null;
  started?: number | null; ended?: number | null; parent?: string | null; recs: Rec[];
  drop?: string[] }; // ids KAUTION once gave these records, before it told them apart: taken out as the new ones go in

export type Provider = {
  id: string; name: string;
  roots(c: Ctx): [string, string][];          // folders or files it keeps history in, with a label: what discovery shows
  files(c: Ctx): string[];                     // the logs or databases to read
  parse(file: string, c: Ctx): Parsed[];       // every session in one of them
  apps?: string[]; ext?: string[]; cli?: string[];
};

// --- helpers providers share ---------------------------------------------------------------------------------------
export const ls = (d: string): string[] => entries(d)?.map(e => e.name) ?? [];
export const isDir = (p: string) => statOf(p)?.isDirectory() ?? false;
export const isFile = (p: string) => statOf(p)?.isFile() ?? false;
export const json = (p: string): any => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
export const jsonl = (p: string): any[] => { let t = ''; try { t = readFileSync(p, 'utf8'); } catch { return []; } return linesOf(t); };
export const linesOf = (t: string): any[] => t.split('\n').flatMap(l => { if (!l.trim()) return []; try { return [JSON.parse(l)]; } catch { return []; } });
export const parseMaybe = (v: unknown): any => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return v; } };
// Files under dir whose name passes `want`, down to `depth` folders.
export function walk(dir: string, want: (name: string, path: string) => boolean, depth = 6, skip?: Set<string>): string[] {
  const out: string[] = [];
  const go = (d: string, n: number) => {
    const es = entries(d); if (!es) return;
    for (const e of es) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (n > 0 && e.name !== '.git' && e.name !== 'node_modules' && !skip?.has(e.name)) go(p, n - 1); }
      else if (e.isFile() && want(e.name, p)) out.push(p);
    }
  };
  go(dir, depth);
  return out;
}
// A database opened read-only; nothing if it is missing, locked, or not what we expect.
let failed = 0; // databases that could not be read: what they hold is not known then
export function sqlite<T>(file: string, use: (db: DatabaseSync) => T, empty: T, timeout = 2000): T {
  if (!isFile(file)) return empty;
  let db: DatabaseSync | undefined;
  try { db = new DatabaseSync(file, { readOnly: true, timeout }); return use(db); } catch { failed++; return empty; } finally { try { db?.close(); } catch { /* closed */ } }
}
export const hasTable = (db: DatabaseSync, t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
export const cols = (db: DatabaseSync, t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(r => r.name));
// Seconds or milliseconds or ISO text as milliseconds.
export const ms = (v: unknown): number | null => { if (typeof v === 'number') return v < 1e11 ? v * 1000 : v; if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)) return ms(Number(v)); return toMs(v); };
export const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0;
// Text from content that is a string, or a list of {text} / {type:'text', text} parts.
export const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => typeof p === 'string' ? p : p?.type && !/text|input_text|output_text/.test(p.type) ? '' : p?.text ?? p?.data ?? '').filter(Boolean).join('\n') : c && typeof c === 'object' && typeof (c as any).text === 'string' ? (c as any).text : '';
// What each call returned, for logs that keep it in a later message as a tool_result block
export function answers(recs: Rec[], messages: any[]): Rec[] {
  const by = new Map(recs.flatMap(r => r.k === 'tool' && r.call ? [[r.call, r] as const] : []));
  for (const m of messages) for (const b of Array.isArray(m?.content) ? m.content : []) if (b?.type === 'tool_result') {
    const r = by.get(b.tool_use_id ?? b.toolUseID ?? b.toolUseId ?? b.id); if (r) r.output = b.content ?? b.run?.result ?? b.output;
  }
  return recs;
}
// The same for every other way of keeping it: any object that names a call and holds what it returned, wherever it is in the
// log. Agents spell both in many ways, and one nobody has seen yet is likely to use one of these. recs name their call in `call`.
const CALL = ['tool_use_id', 'toolUseId', 'toolUseID', 'tool_call_id', 'toolCallId', 'toolCallID', 'call_id', 'callId', 'callID', 'source_call_id'], GAVE = ['output', 'result', 'response', 'content', 'return_value', 'returnValue', 'toolResult', 'tool_result', 'rawOutput', 'text'];
export function paired(recs: Rec[], raw: unknown): Rec[] {
  const want = new Map(recs.flatMap(r => r.k === 'tool' && r.call && r.output === undefined ? [[String(r.call), r] as const] : [])); if (!want.size) return recs;
  const look = (v: any, deep: number) => {
    if (!v || typeof v !== 'object' || deep > 14) return;
    if (Array.isArray(v)) { for (const x of v) look(x, deep + 1); return; }
    const key = CALL.find(k => typeof v[k] === 'string'), id = key ? v[key] : /result|response|output/i.test(String(v.type ?? v.kind ?? '')) || v.response !== undefined ? v.id : undefined, r = id === undefined ? undefined : want.get(String(id));
    if (r && r.output === undefined) { const g = GAVE.find(k => v[k] != null && v[k] !== ''); if (g) { r.output = v[g]; return; } }
    for (const x of Object.values(v)) look(x, deep + 1);
  };
  look(raw, 0); return recs;
}
// Tokens from text, for agents that record none: about 4 characters a token.
export const est = (t: string) => Math.ceil((t?.length ?? 0) / 4);
// "file:///C:/x" or a plain path, as a folder path.
export const pathOf = (v: unknown): string | null => { if (typeof v !== 'string' || !v) return null; if (v.startsWith('file:')) { try { return decodeURIComponent(new URL(v).pathname).replace(/^\/([A-Za-z]:)/, '$1'); } catch { return null; } } return v; };

export { canon };

// What changes when a file does. A database an agent has open takes its writes in <file>-wal first, sometimes for days: the
// file itself, and often the -wal's size and time too, stay as they were. The -shm beside it counts what is in there
// (sqlite.org/walformat.html: frames, pages, checksum, salts), so its header is part of the mark.
export function markOf(file: string): string | null {
  let mark: string; try { const s = statSync(file); mark = `${s.size}:${Math.floor(s.mtimeMs)}`; } catch { return null; }
  let wal = 0; try { wal = statSync(file + '-wal').size; } catch { return mark; }
  if (!wal) return mark;
  const b = Buffer.alloc(24); let got = 0;
  try { const h = openSync(file + '-shm', 'r'); try { got = readSync(h, b, 0, 24, 16); } finally { closeSync(h); } } catch { /* none, or held: the -wal's own size and time then */ }
  if (got === 24) return `${mark}:${b.toString('hex')}`;
  try { return `${mark}:${wal}:${Math.floor(statSync(file + '-wal').mtimeMs)}`; } catch { return mark; }
}

// --- the writer ----------------------------------------------------------------------------------------------------
const took = new Map<string, { at: number; ms: number }>(); // how long an open database took to read, and when
const BASE = /\.(db|sqlite3?|vscdb)$/i;
class Generic extends Writer {
  apply(agent: string, name: string, p: Parsed) {
    if (!p.recs.some(r => r.k === 'prompt' || r.k === 'usage' || r.k === 'reply')) return 0; // opened, never used
    const sid = p.sid, folder = p.cwd ? normPath(p.cwd) : `(${p.group || name})`;
    this.start(sid, agent, folder);
    for (const t of [p.started, p.ended, ...p.recs.map(r => r.ts)]) if (t) this.s.times.run(t, sid);
    if (p.title) this.s.title.run(redactCut(p.title.replace(/\s+/g, ' '), 300), sid);
    if (p.model) this.s.model.run(p.model, sid);
    if (p.parent) this.s.parent.run(p.parent, sid);
    for (const id of p.drop ?? []) for (const [t, k] of [['events', 'uuid'], ['messages', 'id'], ['estimated', 'id'], ['file_changes', 'uuid'], ['shell_facts', 'uuid'], ['check_results', 'uuid'], ['findings', 'ref']]) this.db.prepare(`DELETE FROM ${t} WHERE ${k}=?`).run(id);
    let lastModel = p.model ?? null;
    for (const r of p.recs) {
      if (r.k === 'prompt') this.ask(r.id, sid, r.ts, r.text);
      else if (r.k === 'reply') { if (r.text.trim()) this.s.event.run(r.id, sid, r.ts, 'reply', null, null, redactCut(r.text, 8000)); this.scan(sid, r.id, 'reply', r.text); }
      else if (r.k === 'usage') {
        const m = r.model || lastModel; if (r.model) { lastModel = r.model; this.s.model.run(r.model, sid); }
        this.s.msg.run(r.id, sid, r.ts, m, Math.max(0, Math.round(r.input)), Math.max(0, Math.round(r.output)), Math.max(0, Math.round(r.cacheWrite ?? 0)), Math.max(0, Math.round(r.cacheRead ?? 0)));
        if (r.estimated) this.db.prepare('INSERT OR IGNORE INTO estimated VALUES (?)').run(r.id);
      } else this.tool(sid, r);
    }
    return p.recs.length;
  }

  private tool(sid: string, r: Extract<Rec, { k: 'tool' }>) {
    const a = parseMaybe(r.args) ?? {}, args = a && typeof a === 'object' ? a : { input: a }, tool = canon(connectorTool(String(r.name ?? 'tool'), args));
    const cmd = Array.isArray(args.commands) ? args.commands.join(' && ') : args.command ?? args.cmd ?? args.CommandLine;
    const target = cmd ?? args.file_path ?? args.filePath ?? args.path ?? args.TargetFile ?? args.AbsolutePath ?? args.url ?? args.query ?? args.pattern ?? args.globPattern ?? args.glob_pattern ?? args.description ?? args.name;
    this.s.event.run(r.id, sid, r.ts, 'tool', tool, typeof target === 'string' ? redactCut(target, 2000) : null, JSON.stringify(maskAll(args)).slice(0, 4000), 0);
    if (r.end !== undefined || r.failed !== undefined) this.s.ended.run(r.end ?? r.ts, r.failed ? 1 : 0, r.id);
    this.ran(r.id, sid, r.ts, cmd, args.cwd ?? args.Cwd ?? args.workdir ?? args.working_directory ?? args.workingDirectory);
    this.proved(r.id, cmd, r.output, r.failed ? false : null);
    this.scan(sid, r.id, 'tool_input', args);
    if (r.output != null) this.heard(sid, r.id, r.output);
    if (r.failed) return;
    // the files it wrote, when the call says what they hold
    const path = args.file_path ?? args.filePath ?? args.path ?? args.TargetFile, content = args.content ?? args.file_text ?? args.CodeContent ?? args.text;
    const from = args.old_string ?? args.old_str ?? args.oldString ?? args.TargetContent, to = args.new_string ?? args.new_str ?? args.newString ?? args.ReplacementContent;
    if (typeof path !== 'string') return;
    if (tool === 'Write' && typeof content === 'string') this.edit({ id: r.id, sid, ts: r.ts, path: normPath(path), op: 'add', text: content, created: true });
    else if (tool === 'Edit' && typeof from === 'string' && typeof to === 'string') this.edit({ id: r.id, sid, ts: r.ts, path: normPath(path), op: 'update', swaps: [[from, to]] });
  }

  // Read a file's sessions again only when the file changed (its size or time).
  file(p: Provider, file: string, c: Ctx): number {
    const sig = markOf(file); if (!sig || (this.s.getOff.get(file) as any)?.offset === sig && listed(this.db, file)) { read(file); return 0; }
    const slow = took.get(file), from = Date.now(); if (slow && from - slow.at < slow.ms * 20) return 0; // a big database written to all the time: a twentieth of the time at most
    const st = statOf(file); if (st && !due(file, Math.max(st.mtimeMs, statOf(file + '-wal')?.mtimeMs ?? 0))) return 0;
    if ((st?.size ?? 0) > room()) { later(file); return 0; }
    let parsed: Parsed[]; const bad = failed;
    try { parsed = p.parse(file, c); if (sig.split(':').length > 2) took.set(file, { at: Date.now(), ms: Date.now() - from }); } catch (e: any) { this.gap(p.id, `unreadable: ${e?.message ?? e}`, Date.now()); read(file); return 0; }
    let lines = 0;
    try { turn(this.db, () => {
      for (const s of parsed) { lines += this.apply(p.id, p.name, s); if (lines) this.size(s.sid, [file]); }
      // nothing in a database that opened: emptied. Nothing in any other file: perhaps only not readable now
      holds(this.db, file, parsed.map(s => s.sid), failed === bad && (parsed.length > 0 || BASE.test(file)));
      this.s.setOff.run(file, sig);
    }); } catch (e: any) { if (fromDatabase(e)) throw e; this.gap(p.id, `unreadable: ${e?.message ?? e}`, Date.now()); read(file); return 0; }
    read(file);
    return lines;
  }
}

// Read every provider's logs. Returns the sessions touched, like the other readers.
export function scanGeneric(db: Db, providers: Provider[], c: Ctx = ctxOf()): { files: number; lines: number; touched: Set<string> } {
  const g = new Generic(db); let files = 0, lines = 0;
  for (const p of providers) {
    let own: string[] = []; try { own = p.files(c); } catch (e) { console.error(`Looking for the logs of ${p.name} failed:`, e); } // the other agents' are still read
    for (const f of own) { files++; lines += g.file(p, f, c); }
  }
  registerProjects(db);
  // sessions with no folder: their group's name, shown instead of "(Amp)"
  const name = db.prepare("INSERT OR REPLACE INTO project_names VALUES (?, ?, 'agent-group')");
  for (const r of db.prepare("SELECT DISTINCT project_path p FROM sessions WHERE project_path LIKE '(%)' AND project_path NOT IN ('(no folder)')").all() as any[]) name.run(r.p, r.p.slice(1, -1));
  return { files, lines, touched: g.touched };
}

export const sidOf = (agent: string, id: unknown) => `${agent}:${String(id)}`;
export { redact, resolve, normPath };
