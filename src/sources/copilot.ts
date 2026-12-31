// GitHub Copilot, wherever it runs on this computer:
// 1. VS Code chat (Code, Code - Insiders, VSCodium). Two logs per chat, both under workspaceStorage/<workspace>:
//      chatSessions/<id>.jsonl: a list of changes to one big object. Gives what you asked, the model and tokens.
//      chatSessions/<id>.json: the same object written whole, by VS Code before the .jsonl log (still on disk).
//      GitHub.copilot-chat/transcripts/<id>.jsonl: one line per reply and tool call. Gives the steps.
// 2. Copilot CLI and the GitHub Copilot app, which share ~/.copilot/session-state/<id>/:
//      workspace.yaml: the folder it ran in and its name. events.jsonl: everything, in the transcript format above.
import { isCallTo, squash } from '../names.ts';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Db } from '../db.ts';
import { redact, redactCut } from '../detect.ts';
import { namesIn } from '../disk.ts';
import { under, normPath, samePath } from '../paths.ts';
import { DatabaseSync } from 'node:sqlite';
import { who } from '../../web/ui.js';
import { Writer, maskAll, toMs, folderOf, registerProjects } from './writer.ts';
import { own } from '../gone.ts';

const TOOLS: Record<string, string> = { run_in_terminal: 'Command', get_terminal_output: 'Command', read_file: 'Read', fetch_webpage: 'WebFetch', runSubagent: 'Agent',
  create_file: 'FileChange', replace_string_in_file: 'FileChange', multi_replace_string_in_file: 'FileChange', insert_edit_into_file: 'FileChange', apply_patch: 'FileChange', edit_notebook_file: 'FileChange',
  list_dir: 'Grep', grep_search: 'Grep', file_search: 'Grep', semantic_search: 'Grep',
  // Copilot CLI and app
  powershell: 'Command', bash: 'Command', shell: 'Command', read_powershell: 'Command', write_powershell: 'Command', read_bash: 'Command', write_bash: 'Command',
  view: 'Read', edit: 'FileChange', create: 'FileChange', str_replace_editor: 'FileChange', grep: 'Grep', rg: 'Grep', glob: 'Grep',
  web_fetch: 'WebFetch', web_search: 'WebSearch', task: 'Agent' };
const QUIET = new Set(['session.start', 'assistant.turn_start', 'assistant.turn_end', 'user.message']);
// lines that say nothing about the work: the app's own bookkeeping, hooks, system prompts and pictures
const IGNORED = /^(hook\.|system\.|instruction\.|skill\.|mcp\.|session\.(info|warning|error|resume|usage_checkpoint|tool_baseline|binary_asset|canvas|compaction|context_changed|shutdown)|external_tool\.|program\.|permission\.requested|human_response\.)/;
const STOPPED = 2, DENIED = 0; // VS Code's ResponseModelState.Cancelled and ToolConfirmKind.Denied

// Every request the chat ever held. Retrying or undoing one drops it from the final object, but its work was still done.
export function requests(ops: any[]): { all: any[]; title?: string; state: any } {
  const seen = new Map<string, any>(); let state: any = {};
  const keep = () => { for (const r of state.requests ?? []) if (r?.requestId) seen.set(r.requestId, r); };
  for (const o of ops) {
    if (o.kind === 0) { state = o.v ?? {}; keep(); continue; }
    const k: any[] = o.k ?? []; let at = state;
    for (const p of k.slice(0, -1)) at = at?.[p];
    if (at == null || typeof at !== 'object' || !k.length) continue;
    const last = k.at(-1);
    if (o.kind === 1) at[last] = o.v;
    else if (o.kind === 3) delete at[last];
    else if (o.kind === 2) { const list = Array.isArray(at[last]) ? at[last] : (at[last] = []); if (o.i !== undefined) list.length = Math.min(list.length, o.i); list.push(...(o.v ?? [])); }
    keep();
  }
  return { all: [...seen.values()], title: state.customTitle, state };
}

