// Antigravity source: ~/.gemini/antigravity. Each conversation has a step log (brain/<id>/…/transcript_full.jsonl);
// its title and folder come from conversation_summaries.db, opened read-only. The conversations/*.db files are never opened.
import { connectorTool } from '../names.ts';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db.ts';
import { redact, redactCut } from '../detect.ts';
import { namesIn } from '../disk.ts';
import { Writer, maskAll, toMs, folderOf, registerProjects } from './writer.ts';
import { own } from '../gone.ts';
import { read } from '../rounds.ts';

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// Antigravity's tool names, as the ones the rest of KAUTION knows
const TOOLS: Record<string, string> = { run_command: 'Command', view_file: 'Read', search_web: 'WebSearch', read_url_content: 'WebFetch', browser_subagent: 'Agent',
  write_to_file: 'FileChange', replace_file_content: 'FileChange', multi_replace_file_content: 'FileChange',
  list_dir: 'Grep', grep_search: 'Grep', find_by_name: 'Grep', codebase_search: 'Grep', view_file_outline: 'Read', view_code_item: 'Read' };

class Antigravity extends Writer {
  protected agent = 'antigravity';
  // Read whole each time it grows: a result follows its tool call, with nothing but order to pair them.
  steps(path: string, sid: string): number {
    return this.readAll(path, steps => {
      this.start(sid, 'antigravity');
      const waiting: any[] = [];
      for (const o of steps) this.record(() => {
        const id = `${sid}:${o.step_index}`, ts = toMs(o.created_at);
        if (ts) this.s.times.run(ts, sid);
        if (o.type === 'USER_INPUT') {
          const c = String(o.content ?? ''), model = c.match(/`Model Selection` from .*? to (.+?)\.(?:\s|$)/)?.[1];
          if (model) this.s.model.run(model, sid);
          if (o.source === 'USER_EXPLICIT') this.ask(id, sid, ts, c.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? c);
        } else if (o.type === 'PLANNER_RESPONSE') {
          // input_tokens leaves out what was re-read from cache
          if (o.output_tokens != null) this.s.msg.run(id, sid, ts, null, o.input_tokens ?? 0, o.output_tokens, 0, o.cache_read_tokens ?? 0);
          if (o.content) this.s.event.run(id + ':r', sid, ts, 'reply', null, null, redactCut(o.content, 8000));
          (o.tool_calls ?? []).forEach((t: any, i: number) => {
            const a = t.args ?? {}, call = { id: `${id}:${i}`, tool: TOOLS[t.name] ?? connectorTool(String(t.name), a), name: t.name, a, ts };
            const target = a.CommandLine ?? a.AbsolutePath ?? a.TargetFile ?? a.File ?? a.query ?? a.Query ?? a.Url ?? a.DirectoryPath ?? a.SearchDirectory ?? a.toolSummary;
            this.s.event.run(call.id, sid, ts, 'tool', call.tool, typeof target === 'string' ? redactCut(target, 2000) : null, JSON.stringify(maskAll(a)).slice(0, 4000), 0);
            this.ran(call.id, sid, ts, a.CommandLine ?? a.command, a.Cwd ?? a.cwd);
            this.scan(sid, call.id, 'tool_input', a);
            waiting.push(call);
          });
        } else if (o.source === 'MODEL' && waiting.length) this.done(waiting.shift(), o, sid, ts);
        else this.gap('antigravity', String(o.type), ts);
      });
    });
  }

  private done(call: any, o: any, sid: string, ts: number | null) {
    const text = String(o.content ?? ''), end = toMs(text.match(/^Completed At: (\S+)/m)?.[1]) ?? ts;
    const failed = (o.status && o.status !== 'DONE') || /^The command exited with code [^0]/m.test(text.slice(0, 600));
    this.s.ended.run(end, failed ? 1 : 0, call.id);
    if (end) this.s.times.run(end, sid);
    this.heard(sid, call.id, text);
    this.proved(call.id, call.a.CommandLine ?? call.a.command, text, failed ? false : null);
    if (call.tool !== 'FileChange' || failed) return;
    const { a, id } = call, at = { id, sid, ts: call.ts, path: String(a.TargetFile ?? '') };
    if (!at.path) return this.gap('antigravity', `${call.name} without a file`, ts);
    if (call.name === 'write_to_file') return this.edit({ ...at, op: 'add', text: String(a.CodeContent ?? ''), created: !a.Overwrite });
    const chunks = a.ReplacementChunks ?? [a];
    if (!Array.isArray(chunks) || !chunks.every((c: any) => typeof c?.TargetContent === 'string')) this.gap('antigravity', `${call.name} in a new shape`, ts);
    else this.edit({ ...at, op: 'update', swaps: chunks.map((c: any) => [c.TargetContent, String(c.ReplacementContent ?? '')]) });
  }

  // Conversations from before step logs existed: only the documents Antigravity wrote can be read.
  documents(dir: string, sid: string): void {
    for (const f of namesIn(dir).filter(f => f.endsWith('.md'))) {
      let ts: number | null = null;
      try { ts = toMs(JSON.parse(readFileSync(join(dir, f + '.metadata.json'), 'utf8')).updatedAt); } catch { continue; }
      const path = join(dir, f), id = `${sid}:doc:${f}`, c = this.changed(path);
      if (!c) continue;
      let text: string; try { text = readFileSync(path, 'utf8'); } catch (e) { this.missed(path, e); continue; }
      this.start(sid, 'antigravity');
      if (ts) this.s.times.run(ts, sid);
      this.s.event.run(id, sid, ts, 'tool', 'FileChange', path, null, 0);
      this.edit({ id, sid, ts, path, op: 'add', text, created: true });
      this.s.setOff.run(path, c.size); this.s.setMark.run(path, c.mark); read(path);
      this.gap('antigravity', 'a conversation from before step logs, where only its documents can be read', ts);
    }
  }

  summaries(path: string): void {
    if (!existsSync(path)) return;
    let rows: any[] = [];
    try { // immutable: never creates the lock files a normal open would, next to a database that isn't ours
      const d = new DatabaseSync(`file:${encodeURI(path)}?immutable=1`, { readOnly: true });
      try { rows = d.prepare('SELECT conversation_id id, title, preview, workspace_uris w FROM conversation_summaries').all(); } finally { d.close(); }
    } catch { return; } // Antigravity is writing to it: the next scan tries again
    const set = this.db.prepare("UPDATE sessions SET ai_title=?1, project_path=coalesce(project_path, ?2) WHERE id=?3 AND agent='antigravity' AND (ai_title IS NOT ?1 OR project_path IS NULL)");
    for (const r of rows) {
      let folder: string | null = null;
      try { folder = folderOf(JSON.parse(r.w)[0]); } catch { /* none */ }
      if (set.run(redact(r.title || r.preview), folder ?? '(no folder)', r.id).changes) this.touched.add(r.id);
    }
  }
}

export function scanAntigravity(db: Db, geminiDir: string): { files: number; lines: number; touched: Set<string> } {
  const root = join(geminiDir, 'antigravity'), brain = join(root, 'brain'), a = new Antigravity(db);
  let files = 0, lines = 0;
  for (const id of namesIn(brain).filter(f => ID.test(f))) {
    const dir = join(brain, id), log = join(dir, '.system_generated', 'logs', 'transcript_full.jsonl');
    files++; own(db, id, dir);
    if (existsSync(log)) { const n = a.steps(log, id); lines += n; if (n) a.size(id, [log]); } else a.documents(dir, id);
  }
  a.summaries(join(root, 'conversation_summaries.db'));
  registerProjects(db);
  return { files, lines, touched: a.touched };
}
