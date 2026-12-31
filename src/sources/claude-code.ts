// Claude Code source: turns ~/.claude/projects/**/*.jsonl into audit rows. Read-only on ~/.claude.
import { readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import type { Db } from '../db.ts';
import { redact, redactCut, isEnvFile } from '../detect.ts';
import { namesIn, sizeOf } from '../disk.ts';
import { Writer, MAX_DIFF, MAX_FILE, maskAll, toMs, isContextPath, dirSize, registerProjects } from './writer.ts';
import { own } from '../gone.ts';
import { timed, together } from '../rounds.ts';

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

// Text Claude Code adds around what the user typed.
const SYSTEM_TAGS = /<(system-reminder|task-notification|ide_opened_file|ide_selection|local-command-caveat|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|artifact-content-authored-by-others)\b[^>]*>[\s\S]*?<\/\1>/g;
const tagged = (t: string, tag: string) => t.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1].trim() ?? '';

// The file's text after an edit, from the copy Claude Code logs of it before the edit.
// Large files are logged without that copy: then build on what the previous edit left.
function applyEdit(r: any, earlier?: string): string | null {
  if (typeof r.content === 'string') return r.content;
  let text = r.originalFile ?? earlier;
  if (typeof text !== 'string') return null;
  for (const e of r.edits ?? [{ old_string: r.oldString, new_string: r.newString, replace_all: r.replaceAll }]) {
    if (typeof e.old_string !== 'string' || typeof e.new_string !== 'string') return null;
    text = e.replace_all ? text.replaceAll(e.old_string, () => e.new_string) : text.replace(e.old_string, () => e.new_string);
  }
  return text;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(c => (typeof c === 'string' ? c : c?.text ?? '')).join('\n');
  return '';
}

function diffOf(name: string, input: any): { path: string; op: string; diff: string; bytes: number } {
  const lines = (s: string, p: string) => (s ?? '').split('\n').map(l => p + l).join('\n');
  let diff = '', bytes = 0;
  const path = input.file_path ?? input.notebook_path ?? '';
  if (name === 'Write') { diff = lines(input.content, '+'); bytes = Buffer.byteLength(input.content ?? ''); }
  else if (name === 'Edit') { diff = lines(input.old_string, '-') + '\n' + lines(input.new_string, '+'); bytes = Buffer.byteLength(input.new_string ?? ''); }
  else if (name === 'MultiEdit') {
    for (const e of input.edits ?? []) { diff += lines(e.old_string, '-') + '\n' + lines(e.new_string, '+') + '\n'; bytes += Buffer.byteLength(e.new_string ?? ''); }
  } else { diff = lines(input.new_source, '+'); bytes = Buffer.byteLength(input.new_source ?? ''); }
  return { path, op: name, diff: redactCut(diff, MAX_DIFF) + (diff.length > MAX_DIFF ? '\n…(truncated)' : ''), bytes };
}

const MODES: Record<string, string> = { default: 'Asks first', acceptEdits: 'Accepts edits without asking', plan: 'Plan only', auto: 'Auto mode',
  bypassPermissions: 'Skips all permission prompts', dontAsk: 'Only what your rules allow' };
// Who refused a step, from the text Claude Code puts in its result.
const BLOCKED: [RegExp, string][] = [[/^Permission for this action was denied by the Claude Code auto mode/, 'the auto mode check'],
  [/^Permission for this command was denied by a built-in Claude Code safety/, 'a safety check'], [/denied by your permission settings/, 'your permission rules']];

// Claude Code's entrypoint field: which tool started it
export const claudeVia = (e: string) => e === 'cli' ? 'CLI' : e === 'claude-desktop' ? 'Claude app' : /vscode/.test(e) ? 'VS Code' : /jetbrains/.test(e) ? 'JetBrains'
  : /^sdk/.test(e) ? 'Agent SDK' : /github|action/.test(e) ? 'GitHub Actions' : e.slice(0, 40);