// workspace.yaml is flat "key: value" lines; values may be quoted, or a block ("|-" then indented lines).
export function yamlFlat(text: string): Record<string, string> {
  const out: Record<string, string> = {}, rows = text.split(/\r?\n/);
  for (let i = 0; i < rows.length; i++) {
    const m = /^([A-Za-z_]+):\s*(.*)$/.exec(rows[i]);
    if (!m) continue;
    let v = m[2].trim();
    if (/^[|>][-+]?$/.test(v)) {
      const block: string[] = [];
      while (i + 1 < rows.length && (/^\s/.test(rows[i + 1]) || rows[i + 1] === '')) block.push(rows[++i].replace(/^ {2}/, ''));
      out[m[1]] = block.join(v[0] === '>' ? ' ' : '\n').trim();
      continue;
    }
    if (v.startsWith('"')) try { v = JSON.parse(v); } catch { /* keep as written */ }
    else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/''/g, "'");
    out[m[1]] = v;
  }
  return out;
}

// The app writes a mention ("/docs", a file, an agent) as <copilot-ref kind=… label="/docs" />: shown as its label.
export const mentions = (t: string) => t.replace(/<copilot-ref\b[^>]*?\blabel="([^"]*)"[^>]*?\/>/g, '$1').replace(/<copilot-ref\b[^>]*?\/>/g, '');

// "\\?\C:\x" is Windows' long-path spelling of "C:\x".
const plain = (p: unknown) => typeof p === 'string' && p ? normPath(p.replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => unc ? '\\\\' : '')) : null;

