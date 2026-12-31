// Codex source: turns ~/.codex/sessions/**/rollout-*.jsonl into audit rows. Read-only on ~/.codex, and
// auth.json, the SQLite files and shell snapshots are never opened.
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Db } from '../db.ts';
import { redact, redactCut, isEnvFile } from '../detect.ts';
import { filesUnder, sizeOf } from '../disk.ts';
import { DEVICE } from '../paths.ts';
import { Writer, MAX_DIFF, MAX_FILE, maskAll, toMs, isContextPath, prefixed, registerProjects } from './writer.ts';
import { own } from '../gone.ts';
import { together } from '../rounds.ts';

// Records that repeat what we read elsewhere, or only hold settings. Anything in neither list is reported as a gap.
const SKIP = new Set(['world_state', 'turn_context', 'event_msg/task_started', 'event_msg/token_count', 'event_msg/thread_settings_applied',
  'event_msg/context_compacted', 'compacted', 'response_item/message', 'response_item/reasoning', 'response_item/additional_tools',
  'response_item/custom_tool_call', 'response_item/custom_tool_call_output', 'response_item/function_call', 'response_item/function_call_output',
  'item/Reasoning', 'item/ContextCompaction']);

const ASKS: Record<string, string> = { untrusted: 'Asks before anything not known to be safe', 'on-failure': 'Asks when a command fails',
  'on-request': 'Asks when it needs to', never: 'Never asks', granular: 'Asks for some kinds of step' };
const SANDBOX: Record<string, string> = { 'read-only': 'can only read files', 'workspace-write': 'can write in the project', 'danger-full-access': `can change anything on your ${DEVICE}` };

type Who = { id: string; sid: string; sub: boolean; fork?: boolean }; // id: the log's own thread; sid: the session it counts under