export class Ingest extends Writer {
  private cwd: unknown; // the folder the line being read ran in: a cd stays in effect for later commands
  private clock = 0; // permission-mode lines carry no time of their own
  // parentSid: set for subagent transcripts so they count under the parent session.
  line(o: any, dir: string, parentSid?: string): void {
    const sid: string | undefined = parentSid ?? o.sessionId;
    if (!sid) return;
    this.s.session.run(sid, dir);
    this.touched.add(sid);
    const cwd = o.cwd ?? o.relocatedCwd;
    this.cwd = cwd;
    // project = the session's own first cwd: not folders it cd's into, not a subagent's worktree
    if (cwd && !parentSid) this.s.setCwd.run(cwd, sid);
    if (typeof o.entrypoint === 'string' && !parentSid) this.via(sid, claudeVia(o.entrypoint));
    const ts = toMs(o.timestamp);
    if (ts) { this.s.times.run(ts, sid); this.clock = ts; }
    const uuid: string = o.uuid ?? '';
    if (typeof o.permissionMode === 'string' && !parentSid)
      this.mode(sid, (uuid || `${sid}:${this.clock}`) + ':mode', ts ?? this.clock, o.permissionMode, MODES[o.permissionMode] ?? o.permissionMode);

    switch (o.type) {
      case 'custom-title': if (!parentSid) this.s.title.run(redact(o.customTitle), sid); return;
      case 'ai-title': if (!parentSid) this.s.aiTitle.run(redact(o.aiTitle), sid); return;
      case 'last-prompt': if (!parentSid) this.s.lastPrompt.run(redact(o.lastPrompt), sid); return;
      case 'derived-from': { const p = o.sessions?.find((x: any) => x.via === 'fork' && x.id !== sid); if (p) this.s.parent.run(p.id, sid); return; }
      case 'pr-link': if (o.prUrl) this.s.pr.run(sid, o.prUrl); return;
      case 'user': {
        const c = o.message?.content;
        // typed by a person: not injected, not another agent, not the recap Claude writes when it compacts
        const typed = !o.isMeta && !parentSid && !o.isCompactSummary && (!o.origin?.kind || o.origin.kind === 'human');
        for (const b of Array.isArray(c) ? c : []) if (b?.type === 'tool_result') this.result(sid, ts, b, o.toolUseResult, uuid);
        if (typed) this.prompt(sid, uuid, ts, typeof c === 'string' ? c : textOf((Array.isArray(c) ? c : []).filter(b => b?.type === 'text')));
        return;
      }
      case 'assistant': {
        const m = o.message ?? {};
        if (m.id && m.usage) {
          const u = m.usage;
          // one response spans several lines (and forks copy them): the PK keeps the first
          this.s.msg.run(m.id, sid, ts, m.model ?? null, u.input_tokens ?? 0, u.output_tokens ?? 0,
            u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0);
          const hour = u.cache_creation?.ephemeral_1h_input_tokens ?? 0, rate = (u.speed === 'fast' ? 2 : 1) * (u.inference_geo === 'us' ? 1.1 : 1);
          if (hour || rate !== 1) this.s.billing.run(m.id, hour, rate);
          if (m.model && m.model !== '<synthetic>') this.s.model.run(m.model, sid);
        }
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (b?.type === 'tool_use') this.tool(sid, ts, b, !!parentSid);
          else if (b?.type === 'text' && b.text && !parentSid)
            this.s.event.run(uuid + ':t', sid, ts, 'reply', null, null, redactCut(b.text, 8000));
        }
      }
    }
  }

  private prompt(sid: string, uuid: string, ts: number | null, raw: string) {
    const name = tagged(raw, 'command-name'), shell = tagged(raw, 'bash-input');
    if (name || shell) {
      const args = tagged(raw, 'command-args');
      this.s.event.run(uuid, sid, ts, 'command', shell ? 'shell' : name, null, redactCut(shell || args, 4000));
      this.scan(sid, uuid, 'prompt', raw);
      return;
    }
    const text = raw.replace(SYSTEM_TAGS, '').replace(/<\/?pasted_content\b[^>]*>/g, '').trim();
    if (!text) return;
    if (text.startsWith('[Request interrupted')) { this.s.event.run(uuid, sid, ts, 'decision', 'stopped'); return; }
    this.s.event.run(uuid, sid, ts, 'prompt', null, null, redactCut(text, 20_000));
    this.s.firstPrompt.run(redactCut(text, 2000), sid);
    this.scan(sid, uuid, 'prompt', text);
  }

  // A finished tool call: when it ended, whether it failed, what the user decided, what the file was before.
  private result(sid: string, ts: number | null, b: any, r: any, uuid: string) {
    const id = b.tool_use_id ?? uuid, text = textOf(b.content);
    this.heard(sid, id, text);
    const decide = (what: string, detail: string | null) => this.s.event.run(id + ':d', sid, ts, 'decision', what, null, detail && redactCut(detail, 8000));
    const tool = (this.s.toolOf.get(id) as any)?.tool;
    const said = text.match(/^The user doesn't want to proceed[\s\S]*?the user said:\s*([\s\S]+)/)?.[1];
    const refused = text.startsWith("The user doesn't want to proceed");
    this.s.ended.run(ts, b.is_error && !refused ? 1 : 0, id);
    if (!refused && !(b.is_error && BLOCKED.some(([re]) => re.test(text.replace(/^<tool_use_error>/, ''))))) this.proved(id, this.cmds.get(id) ?? (this.s.cmdOf.get(id) as any)?.target, text, !b.is_error); // stored: when it was read by an earlier scan
    if (said) decide('feedback', said);
    else if (refused) decide('stopped', null);
    else if (b.is_error) { const by = BLOCKED.find(([re]) => re.test(text.replace(/^<tool_use_error>/, ''))); if (by) decide('declined', `Blocked by ${by[1]}`); }
    else if (tool === 'ExitPlanMode' && text.startsWith('User has approved')) decide('approved', null);
    else if (tool === 'AskUserQuestion' && !b.is_error)
      decide('answer', r?.answers ? Object.entries(r.answers).map(([q, a]) => `${q}\n${a}`).join('\n\n') : text);
    if (r && typeof r === 'object' && typeof r.filePath === 'string' && 'originalFile' in r && ts && !b.is_error) {
      const earlier = (this.s.after.get(sid, r.filePath, ts) as any)?.after;
      const before = r.originalFile, after = applyEdit(r, earlier);
      const keep = (t: unknown) => typeof t === 'string' && t.length <= MAX_FILE ? redact(t) : null;
      this.s.version.run(sid, r.filePath, keep(before), keep(after), ts, before == null && r.type === 'create' ? 1 : 0);
    }
  }

  private cmds = new Map<string, string>(); // each command whole, until its result comes; only its start is stored
  private tool(sid: string, ts: number | null, b: any, sub: boolean) {
    const input = b.input ?? {};
    const target = input.file_path ?? input.notebook_path ?? input.path ?? input.command ?? input.url ?? input.pattern ?? input.query ?? input.description ?? null;
    this.s.event.run(b.id, sid, ts, 'tool', b.name, typeof target === 'string' ? redactCut(target, 2000) : null,
      JSON.stringify(maskAll(input)).slice(0, 4000), sub);
    this.ran(b.id, sid, ts, input.command, this.cwd);
    if (typeof input.command === 'string') this.cmds.set(b.id, input.command);
    this.scan(sid, b.id, 'tool_input', input);
    if (EDIT_TOOLS.has(b.name)) {
      const c = diffOf(b.name, input);
      this.s.change.run(b.id, sid, ts, c.path, c.op, c.diff, c.bytes);
      if (isEnvFile(c.path)) this.s.finding.run(sid, b.id, 'file_path', 'env_file', basename(c.path), 0, null);
      if (isContextPath(c.path))
        this.s.event.run(b.id + ':ctx', sid, ts, 'memory_update', b.name, c.path, null, sub);
    }
  }

  file(path: string, dir: string, parentSid?: string, at?: number): number {
    return this.readNew(path, o => this.line(o, dir, parentSid), at);
  }

  // history.jsonl: typed prompts, scanned for findings only.
  history(path: string): void {
    if (!existsSync(path) || timed()) return; // after the logs: they say more of a session, and the first word on it stays
    this.readNew(path, o => {
      if (!o.sessionId || !o.display) return;
      this.touched.add(o.sessionId);
      this.s.session.run(o.sessionId, null);
      if (o.project) this.s.setCwd.run(o.project, o.sessionId);
      this.scan(o.sessionId, `history:${o.timestamp}`, 'history', o.display);
    });
  }
}