class Copilot extends Writer {
  protected agent = 'copilot';
  chat(path: string, sid: string, folder: string, steps: boolean): number {
    const whole = path.endsWith('.json');
    return this.readAll(path, read => {
      const { all, title } = requests(whole ? [{ kind: 0, v: read[0] }] : read);
      if (!all.length) return; // a chat window that was opened and never used
      this.start(sid, 'copilot', folder);
      if (title) this.s.aiTitle.run(redact(title), sid);
      for (const r of all) this.record(() => {
        const id = `${sid}:${r.requestId}`, ts = toMs(r.timestamp), end = toMs(r.modelState?.completedAt) ?? ts, list = Array.isArray(r.response) ? r.response : [];
        if (ts) this.s.times.run(ts, sid);
        if (end) this.s.times.run(end, sid);
        this.ask(id, sid, ts, String(r.message?.text ?? ''));
        const model = list.findLast((x: any) => x?.kind === 'autoModeResolution')?.resolved?.id ?? String(r.modelId ?? '').replace(/^copilot\//, '');
        if (model && model !== 'auto') this.s.model.run(model, sid);
        // Copilot counts a whole request at once and doesn't say how much of it was re-read
        if (r.completionTokens != null) this.s.msg.run(id, sid, ts, model, r.promptTokens ?? 0, r.completionTokens, 0, 0);
        if (r.modelState?.value === STOPPED || r.isCanceled === true) this.s.event.run(id + ':stop', sid, end, 'decision', 'stopped');
        for (const [call, out] of Object.entries(r.result?.metadata?.toolCallResults ?? {})) this.scan(sid, `${sid}:${call}`, 'tool_result', out);
        // older chats keep what a command printed with the model's own call, under another id: found by the command itself, in order
        const calls = (r.result?.metadata?.toolCallRounds ?? []).flatMap((t: any) => t?.toolCalls ?? []).map((t: any) => { let cmd: unknown; try { cmd = JSON.parse(t.arguments)?.command; } catch { /* not JSON */ } return { cmd, out: r.result.metadata.toolCallResults?.[t.id] }; });
        const output = (cmd: unknown) => { const at = calls.findIndex((c: any) => c.cmd && c.cmd === cmd); return at < 0 ? null : calls.splice(at, 1)[0].out; };
        list.forEach((x: any, i: number) => {
          if (x?.kind !== 'toolInvocationSerialized') return;
          const call = `${sid}:${x.toolCallId ?? `${r.requestId}:${i}`}`, data = x.toolSpecificData, cmd = data?.commandLine?.original ?? data?.commandLine;
          if (!steps) this.s.event.run(call, sid, ts! + i, 'tool', data?.kind === 'terminal' ? 'Command' : chatTool(x), redactCut(typeof cmd === 'string' ? cmd : x.pastTenseMessage?.value ?? x.pastTenseMessage ?? '', 2000), null, 0);
          if (!steps) this.ran(call, sid, ts, cmd, data?.cwd);
          this.scan(sid, call, 'tool_result', [data, x.resultDetails]);
          const back = [r.result?.metadata?.toolCallResults?.[x.toolCallId] ?? output(cmd), { ...data, commandLine: null }, x.resultDetails]; if (!steps) this.listen(sid, call, back);
          if (x.isConfirmed?.type !== DENIED) this.proved(call, cmd, back);
          if (x.isConfirmed?.type === DENIED) this.s.event.run(call + ':d', sid, ts! + i, 'decision', 'declined');
        });
        const said = steps ? '' : list.filter((x: any) => x && !x.kind && typeof x.value === 'string').map((x: any) => x.value).join('');
        if (said) this.s.event.run(id + ':r', sid, end, 'reply', null, null, redactCut(said, 8000));
      });
    }, whole);
  }

  // A transcript. full: it is the session's only log (Copilot CLI and app), so prompts, models, tokens and permissions
  // come from it too; in VS Code those come from the chat log instead. cwd: where relative paths in patches start.
  steps(path: string, sid: string, folder: string, full = false, cwd = folder): number {
    return this.readAll(path, lines => {
      if (full && !lines.some(o => o.type === 'user.message')) return; // started and never asked anything
      // the whole log is read again each time it changes: its prompts are rewritten, so ones no longer counted as asked go
      if (full) { this.db.prepare("DELETE FROM events WHERE session_id=? AND kind='prompt'").run(sid); this.db.prepare('UPDATE sessions SET first_prompt=NULL WHERE id=?').run(sid); }
      const open = new Map<string, any>(), usage = lines.some(o => o.type === 'session.usage_record');
      for (const o of lines) this.record(() => {
        const d = o.data ?? {}, ts = toMs(o.timestamp), id = `${sid}:${d.toolCallId}`;
        if (full) {
          if (o.type === 'session.start') { this.start(sid, 'copilot', folder); if (ts) this.s.times.run(ts, sid); if (d.selectedModel) this.s.model.run(d.selectedModel, sid); return; }
          if (o.type === 'user.message') { this.start(sid, 'copilot', folder); if (ts) this.s.times.run(ts, sid); if (!/^\s*<system_notification>/.test(d.content ?? '')) this.ask(`${sid}:${o.id}`, sid, ts, mentions(String(d.content ?? ''))); return; } // the app's own notices arrive as messages: not something you asked
          if (o.type === 'session.model_change') { if (d.newModel) this.s.model.run(d.newModel, sid); return; }
          if (o.type === 'session.usage_record') { this.usage(`${sid}:${o.id}`, sid, ts, d.usage ?? {}); return; }
          // older logs have no usage records: the totals Copilot writes when the session closes, once per model
          if (o.type === 'session.shutdown' && !usage) { for (const [m, x] of Object.entries<any>(d.modelMetrics ?? {})) this.usage(`${sid}:${o.id}:${m}`, sid, ts, { model: m, ...x.usage }); if (ts) this.s.times.run(ts, sid); return; }
          if (o.type === 'permission.completed') { if (/^denied/.test(d.result?.kind ?? '')) this.s.event.run(`${sid}:${d.requestId}:d`, sid, ts, 'decision', 'declined'); return; }
          if (o.type === 'session.permissions_changed') {
            const all = !!d.allowAllPermissions;
            this.mode(sid, `${sid}:${o.id}:mode`, ts, all ? 'bypassPermissions' : 'default', all ? 'Allow all tools without asking' : 'Ask before tools run');
            return;
          }
          if (o.type === 'abort') { this.s.event.run(`${sid}:${o.id}`, sid, ts, 'decision', 'stopped'); return; }
          if (IGNORED.test(o.type)) return;
        }
        if (QUIET.has(o.type)) return;
        this.start(sid, 'copilot', folder);
        if (ts) this.s.times.run(ts, sid);
        if (o.type === 'assistant.message') {
          if (full && d.model) this.s.model.run(d.model, sid);
          if (d.content) this.s.event.run(`${sid}:${d.messageId}`, sid, ts, 'reply', null, null, redactCut(d.content, 8000));
        } else if (o.type === 'tool.execution_start') {
          let a = d.arguments ?? {};
          if (typeof a === 'string') try { a = JSON.parse(a); } catch { a = { input: a }; }
          // a connector's tool: named the way Claude names them, mcp__<server>__<tool>, so every agent's calls count alike
          const tool = d.mcpServerName && d.mcpToolName ? `mcp__${d.mcpServerName}__${d.mcpToolName}` : TOOLS[d.toolName] ?? String(d.toolName);
          const target = a.command ?? a.filePath ?? a.path ?? a.replacements?.[0]?.filePath ?? a.query ?? a.pattern ?? a.url ?? a.urls?.[0] ?? a.description;
          this.s.event.run(id, sid, ts, 'tool', tool, typeof target === 'string' ? redactCut(target, 2000) : null, JSON.stringify(maskAll(a)).slice(0, 4000), 0);
          this.ran(id, sid, ts, a.command, a.cwd ?? cwd);
          this.scan(sid, id, 'tool_input', a);
          open.set(d.toolCallId, { name: d.toolName, tool, a, ts });
        } else if (o.type === 'tool.execution_complete') {
          this.s.ended.run(ts, d.success === false ? 1 : 0, id);
          this.heard(sid, id, d.result);
          const c = open.get(d.toolCallId);
          this.proved(id, c?.a?.command, d.result, d.success === false ? false : null);
          if (c?.tool === 'FileChange' && d.success !== false) this.files(id, sid, c, cwd);
        } else this.gap('copilot', String(o.type), ts);
      });
    });
  }

  // inputTokens counts what was re-read from cache and what was written to it; outputTokens includes reasoning
  private usage(id: string, sid: string, ts: number | null, u: any) {
    const read = u.cacheReadTokens ?? 0, wrote = u.cacheWriteTokens ?? 0;
    this.s.msg.run(id, sid, ts, u.model ?? null, Math.max(0, (u.inputTokens ?? 0) - read - wrote), u.outputTokens ?? 0, wrote, read);
  }

  private files(id: string, sid: string, { name, a, ts }: any, cwd: string) {
    // Copilot CLI's patches name files from where it runs ("azure.yaml"); VS Code's are absolute
    const full = (p: string) => isAbsolute(p) || /^([A-Za-z]:)?[\\/]/.test(p) || cwd.startsWith('(') ? normPath(p) : normPath(join(cwd, p));
    const at = (path: string, i = 0) => ({ id: i ? `${id}:${i}` : id, sid, ts, path: full(path) });
    const swap = (r: any) => typeof r?.filePath === 'string' && typeof r.oldString === 'string' && typeof r.newString === 'string';
    const several = name === 'multi_replace_string_in_file' ? a.replacements : [a];
    if (name === 'create_file' && typeof a.filePath === 'string') this.edit({ ...at(a.filePath), op: 'add', text: String(a.content ?? ''), created: true });
    else if (name === 'create' && typeof a.path === 'string') this.edit({ ...at(a.path), op: 'add', text: String(a.file_text ?? a.content ?? ''), created: true });
    else if ((name === 'edit' || name === 'str_replace_editor') && typeof a.path === 'string' && typeof a.old_str === 'string') this.edit({ ...at(a.path), op: 'update', swaps: [[a.old_str, String(a.new_str ?? '')]] });
    else if (name === 'apply_patch' && typeof a.input === 'string') {
      const parts = a.input.split(/^\*\*\* (Add|Update|Delete) File: (.+)$/m).slice(1);
      for (let i = 0; i < parts.length; i += 3) {
        const body = parts[i + 2].split('\n').filter((l: string) => /^[-+ @]/.test(l)), add = parts[i] === 'Add';
        this.edit({ ...at(parts[i + 1].trim(), i / 3), op: add ? 'add' : parts[i] === 'Delete' ? 'delete' : 'update', created: add,
          ...(add ? { text: body.map((l: string) => l.slice(1)).join('\n') } : { diff: body.join('\n') }) });
      }
    } else if (Array.isArray(several) && several.length && several.every(swap)) several.forEach((r: any, i: number) => this.edit({ ...at(r.filePath, i), op: 'update', swaps: [[r.oldString, r.newString]] }));
    else if (typeof a.filePath === 'string') this.edit({ ...at(a.filePath), op: 'update', diff: String(a.code ?? a.newCode ?? '').split('\n').map(l => '+' + l).join('\n') });
    else this.gap('copilot', `${name} in a new shape`, ts);
  }
}

// Which tool a ~/.copilot/session-state session ran in. The Copilot CLI and the GitHub Copilot app share that folder;
// A tool in a VS Code chat. For a connector's, the chat says which one it is from; the tool's own name follows a prefix of up to 18 characters.
export const chatTool = (x: any): string => { const id = String(x.toolId ?? 'tool'), from = x.source?.type === 'mcp' ? x.source.label ?? x.source.serverLabel : null;
  return from ? `mcp__${from}__${id.replace(/^mcp_/, '').slice(isCallTo(id, from) && squash(id).startsWith('mcp_' + squash(from) + '_') ? squash(from).length + 1 : 0)}`.slice(0, 200) : id.replace(/^copilot_/, ''); };
// workspace.yaml's client_name tells them apart ("github/cli", "github/autopilot" for the app, "sdk"), and the log's
// first line names its producer ("copilot-agent", or the tool that drove Copilot, such as "agency"). Older CLI sessions have no client_name.
export function copilotVia(y: Record<string, string>, first: any, inApp: boolean): string {
  const client = String(y.client_name ?? '').replace(/^["']|["']$/g, '');
  const by = String(first?.data?.producer ?? '').toLowerCase().replace(/[^a-z\d]+/g, '-').replace(/^-+|-+$|-cli$/g, ''); // another tool that drove Copilot, whichever it is
  if (by && !/copilot/.test(by)) return `${who(by)} CLI`.slice(0, 60);
  if (inApp || /autopilot|copilot-app/i.test(client)) return 'Copilot app';
  if (client === 'sdk') return 'Copilot SDK';
  return 'Copilot CLI';
}
const firstLine = (f: string) => {
  let fd: number | null = null;
  try { fd = openSync(f, 'r'); const b = Buffer.alloc(65536), n = readSync(fd, b, 0, b.length, 0); return JSON.parse(b.toString('utf8', 0, n).split('\n', 1)[0]); }
  catch { return null; } finally { if (fd != null) closeSync(fd); }
};

// VS Code chats in every VS Code build's user folder, and Copilot CLI and app sessions in copilotDir.
export function scanCopilot(db: Db, vscodeDirs: string | string[], copilotDir?: string): { files: number; lines: number; touched: Set<string> } {
  const c = new Copilot(db); let files = 0, lines = 0;
  const logs = (d: string, json = false) => namesIn(d).filter(f => f.endsWith('.jsonl') || json && f.endsWith('.json'));
  for (const vscodeDir of typeof vscodeDirs === 'string' ? [vscodeDirs] : vscodeDirs) {
    const spaces = join(vscodeDir, 'workspaceStorage');
    const places = namesIn(spaces).map(w => ({ dir: join(spaces, w), chats: join(spaces, w, 'chatSessions') }));
    for (const { dir, chats } of [...places, { dir: '', chats: join(vscodeDir, 'globalStorage', 'emptyWindowChatSessions') }]) {
      let folder: string | null = null;
      const scripts = dir && join(dir, 'GitHub.copilot-chat', 'transcripts');
      // one id per chat: the .jsonl log if VS Code has moved it over, else the older .json
      const ids = new Set([...logs(chats, true), ...(scripts ? logs(scripts) : [])].map(f => f.replace(/\.jsonl?$/, '')));
      if (!ids.size) continue;
      if (dir) try { const w = JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8')); folder = folderOf(w.folder ?? w.workspace); } catch { /* no folder */ }
      for (const sid of ids) {
        const chat = [join(chats, sid + '.jsonl'), join(chats, sid + '.json')].find(f => existsSync(f)), log = scripts && join(scripts, sid + '.jsonl'), has = !!log && existsSync(log);
        files++;
        // the chat is the session, and its transcript may stay behind: that counts only for one never seen with a chat
        if (chat) { own(db, sid, chat); if (has) db.prepare('DELETE FROM session_logs WHERE session_id=? AND file=?').run(sid, log); } else if (has && !db.prepare('SELECT 1 FROM session_logs WHERE session_id=?').get(sid)) own(db, sid, log);
        const n = (chat ? c.chat(chat, sid, folder ?? '(no folder)', has) : 0) + (has ? c.steps(log, sid, folder ?? '(no folder)') : 0);
        if (n) c.via(sid, 'VS Code');
        lines += n;
        if (n) c.size(sid, [chat ?? '', log]);
      }
    }
  }
  const state = copilotDir && join(copilotDir, 'session-state');
  if (state && existsSync(state)) {
    const cwdOf = (sid: string): { y: Record<string, string>; cwd: string | null } => {
      const dir = join(state, sid); let y: Record<string, string> = {};
      try { y = yamlFlat(readFileSync(join(dir, 'workspace.yaml'), 'utf8')); } catch { /* the log still says where it ran */ }
      let cwd = plain(y.cwd);
      if (!cwd) try { cwd = plain(JSON.parse(readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n', 1)[0]).data?.context?.cwd); } catch { /* none */ }
      return { y, cwd };
    };
    // The GitHub Copilot app gives every session its own scratch folder, ~/.copilot/chats/<day>/<name>. Its Projects
    // (the sidebar's "Projects") are long-running sessions: each one's folder is a project here, under the app's name.
    // Its plain chats are one project, "GitHub Copilot chats", as the app lists them together.
    const chats = normPath(join(copilotDir, 'chats')), named = new Map<string, string>();
    for (const p of appProjects(copilotDir)) { const at = cwdOf(p.id).cwd; if (at && under(at, chats)) named.set(at, p.title); }
    db.prepare("DELETE FROM project_names WHERE source='copilot-app'").run();
    const name = db.prepare("INSERT OR REPLACE INTO project_names VALUES (?, ?, 'copilot-app')");
    for (const [path, title] of named) name.run(path, title);
    let anyChat = false;
    for (const sid of namesIn(state)) {
      const dir = join(state, sid), log = join(dir, 'events.jsonl');
      if (sid.startsWith('.') || !existsSync(log)) continue; // locks, and sessions that never got as far as a log
      const { y, cwd } = cwdOf(sid);
      const home = cwd ? [...named.keys()].find(p => samePath(p, cwd) || under(cwd, p)) : undefined;
      const folder = home ?? (cwd && under(cwd, chats) ? (anyChat = true, chats) : cwd ?? '(no folder)');
      files++; own(db, sid, log);
      // where it belongs can change (a chat made into a Project): moved here, not only set once
      if (db.prepare('UPDATE sessions SET project_path=? WHERE id=? AND agent=\'copilot\' AND project_path IS NOT ?').run(folder, sid, folder).changes) c.touched.add(sid);
      const n = c.steps(log, sid, folder, true, cwd ?? folder);
      lines += n;
      if (n) c.size(sid, [log]);
      c.via(sid, copilotVia(y, firstLine(log), folder === chats || !!home), false);
      // the name can change without the log changing (renamed in the app): then its story is redone too
      const title = y.name && redactCut(y.name.replace(/\s+/g, ' '), 300);
      if (title && db.prepare('UPDATE sessions SET ai_title=? WHERE id=? AND ai_title IS NOT ?').run(title, sid, title).changes) c.touched.add(sid);
    }
    if (anyChat) name.run(chats, 'GitHub Copilot chats');
  }
  registerProjects(db);
  return { files, lines, touched: c.touched };
}

// The GitHub Copilot app's Projects, from its own database, opened read-only. Nothing if the app was never installed,
// or if it changed its tables: the sessions are still read, only grouped by folder.
export function appProjects(copilotDir: string): { id: string; title: string }[] {
  const file = join(copilotDir, 'data.db');
  if (!existsSync(file)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
    return (db.prepare('SELECT s.id, s.title FROM persistent_projects p JOIN sessions s ON s.id=p.session_id WHERE s.archived_at IS NULL AND s.title IS NOT NULL').all() as any[])
      .map(r => ({ id: String(r.id), title: redactCut(String(r.title), 200) }));
  } catch { return []; } finally { db?.close(); }
}