// Codex adds editor context above the request when it is used from an IDE.
// session_meta's originator ("codex_cli_rs", "codex_vscode", …) and source ("cli", "vscode", "exec"): which tool started it
export const codexVia = (originator: unknown, source: unknown): string | null => {
  const t = [originator, source].filter(x => typeof x === 'string').join(' ');
  return /vscode/i.test(t) ? 'VS Code' : /desktop|chatgpt|\bapp\b/i.test(t) ? 'Codex app' : /cli|tui|exec/i.test(t) ? 'CLI' : null;
};
const request = (t: string) => t.split(/^## My request for Codex:\s*$/m).at(-1)!.trim();
const textOf = (content: any) => (Array.isArray(content) ? content : []).map((c: any) => c?.text ?? '').filter(Boolean).join('\n');

// Apply a unified diff by line number. Null when the text is not what the diff was made from.
export function patch(text: string, diff: string): string | null {
  const old = text.split('\n'), out: string[] = [];
  let at = 0, inHunk = false;
  for (const l of diff.replace(/\n$/, '').split('\n')) {
    const h = l.match(/^@@ -(\d+)(?:,(\d+))? \+/);
    if (h) {
      const start = h[2] === '0' ? +h[1] : +h[1] - 1; // "-5,0" means after line 5
      if (start < at || start > old.length) return null;
      out.push(...old.slice(at, start)); at = start; inHunk = true;
    } else if (!inHunk || l[0] === '\\') continue;
    else if (l[0] === '+') out.push(l.slice(1));
    else {
      if (old[at] !== l.slice(1)) return null;
      if (l[0] !== '-') out.push(old[at]);
      at++;
    }
  }
  return inHunk ? out.concat(old.slice(at)).join('\n') : null;
}

export class CodexIngest extends Writer {
  protected agent = 'codex';
  spoke = new Set<string>(); // sessions whose log holds replies in any format

  line(o: any, { id, sid, sub }: Who): void {
    const p = o.payload ?? {}, ts = toMs(o.timestamp);
    if (p.thread_id && p.thread_id !== id) return; // copied in from the session this one was forked from
    const kind = p.item ? `item/${p.item.type}` : ['event_msg', 'response_item'].includes(o.type) ? `${o.type}/${p.type}` : o.type;
    this.start(sid, 'codex');
    if (kind === 'response_item/message' && p.role === 'assistant') this.spoke.add(sid);
    switch (kind) {
      case 'session_meta':
        if (sub) return;
        // a fork's log starts with its own meta line and then copies its parent's
        if (p.id !== sid) return;
        this.s.setCwd.run(p.cwd, sid);
        this.via(sid, codexVia(p.originator, p.source));
        if (p.forked_from_id) this.s.parent.run(p.forked_from_id, sid);
        if (ts) this.s.times.run(ts, sid);
        return;
      case 'token_usage_record': {
        const u = p.usage ?? {}, read = u.cached_input_tokens ?? 0, wrote = u.cache_write_input_tokens ?? 0;
        if (!p.response_id) return;
        // input_tokens includes what was re-read from cache; output_tokens includes reasoning
        this.s.msg.run(p.response_id, sid, ts, p.model, Math.max(0, (u.input_tokens ?? 0) - read - wrote), u.output_tokens ?? 0, wrote, read);
        if (p.model && !sub) this.s.model.run(p.model, sid);
        if (ts) this.s.times.run(ts, sid);
        return;
      }
      case 'turn_context': if (!sub) this.setting(p, ts, sid); return;
      case 'event_msg/task_complete': if (ts) this.s.times.run(ts, sid); return;
      case 'event_msg/turn_aborted': if (!sub) this.s.event.run(`${p.turn_id ?? o.timestamp}:stop`, sid, ts, 'decision', 'stopped'); return;
    }
    if (kind.startsWith('item/') && p.item.id) this.item(p.item, p, ts, sid, sub);
    if (!SKIP.has(kind) && !KNOWN.has(kind)) this.gap('codex', kind, ts);
  }

  // How much Codex may do without asking, for this turn.
  private setting(p: any, ts: number | null, sid: string) {
    const a = p.approval_policy, sb = p.sandbox_policy ?? {}, ask = typeof a === 'string' ? a : a ? 'granular' : 'unknown';
    const extra = (sb.writable_roots ?? []).filter((r: string) => r !== p.cwd).length;
    const label = [ASKS[ask] ?? `Approval: ${ask}`, SANDBOX[sb.type] ?? `Sandbox: ${sb.type ?? 'not recorded'}`,
      sb.type === 'danger-full-access' ? '' : sb.network_access ? 'network on' : 'no network', extra ? `plus ${extra} other folder${extra > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ');
    this.mode(sid, `${p.turn_id ?? ts}:mode`, ts, `${ask}|${sb.type}|${!!sb.network_access}|${extra}`, label);
  }

  private item(it: any, p: any, logged: number | null, sid: string, sub: boolean) {
    // a background command is logged when it ends, which can be hours after the turn it belongs to
    const ts: number | null = toMs(p.started_at_ms) ?? logged, end = toMs(p.completed_at_ms) ?? logged;
    if (ts) this.s.times.run(ts, sid);
    const step = (id: string, tool: string, target: unknown, detail: unknown) => {
      this.s.event.run(id, sid, ts, 'tool', tool, typeof target === 'string' ? redactCut(target, 2000) : null, JSON.stringify(maskAll(detail)).slice(0, 4000), sub);
      this.s.ended.run(end, it.status === 'failed' ? 1 : 0, id);
      if (it.status === 'declined') this.s.event.run(id + ':d', sid, ts, 'decision', 'declined');
    };
    switch (it.type) {
      case 'Reasoning': case 'ContextCompaction': return;
      case 'UserMessage': {
        const text = request(textOf(it.content));
        if (sub || !text) return;
        this.s.event.run(it.id, sid, ts, 'prompt', null, null, redactCut(text, 20_000));
        this.s.firstPrompt.run(redactCut(text, 2000), sid);
        return this.scan(sid, it.id, 'prompt', text);
      }
      case 'AgentMessage': {
        const text = textOf(it.content);
        if (!sub && text) this.s.event.run(it.id, sid, end, 'reply', null, null, redactCut(text, 8000));
        return;
      }
      case 'CommandExecution': {
        const c: string[] = Array.isArray(it.command) ? it.command : [String(it.command ?? '')];
        const cmd = c.length === 3 && /^-\w*c$/.test(c[1]) ? c[2] : c.join(' '); // drop the "zsh -lc" wrapper
        const parsed = Array.isArray(it.parsed_cmd) ? it.parsed_cmd : [];
        const looks = parsed.length > 0 && parsed.every((x: any) => ['read', 'search', 'list_files'].includes(x?.type));
        step(it.id, looks ? 'CommandRead' : 'Command', cmd, { command: cmd, cwd: it.cwd, exit_code: it.exit_code });
        this.ran(it.id, sid, ts, cmd, it.cwd);
        this.scan(sid, it.id, 'tool_input', cmd);
        if (it.status !== 'declined') this.proved(it.id, cmd, it.aggregated_output ?? '', Number.isInteger(it.exit_code) ? it.exit_code === 0 : it.status === 'failed' ? false : null);
        return this.heard(sid, it.id, it.aggregated_output ?? '');
      }
      case 'FileChange':
        return Object.entries(it.changes ?? {}).forEach(([path, c]: [string, any], i) => this.file(`${it.id}:${i}`, sid, ts, path, c ?? {}, it.status, sub, step));
      default: { // MCP calls, web searches and whatever Codex adds next
        const tool = it.server ? `mcp__${it.server}__${it.tool}` : it.type; // a connector's tool, named as Claude names them
        step(it.id, tool, it.query ?? it.path ?? it.arguments?.path ?? it.arguments?.url ?? it.arguments?.query,
          { server: it.server, tool: it.tool, arguments: it.arguments, query: it.query }); // never the result, which can be someone's email
        this.scan(sid, it.id, 'tool_input', [it.arguments, it.query]);
        this.heard(sid, it.id, it.result);
      }
    }
  }

  private file(id: string, sid: string, ts: number | null, from: string, c: any, status: string, sub: boolean, step: (id: string, tool: string, target: unknown, detail: unknown) => void) {
    const path = c.move_path ?? from, text = typeof c.content === 'string' ? c.content : '', udiff = typeof c.unified_diff === 'string' ? c.unified_diff : '';
    step(id, 'FileChange', path, { type: c.type, path: from, move_path: c.move_path });
    this.scan(sid, id, 'tool_input', [text, udiff]);
    if (status && status !== 'completed') return; // nothing was written
    if (c.type !== 'add' && c.type !== 'delete' && !udiff) this.gap('codex', `FileChange/${c.type}`, ts);
    const diff = c.type === 'add' ? prefixed(text, '+') : c.type === 'delete' ? prefixed(text, '-') : udiff.replace(/^(---|\+\+\+) .*\n/gm, '').replace(/\n$/, '');
    const bytes = c.type === 'delete' ? 0 : Buffer.byteLength(c.type === 'add' ? text : udiff.split('\n').filter((l: string) => /^\+(?!\+\+ )/.test(l)).map((l: string) => l.slice(1)).join('\n'));
    this.s.change.run(id, sid, ts, path, c.type ?? 'update', redactCut(diff, MAX_DIFF) + (diff.length > MAX_DIFF ? '\n…(truncated)' : ''), bytes);
    if (isEnvFile(path)) this.s.finding.run(sid, id, 'file_path', 'env_file', basename(path), 0, null);
    if (isContextPath(path)) this.s.event.run(id + ':ctx', sid, ts, 'memory_update', 'FileChange', path, null, sub);
    if (!ts) return;
    // Codex logs a full file only when it creates or deletes one. An edit is replayed on what we already have;
    // if that is missing or no longer fits, there is no "after", and the dashboard lists the edits instead.
    const earlier = (this.s.after.get(sid, path, ts) as any)?.after;
    const keep = (t: string) => t.length <= MAX_FILE ? redact(t) : null;
    if (c.type === 'add') this.s.version.run(sid, path, null, keep(text), ts, 1);
    else if (c.type === 'delete') this.s.version.run(sid, path, typeof c.content === 'string' ? keep(text) : null, '', ts, 0);
    else this.s.version.run(sid, path, null, typeof earlier === 'string' && !c.move_path ? patch(earlier, redact(udiff)) : null, ts, 0);
  }

  setSize(n: number, sid: string) { this.s.bytes.run(n, sid); }
  older() { this.gap('codex', 'a session in an older log format', Date.now()); }

  rollout(path: string, at?: number): number {
    let who: Who | null;
    try { who = owner(path); } catch (e) { this.missed(path, e); return 0; }
    return who ? this.readNew(path, o => this.line(o, who), at) : 0;
  }

  // Titles. Small, and may be rewritten in place, so it is read whole each time.
  titles(path: string): void {
    let text: string; try { text = readFileSync(path, 'utf8'); } catch { return; } // none yet, or closed to us
    const set = this.db.prepare('UPDATE sessions SET ai_title=?1 WHERE id=?2 AND ai_title IS NOT ?1');
    for (const l of text.split('\n')) {
      try { const o = JSON.parse(l); if (o.thread_name && set.run(redact(o.thread_name), o.id).changes) this.touched.add(o.id); } catch { /* blank or half-written */ }
    }
  }
}

const KNOWN = new Set(['session_meta', 'token_usage_record', 'event_msg/task_complete', 'event_msg/turn_aborted',
  'item/UserMessage', 'item/AgentMessage', 'item/CommandExecution', 'item/FileChange', 'item/McpToolCall', 'item/WebSearch']);

// Whose session a log belongs to, from its first line. A helper agent's log counts under the session that started it.
const owners = new Map<string, Who>(); // never changes for a path, and every scan asks
function owner(path: string): Who | null {
  const known = owners.get(path) ?? firstLine(path);
  if (known) owners.set(path, known);
  return known;
}
// The same for a log that may be gone or closed to us: then it has no owner
const ownerOf = (path: string): Who | null => { try { return owner(path); } catch { return null; } };
function firstLine(path: string): Who | null {
  const id = path.match(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/)?.[1];
  if (!id) return null;
  let buf = Buffer.alloc(0), end = -1;
  const fd = openSync(path, 'r'), part = Buffer.alloc(64 << 10);
  try {
    for (let n; end < 0 && (n = readSync(fd, part, 0, part.length, buf.length)) > 0;) { buf = Buffer.concat([buf, part.subarray(0, n)]); end = buf.indexOf(0x0a); }
  } finally { closeSync(fd); }
  if (end < 0) return null; // first line still being written
  let p: any;
  try { p = JSON.parse(buf.toString('utf8', 0, end)).payload; } catch { return { id, sid: id, sub: false }; }
  const spawned = p?.source?.subagent;
  const parent = spawned || p?.thread_source === 'subagent' ? spawned?.thread_spawn?.parent_thread_id ?? p.session_id : null;
  return parent && parent !== id ? { id, sid: parent, sub: true } : { id, sid: id, sub: false, fork: !!p?.forked_from_id };
}

export function rolloutFiles(codexDir: string): string[] {
  return ['sessions', 'archived_sessions'].flatMap(d => filesUnder(join(codexDir, d))).filter(f => /^rollout-.*\.jsonl$/.test(basename(f)))
    .sort((a, b) => basename(a) < basename(b) ? -1 : 1); // by start time: a fork's copied records stay with the original
}

export function scanCodex(db: Db, codexDir: string): { files: number; lines: number; touched: Set<string> } {
  const ing = new CodexIngest(db), files = rolloutFiles(codexDir), grown = new Map<string, number>();
  let lines = 0; const at = together(files.map(f => ({ path: f, key: ownerOf(f)?.sid ?? f })));
  for (const f of files) {
    const who = ownerOf(f), n = ing.rollout(f, who?.fork ? 0 : at.get(who?.sid ?? f)); // a fork after what it copied: in the last round
    lines += n;
    if (who && n) grown.set(who.sid, 0);
    if (who && !who.sub) own(db, who.sid, f);
  }
  if (grown.size) for (const f of files) { const sid = ownerOf(f)?.sid; if (sid && grown.has(sid)) grown.set(sid, grown.get(sid)! + sizeOf(f)); }
  for (const [sid, n] of grown) ing.setSize(n, sid);
  const steps = db.prepare('SELECT 1 FROM events WHERE session_id=? LIMIT 1');
  for (const sid of ing.spoke) if (!steps.get(sid)) ing.older();
  ing.titles(join(codexDir, 'session_index.jsonl'));
  registerProjects(db);
  return { files: files.length, lines, touched: ing.touched };
}

// The last 256 KB of a log written to within the hour. Null when it is older, gone or closed to us
function ending(path: string, now: number): string | null {
  try {
    const st = statSync(path); if (now - st.mtimeMs > 3_600_000) return null;
    const len = Math.min(st.size, 256 << 10), buf = Buffer.alloc(len), fd = openSync(path, 'r');
    try { readSync(fd, buf, 0, len, st.size - len); } finally { closeSync(fd); }
    return buf.toString('utf8');
  } catch { return null; }
}
// Logs of sessions that are in the middle of a turn right now.
// shortcut: reads the last 256 KB of each recent log; a turn that wrote more than that since it began still counts as running
export function runningRollouts(codexDir: string, now = Date.now()): { path: string; sessionId: string }[] {
  const out: { path: string; sessionId: string }[] = [];
  for (const path of rolloutFiles(codexDir)) {
    const t = ending(path, now); if (t === null) continue;
    const began = t.lastIndexOf('"type":"task_started"');
    const ended = Math.max(t.lastIndexOf('"type":"task_complete"'), t.lastIndexOf('"type":"turn_aborted"'));
    const who = (began > ended || (began < 0 && ended < 0)) && ownerOf(path);
    if (who) out.push({ path, sessionId: who.sid });
  }
  return out;
}