export function transcriptFiles(claudeDir: string): { path: string; dir: string; parentSid?: string }[] {
  const root = join(claudeDir, 'projects');
  if (!existsSync(root)) return [];
  const out: { path: string; dir: string; parentSid?: string }[] = [];
  for (const dir of namesIn(root)) {
    const d = join(root, dir);
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ path: join(d, e.name), dir });
      else if (e.isDirectory() && e.name !== 'memory') {
        const sub = join(d, e.name, 'subagents');
        for (const f of namesIn(sub)) if (f.endsWith('.jsonl')) out.push({ path: join(sub, f), dir, parentSid: e.name });
      }
    }
  }
  return out; // order doesn't matter: copied fork lines keep the parent's sessionId
}

export function scanClaude(db: Db, claudeDir: string): { files: number; lines: number; touched: Set<string> } {
  const ing = new Ingest(db);
  let lines = 0;
  const files = transcriptFiles(claudeDir), sidOf = (f: typeof files[number]) => f.parentSid ?? basename(f.path, '.jsonl'), at = together(files.map(f => ({ path: f.path, key: sidOf(f) })));
  if (at.size) files.sort((a, b) => (at.get(sidOf(b)) ?? 0) - (at.get(sidOf(a)) ?? 0)); // the newest first; a sort keeps the rest as it was
  for (const f of files) { lines += ing.file(f.path, f.dir, f.parentSid, at.get(sidOf(f))); if (!f.parentSid) own(db, basename(f.path, '.jsonl'), f.path); } // a fork's log copies lines of its parent, but is not the parent's
  ing.history(join(claudeDir, 'history.jsonl'));
  registerProjects(db);
  // footprint in ~/.claude: transcript + subagents + file-history snapshots
  const upd = db.prepare('UPDATE sessions SET claude_bytes=? WHERE id=?');
  const get = db.prepare('SELECT id, dir FROM sessions WHERE id=? AND dir IS NOT NULL');
  for (const sid of ing.touched) {
    const s = get.get(sid) as any;
    if (s) {
      const base = join(claudeDir, 'projects', s.dir, s.id);
      const t = sizeOf(base + '.jsonl');
      if (t && ing.whole(base + '.jsonl')) { // left by an upgrade, and not found again in the log
        db.prepare("DELETE FROM findings WHERE session_id=? AND ref LIKE 'old:%'").run(s.id);
        db.prepare("DELETE FROM events WHERE session_id=? AND kind='old-prompt'").run(s.id);
      }
      upd.run(t + dirSize(base) + dirSize(join(claudeDir, 'file-history', s.id)), s.id);
    }
  }
  return { files: files.length, lines, touched: ing.touched };
}
