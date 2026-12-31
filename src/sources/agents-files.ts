// Agents that keep each session in its own file or folder: one JSON log, or one JSON value per line. Each
// reader knows where its agent keeps those files and what is in them.
import { statSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { answers, paired, type Provider, type Parsed, type Rec, type Ctx, ls, isDir, isFile, json, jsonl, linesOf, walk, ms, n, textOf, est, pathOf, parseMaybe, markOf, sqlite } from './generic.ts';
import { factoryHome, kimiHome, kiroHome } from '../agent-homes.ts';
import { editorUserDir } from '../platform.ts';

const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return null; } };
const env = (c: Ctx, k: string) => c.env[k] && String(c.env[k]).trim() ? String(c.env[k]).trim() : null;
// A reply's tokens, worked out from its text for agents that record none.
const guess = (id: string, ts: number | null, asked: string, said: string, model?: string | null): Rec => ({ k: 'usage', id, ts, model, input: est(asked), output: est(said), estimated: true });

// --- Gemini CLI: ~/.gemini/tmp/<project>/chats/session-*.json (one JSON value) or .jsonl (from 0.39) ----------------
const gemini: Provider = {
  id: 'gemini', name: 'Gemini CLI', cli: ['gemini'],
  roots: c => [[join(c.home, '.gemini', 'tmp'), 'sessions']],
  files: c => walk(join(c.home, '.gemini', 'tmp'), (f, p) => /^session-.*\.jsonl?$/.test(f) && basename(dirname(p)) === 'chats', 3),
  parse(file) {
    let head: any = null, msgs: any[] = [];
    const whole = json(file);
    if (whole && Array.isArray(whole.messages)) { head = whole; msgs = whole.messages; }
    else for (const o of jsonl(file)) { if (o.sessionId && o.startTime && !head) head = o; else if (o.id && o.type && !o.$set) msgs.push(o); }
    if (!head?.sessionId) return [];
    const proj = dirname(dirname(file)), root = (() => { try { return readFileSync(join(proj, '.project_root'), 'utf8').trim(); } catch { return null; } })();
    const name = basename(proj), sid = `gemini:${head.sessionId}`, recs: Rec[] = [];
    msgs.forEach((m, i) => {
      const id = `${sid}:${m.id ?? i}`, ts = ms(m.timestamp) ?? ms(head.startTime), text = textOf(m.content);
      if (m.type === 'user') recs.push({ k: 'prompt', id, ts, text });
      else if (m.type === 'gemini') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        const t = m.tokens;
        if (t) recs.push({ k: 'usage', id, ts, model: m.model, input: Math.max(0, n(t.input) - n(t.cached)), output: n(t.output) + n(t.thoughts), cacheRead: n(t.cached) });
        for (const [j, tc] of (m.toolCalls ?? []).entries()) recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: tc.name, args: tc.args, failed: tc.status === 'error', output: tc.result ?? tc.resultDisplay });
      }
    });
    return [{ sid, cwd: root, group: root ? null : /^[0-9a-f]{40,}$/.test(name) ? 'Gemini CLI' : name, started: ms(head.startTime), ended: ms(head.lastUpdated), recs }];
  },
};

// --- Qwen Code: ~/.qwen/projects/<project>/chats/*.jsonl, or $QWEN_DATA_DIR -------------------------------------------
const qwenRoot = (c: Ctx) => env(c, 'QWEN_DATA_DIR') ?? join(c.home, '.qwen', 'projects');
const qwen: Provider = {
  id: 'qwen', name: 'Qwen Code', cli: ['qwen'],
  roots: c => [[qwenRoot(c), 'sessions']],
  files: c => ls(qwenRoot(c)).flatMap(p => ls(join(qwenRoot(c), p, 'chats')).filter(f => f.endsWith('.jsonl')).map(f => join(qwenRoot(c), p, 'chats', f))),
  parse(file) {
    const by = new Map<string, Parsed>();
    for (const [i, o] of jsonl(file).entries()) {
      if (!o.sessionId) continue;
      const sid = `qwen:${o.sessionId}`, s = by.get(sid) ?? by.set(sid, { sid, cwd: o.cwd, group: 'Qwen Code', recs: [] }).get(sid)!;
      s.cwd ??= o.cwd;
      const id = `${sid}:${o.uuid ?? i}`, ts = ms(o.timestamp), parts: any[] = o.message?.parts ?? [];
      const said = parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('\n');
      if (parts.some(p => p.functionResponse)) paired(s.recs, parts);
      if (o.type === 'user' && !parts.some(p => p.functionResponse)) s.recs.push({ k: 'prompt', id, ts, text: said });
      if (o.type === 'assistant') {
        if (said) s.recs.push({ k: 'reply', id: id + ':r', ts, text: said });
        parts.forEach((p, j) => p.functionCall && s.recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: p.functionCall.name, args: p.functionCall.args, call: p.functionCall.id }));
        const u = o.usageMetadata;
        if (u) { const cached = Math.min(n(u.cachedContentTokenCount), n(u.promptTokenCount)); s.recs.push({ k: 'usage', id, ts, model: o.model, input: n(u.promptTokenCount) - cached, output: n(u.candidatesTokenCount) + n(u.thoughtsTokenCount), cacheRead: cached }); }
      }
    }
    return [...by.values()];
  },
};

// The chats Cursor's editor has in its own database, by id; asked again when it changes
const editorDb = (c: Ctx) => join(editorUserDir('Cursor', c.os, c.home, c.env), 'globalStorage', 'state.vscdb');
let chats = { mark: '', ids: new Set<string>() };
export function editorChats(c: Ctx): Set<string> {
  const f = editorDb(c), mark = `${f}|${markOf(f)}`;
  if (mark !== chats.mark) chats = { mark, ids: sqlite(f, db => new Set((db.prepare("SELECT DISTINCT substr(key, 10, instr(substr(key, 10), ':') - 1) id FROM cursorDiskKV WHERE key >= 'bubbleId:' AND key < 'bubbleId;'").all() as any[]).map(r => String(r.id))), new Set<string>()) };
  return chats.ids;
}

// --- Cursor's agent (cursor-agent): ~/.cursor/projects/<slug>/agent-transcripts/<id>.jsonl. Records no tokens. ------
// Since 3.x the editor runs its chats in a background service, with a home of its own: projects/<slug>/agent-transcripts holds
// each chat, and sessions/<id>/meta.json its title, folder and times. It was ~/.cursor-agents, and is now Grok Build's folder.
const hostHomes = (c: Ctx) => [[grokHome(c), /^agent-host-daemon(-|$)/], [c.home, /^\.cursor-agents(-|$)/]].flatMap(([d, re]) => ls(d as string).filter(n => (re as RegExp).test(n)).map(n => join(d as string, n)));
export const hostChats = (c: Ctx) => hostHomes(c).flatMap(h => transcriptsIn(join(h, 'projects')));
export const hostRoots = (c: Ctx): [string, string][] => hostHomes(c).map(h => [join(h, 'projects'), 'chats']);
export function hostChat(file: string, c: Ctx): Parsed[] {
  const id = basename(file, '.jsonl'), at = file.lastIndexOf('projects', file.lastIndexOf('agent-transcripts')), m = json(join(file.slice(0, at), 'sessions', id, 'meta.json')) ?? {}, p = transcript(file, 'cursor');
  // a chat begun before the move is read from the editor's database: here, only what was asked since
  if (editorChats(c).has(id)) {
    const had = sqlite(editorDb(c), db => new Set((db.prepare("SELECT json_extract(value,'$.text') t FROM cursorDiskKV WHERE key >= ?1 || ':' AND key < ?1 || ';' AND json_valid(value) AND json_extract(value,'$.type')=1").all('bubbleId:' + id) as any[]).map(r => String(r.t ?? '').trim())), new Set<string>());
    let last = -1; p.recs.forEach((r, i) => { if (r.k === 'prompt' && had.has(r.text.trim())) last = i; });
    const next = p.recs.findIndex((r, i) => i > last && r.k === 'prompt'); p.recs = next < 0 ? [] : p.recs.slice(next);
  }
  const title = typeof m.title === 'string' && m.title ? m.title : null, folder = Array.isArray(m.workspacePaths) ? pathOf(m.workspacePaths[0]) : null;
  return [{ ...p, title, cwd: folder, group: 'Cursor chats', started: ms(m.createdAtMs), ended: ms(m.updatedAtMs) }];
}
// <id>.jsonl, or <id>/<id>.jsonl since 2026
const transcriptsIn = (projects: string) => ls(projects).flatMap(p => { const d = join(projects, p, 'agent-transcripts'); return ls(d).flatMap(f => f.endsWith('.jsonl') ? [join(d, f)] : isFile(join(d, f, f + '.jsonl')) ? [join(d, f, f + '.jsonl')] : []); });
const cursorAgent: Provider = {
  id: 'cursor-agent', name: 'Cursor Agent', cli: ['cursor-agent'],
  roots: c => [[join(c.home, '.cursor', 'projects'), 'agent sessions']],
  files: c => transcriptsIn(join(c.home, '.cursor', 'projects')).filter(f => !editorChats(c).has(basename(f, '.jsonl'))), // the editor writes one for its own chats too: those are read whole from its database
  parse: file => [transcript(file, 'cursor-agent')],
};
function transcript(file: string, agent: string): Parsed {
    const sid = `${agent}:${basename(file, '.jsonl')}`, at = mtime(file), recs: Rec[] = [];
    let asked = '';
    jsonl(file).forEach((o, i) => {
      const id = `${sid}:${i}`, blocks = o.message?.content ?? [], text = textOf(blocks);
      if (o.role === 'user') {
        const when = /<timestamp>([^<]+)<\/timestamp>/.exec(text)?.[1]?.replace(/\s*\(UTC[^)]*\)/, '');
        asked = (/<user_query>([\s\S]*?)<\/user_query>/.exec(text)?.[1] ?? text).trim();
        recs.push({ k: 'prompt', id, ts: (when && Date.parse(when)) || at, text: asked });
      } else if (o.role === 'assistant') {
        if (text) { recs.push({ k: 'reply', id: id + ':r', ts: at, text }); recs.push(guess(id, at, asked, text, agent === 'cursor' ? 'cursor-auto' : agent)); asked = ''; }
        (Array.isArray(blocks) ? blocks : []).forEach((b: any, j: number) => b?.type === 'tool_use' && recs.push({ k: 'tool', id: `${id}:t${j}`, ts: at, name: b.name, args: b.input, call: b.id }));
      }
    });
    return { sid, group: basename(file.slice(0, file.lastIndexOf('agent-transcripts'))).replace(/^-?Users-[^-]+-/, ''), recs };
}

// --- Kiro: CLI sessions in ~/.kiro/sessions/cli, the IDE's in ~/.kiro/sessions/<hash>/sess_*/. Records no tokens. ---
const kiro: Provider = {
  id: 'kiro', name: 'Kiro', apps: ['Kiro'], cli: ['kiro-cli'],
  roots: c => [[join(kiroHome(c), 'sessions'), 'sessions']],
  files: c => walk(join(kiroHome(c), 'sessions'), (f, p) => (f.endsWith('.jsonl') && basename(dirname(p)) === 'cli') || f === 'messages.jsonl', 3),
  parse(file) {
    const recs: Rec[] = [];
    let asked = '';
    if (basename(file) === 'messages.jsonl') { // the IDE
      const meta = json(join(dirname(file), 'session.json')) ?? {}, sid = `kiro:${meta.id ?? basename(dirname(file))}`;
      jsonl(file).forEach((o, i) => {
        const p = o.payload ?? {}, id = `${sid}:${i}`, ts = ms(o.timestamp), text = textOf(p.content);
        if (p.type === 'user') { asked = text; recs.push({ k: 'prompt', id, ts, text }); }
        else if (p.type === 'assistant' && text) { recs.push({ k: 'reply', id: id + ':r', ts, text }); recs.push(guess(id, ts, asked, text, meta.modelId)); asked = ''; }
        else if (p.type === 'tool_call') recs.push({ k: 'tool', id, ts, name: p.toolName ?? 'tool', args: p.content, call: p.toolCallId ?? p.toolUseId ?? p.id });
      });
      return [{ sid, cwd: meta.workspacePaths?.[0], group: 'Kiro', title: meta.title, model: meta.modelId, started: ms(meta.createdAt), ended: ms(meta.lastModifiedAt), recs: paired(recs, jsonl(file).filter(o => o.payload?.type !== 'tool_call')) }];
    }
    const meta = json(file.replace(/\.jsonl$/, '.json')) ?? {}, sid = `kiro:${meta.session_id ?? basename(file, '.jsonl')}`, at = ms(meta.updated_at) ?? mtime(file);
    const model = meta.session_state?.rts_model_state?.model_info?.model_id;
    jsonl(file).forEach((o, i) => {
      const id = `${sid}:${i}`, content: any[] = o.data?.content ?? [], text = content.filter(b => b.kind === 'text').map(b => b.data).join('\n');
      if (o.kind === 'Prompt') { asked = text; recs.push({ k: 'prompt', id, ts: at, text }); }
      else if (o.kind === 'AssistantMessage') {
        if (text) { recs.push({ k: 'reply', id: id + ':r', ts: at, text }); recs.push(guess(id, at, asked, text, model)); asked = ''; }
        content.forEach((b, j) => b.kind === 'toolUse' && recs.push({ k: 'tool', id: `${id}:t${j}`, ts: at, name: b.data?.name ?? 'tool', args: b.data?.input ?? b.data?.args, call: b.data?.toolUseId ?? b.data?.id }));
      }
    });
    return [{ sid, cwd: meta.cwd, group: 'Kiro', title: meta.title, model, started: ms(meta.created_at), ended: at, recs: paired(recs, jsonl(file).filter(o => o.kind !== 'AssistantMessage')) }];
  },
};

// --- Droid (Factory): ~/.factory/sessions/<dir>/<id>.jsonl, with the session's token totals in <id>.settings.json ---
const factory = factoryHome;
const droid: Provider = {
  id: 'droid', name: 'Droid', cli: ['droid'],
  roots: c => [[join(factory(c), 'sessions'), 'sessions']],
  files: c => walk(join(factory(c), 'sessions'), f => f.endsWith('.jsonl'), 2),
  parse(file) {
    const lines = jsonl(file), head = lines.find(o => o.type === 'session_start') ?? {}, sid = `droid:${head.id ?? basename(file, '.jsonl')}`, recs: Rec[] = [];
    let last: number | null = null;
    lines.forEach((o, i) => {
      if (o.type !== 'message') return;
      const id = `${sid}:${o.id ?? i}`, ts = ms(o.timestamp), m = o.message ?? {}, blocks: any[] = Array.isArray(m.content) ? m.content : [];
      last = ts ?? last;
      const text = blocks.filter(b => b.type === 'text' && !/^<system-reminder>/.test(b.text ?? '')).map(b => b.text).join('\n') || (typeof m.content === 'string' ? m.content : '');
      if (m.role === 'user' && text && !blocks.some(b => b.type === 'tool_result')) recs.push({ k: 'prompt', id, ts, text });
      if (m.role === 'assistant') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        blocks.forEach((b, j) => b.type === 'tool_use' && recs.push({ k: 'tool', id: b.id ? `${sid}:${b.id}` : `${id}:t${j}`, ts, name: b.name, args: b.input, call: b.id }));
      }
    });
    const set = json(file.replace(/\.jsonl$/, '.settings.json')) ?? {}, u = set.tokenUsage;
    if (u) recs.push({ k: 'usage', id: `${sid}:total`, ts: last, model: set.model, input: n(u.inputTokens), output: n(u.outputTokens) + n(u.thinkingTokens), cacheRead: n(u.cacheReadTokens), cacheWrite: n(u.cacheCreationTokens) });
    return [{ sid, cwd: head.cwd, model: set.model, recs: answers(recs, lines.map(o => o.message)) }];
  },
};

// --- Command Code: ~/.commandcode/projects/<project>/<id>.jsonl -------------------------------------------------------
const cmdRoot = (c: Ctx) => join(c.home, '.commandcode', 'projects');
const commandCode: Provider = {
  id: 'command-code', name: 'Command Code', cli: ['commandcode'], // not 'cmd': on Windows that is the Command Prompt
  roots: c => [[cmdRoot(c), 'sessions']],
  files: c => ls(cmdRoot(c)).flatMap(p => ls(join(cmdRoot(c), p)).filter(f => /^[^.]+\.jsonl$/.test(f)).map(f => join(cmdRoot(c), p, f))),
  parse(file) {
    const lines = jsonl(file), head = lines.find(o => o.type === 'session') ?? {}, sid = `command-code:${head.id ?? basename(file, '.jsonl')}`, recs: Rec[] = [];
    lines.forEach((o, i) => {
      if (o.type !== 'message') return;
      const id = `${sid}:${o.message?.meta?.messageId ?? o.id ?? i}`, ts = ms(o.timestamp), m = o.message ?? {}, blocks: any[] = Array.isArray(m.content) ? m.content : [], text = textOf(m.content);
      if (m.role === 'user' && text && !blocks.some(b => b.type === 'tool_result')) recs.push({ k: 'prompt', id, ts, text });
      if (m.role === 'assistant') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        blocks.forEach((b, j) => b.type === 'tool_use' && recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: b.name, args: b.input, call: b.id }));
        const u = o.usage;
        if (u) recs.push({ k: 'usage', id, ts, model: o.model, input: Math.max(0, n(u.inputTokens) - n(u.cacheReadTokens)), output: n(u.outputTokens), cacheRead: n(u.cacheReadTokens), cacheWrite: n(u.cacheWriteTokens) });
      }
    });
    return [{ sid, cwd: head.cwd, group: basename(dirname(file)), recs: answers(recs, lines.map(o => o.message)) }];
  },
};

// --- Pi and Oh My Pi: ~/.pi/agent/sessions/<project>/*.jsonl and ~/.omp/agent/sessions, the same log --------------
function piLog(agent: string, file: string): Parsed[] {
  const lines = jsonl(file), head = lines.slice(0, 20).find(o => o.type === 'session') ?? {}, sid = `${agent}:${head.id ?? basename(file, '.jsonl')}`, recs: Rec[] = [];
  let model: string | null = null;
  lines.forEach((o, i) => {
    const id = `${sid}:${o.id ?? i}`, ts = ms(o.timestamp);
    if (o.type === 'model_change') model = o.modelId ?? o.model ?? model;
    if (o.type === 'model_usage' && o.usage) recs.push({ k: 'usage', id, ts, model: o.model, input: n(o.usage.input), output: n(o.usage.output), cacheRead: n(o.usage.cacheRead), cacheWrite: n(o.usage.cacheWrite) });
    if (o.type !== 'message') return;
    const m = o.message ?? {}, blocks: any[] = Array.isArray(m.content) ? m.content : [], text = textOf(m.content), at = ts ?? ms(m.attribution?.timestamp);
    if (m.role === 'user' && text) recs.push({ k: 'prompt', id, ts: at, text });
    if (m.role === 'assistant') {
      if (text) recs.push({ k: 'reply', id: id + ':r', ts: at, text });
      blocks.forEach((b, j) => b.type === 'toolCall' && recs.push({ k: 'tool', id: b.id ? `${sid}:${b.id}` : `${id}:t${j}`, ts: at, name: b.name, args: b.arguments, call: b.id }));
      const u = m.usage;
      if (u && (n(u.input) || n(u.output))) recs.push({ k: 'usage', id, ts: at, model: m.model ?? model, input: n(u.input), output: n(u.output), cacheRead: n(u.cacheRead), cacheWrite: n(u.cacheWrite) });
    }
  });
  const parent = typeof head.parentSession === 'string' ? `${agent}:${basename(head.parentSession, '.jsonl').replace(/^.*_/, '')}` : null;
  return [{ sid, cwd: head.cwd, model, parent, started: ms(head.timestamp), recs: paired(recs, lines.filter(o => o.message?.role !== 'assistant')) }];
}
const pi: Provider = {
  id: 'pi', name: 'Pi', cli: ['pi'],
  roots: c => [[join(c.home, '.pi', 'agent', 'sessions'), 'sessions']],
  files: c => walk(join(c.home, '.pi', 'agent', 'sessions'), f => f.endsWith('.jsonl'), 1),
  parse: f => piLog('pi', f),
};
const omp: Provider = {
  id: 'omp', name: 'Oh My Pi', cli: ['omp'],
  roots: c => [[join(c.home, '.omp', 'agent', 'sessions'), 'sessions']],
  files: c => walk(join(c.home, '.omp', 'agent', 'sessions'), f => f.endsWith('.jsonl'), 2),
  parse: f => piLog('omp', f),
};

// --- OpenClaw (and its old names): ~/.openclaw/agents/<agent>/sessions/<id>.jsonl, or the agent's SQLite store -----
export function clawEvents(sid: string, lines: any[], recs: Rec[] = []): { recs: Rec[]; started: number | null; model: string | null } {
  let model: string | null = null, started: number | null = null;
  lines.forEach((o, i) => {
    const id = `${sid}:${o.id ?? i}`, ts = ms(o.timestamp);
    if (o.type === 'session') started = ts;
    if (o.type === 'model_change') model = o.modelId ?? model;
    if (o.type === 'custom' && o.customType === 'model-snapshot') model = o.data?.modelId ?? model;
    if (o.type !== 'message') return;
    const m = o.message ?? {}, blocks: any[] = Array.isArray(m.content) ? m.content : [], text = textOf(m.content);
    if (m.role === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
    if (m.role === 'assistant') {
      if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
      blocks.forEach((b, j) => (b.type === 'tool_use' || b.type === 'toolCall') && recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: b.name, args: b.arguments ?? b.input, call: b.id }));
      const u = m.usage;
      if (u) recs.push({ k: 'usage', id, ts, model: m.model ?? model, input: n(u.input), output: n(u.output), cacheRead: n(u.cacheRead), cacheWrite: n(u.cacheWrite) });
    }
  });
  return { recs, started, model };
}
export const CLAW = ['.openclaw', '.clawdbot', '.moltbot', '.moldbot'];
const openclawFiles: Provider = {
  id: 'openclaw', name: 'OpenClaw', cli: ['openclaw'],
  roots: c => CLAW.map(d => [join(c.home, d, 'agents'), 'agents'] as [string, string]),
  files: c => CLAW.flatMap(d => { const r = join(c.home, d, 'agents'); return ls(r).flatMap(a => ls(join(r, a, 'sessions')).filter(f => f.endsWith('.jsonl')).map(f => join(r, a, 'sessions', f))); }),
  parse(file) {
    const lines = jsonl(file), head = lines.find(o => o.type === 'session'), sid = `openclaw:${head?.id ?? basename(file, '.jsonl')}`;
    const { recs, started, model } = clawEvents(sid, lines);
    return [{ sid, group: `OpenClaw ${basename(dirname(dirname(file)))}`, started, model, recs: paired(recs, jsonl(file).filter(o => o.message?.role !== 'assistant')) }];
  },
};

// --- Kimi Code: ~/.kimi-code/sessions/<workdir>/<session>/agents/<agent>/wire.jsonl, beside the session's state.json -
const kimiCodeHomes = (c: Ctx) => env(c, 'KIMI_CODE_HOME') ? [env(c, 'KIMI_CODE_HOME')!] : [join(c.home, '.kimi-code'), join(c.home, 'Library', 'Application Support', 'kimi-desktop', 'daimon-share', 'daimon', 'runtime', 'kimi-code', 'home')];
const kimiCode: Provider = {
  id: 'kimicode', name: 'Kimi Code', cli: ['kimi-code'],
  roots: c => kimiCodeHomes(c).map(h => [join(h, 'sessions'), 'sessions'] as [string, string]),
  files: c => kimiCodeHomes(c).flatMap(h => walk(join(h, 'sessions'), f => f === 'wire.jsonl', 4)),
  parse(file) {
    const sdir = dirname(dirname(dirname(file))), agent = basename(dirname(file)), state = json(join(sdir, 'state.json')) ?? {};
    const base = `kimicode:${basename(sdir).replace(/^session_/, '')}`, sub = state.agents?.[agent]?.parentAgentId, sid = sub ? `${base}/${agent}` : base;
    const alias = new Map<string, string>(), recs: Rec[] = [];
    let last: string | null = null;
    jsonl(file).forEach((o, i) => {
      const id = `${sid}:${i}`, ts = ms(o.time);
      if (o.type === 'turn.prompt') recs.push({ k: 'prompt', id, ts, text: textOf(o.input) });
      else if (o.type === 'llm.request') { if (o.modelAlias && o.model) alias.set(o.modelAlias, o.model); last = o.model ?? last; }
      else if (o.type === 'context.append_loop_event' && o.event?.type === 'tool.call') recs.push({ k: 'tool', id, ts, name: o.event.name, args: o.event.args, call: o.event.toolCallId ?? o.event.id });
      else if (o.type === 'usage.record' && o.usage) { const u = o.usage; recs.push({ k: 'usage', id, ts, model: alias.get(o.model) ?? o.model ?? last, input: n(u.inputOther), output: n(u.output), cacheRead: n(u.inputCacheRead), cacheWrite: n(u.inputCacheCreation) }); }
    });
    return [{ sid, cwd: state.workDir ?? state.cwd, parent: sub ? base : null, started: ms(state.createdAt), ended: ms(state.updatedAt), recs: paired(recs, jsonl(file).filter(o => o.event?.type !== 'tool.call')) }];
  },
};

// --- Kimi CLI: ~/.kimi/sessions/<md5 of folder>/<session>/wire.jsonl; ~/.kimi/kimi.json lists the folders ----------
const kimi: Provider = {
  id: 'kimi', name: 'Kimi CLI', cli: ['kimi'],
  roots: c => [[join(kimiHome(c), 'sessions'), 'sessions']],
  files: c => walk(join(kimiHome(c), 'sessions'), f => f === 'wire.jsonl', 4),
  parse(file, c) {
    const root = join(kimiHome(c), 'sessions'), rel = file.slice(root.length + 1).split(/[\\/]/), hash = rel[0];
    const dirs: any[] = json(join(kimiHome(c), 'kimi.json'))?.work_dirs ?? [], cwd = dirs.find(d => createHash('md5').update(String(d.path)).digest('hex') === hash)?.path;
    const sid = `kimi:${rel.slice(1, rel.indexOf('subagents') > 0 ? rel.indexOf('subagents') : rel.length - 1).join('/')}${rel.includes('subagents') ? '/' + rel[rel.length - 2] : ''}`;
    const recs: Rec[] = [];
    let reply = '';
    jsonl(file).forEach((o, i) => {
      const e = o.message ?? o, p = e.payload ?? {}, id = `${sid}:${p.message_id ?? i}`, ts = ms(o.timestamp ?? e.timestamp);
      if (e.type === 'TurnBegin' || e.type === 'SteerInput') recs.push({ k: 'prompt', id, ts, text: textOf(p.user_input) });
      else if (e.type === 'ContentPart' && p.type === 'text') reply += p.text ?? '';
      else if (e.type === 'ToolCall' || e.type === 'ToolCallRequest') recs.push({ k: 'tool', id, ts, name: p.function?.name ?? 'tool', args: p.function?.arguments, call: p.id });
      else if (e.type === 'StatusUpdate') { const u = p.token_usage ?? p.usage; if (u) recs.push({ k: 'usage', id, ts, input: n(u.input_other ?? u.input_tokens), output: n(u.output ?? u.output_tokens), cacheRead: n(u.input_cache_read), cacheWrite: n(u.input_cache_creation) }); }
      else if (e.type === 'TurnEnd' && reply) { recs.push({ k: 'reply', id, ts, text: reply }); reply = ''; }
    });
    return [{ sid, cwd, group: 'Kimi CLI', parent: rel.includes('subagents') ? `kimi:${rel.slice(1, rel.indexOf('subagents')).join('/')}` : null, recs: paired(recs, jsonl(file).filter(o => !/^ToolCall/.test((o.message ?? o).type ?? ''))) }];
  },
};

// --- Mux: ~/.mux/sessions/<workspace>/chat.jsonl --------------------------------------------------------------------
const muxRoot = (c: Ctx) => env(c, 'MUX_ROOT') ?? join(c.home, '.mux');
const mux: Provider = {
  id: 'mux', name: 'Mux', apps: ['Mux'], cli: ['mux'],
  roots: c => [[join(muxRoot(c), 'sessions'), 'sessions']],
  files: c => walk(join(muxRoot(c), 'sessions'), f => f === 'chat.jsonl', 3),
  parse(file, c) {
    const rel = file.slice(join(muxRoot(c), 'sessions').length + 1).split(/[\\/]/), ws = rel[0], child = rel.includes('subagent-transcripts') ? rel[rel.length - 2] : null;
    const sid = child ? `mux:${ws}/${child}` : `mux:${ws}`, recs: Rec[] = [];
    jsonl(file).forEach((o, i) => {
      const id = `${sid}:${o.id ?? 'L' + i}`, md = o.metadata ?? {}, ts = ms(md.timestamp), parts: any[] = o.parts ?? [], text = textOf(parts);
      if (o.role === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
      if (o.role === 'assistant') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        parts.forEach((p, j) => p.type === 'dynamic-tool' && recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: p.toolName, args: p.input, output: p.output ?? undefined }));
        const u = md.usage, wrote = n(md.providerMetadata?.anthropic?.cacheCreationInputTokens);
        if (u) recs.push({ k: 'usage', id, ts, model: String(md.model ?? '').replace(/^[^:]+:/, '') || null, input: Math.max(0, n(u.inputTokens) - n(u.cachedInputTokens) - wrote), output: n(u.outputTokens), cacheRead: n(u.cachedInputTokens), cacheWrite: wrote });
      }
    });
    return [{ sid, group: `Mux ${ws}`, parent: child ? `mux:${ws}` : null, recs }];
  },
};

// --- Amp: ~/.local/share/amp/threads/*.json, one thread a file, or $AMP_DATA_DIR ----------------------------------
const ampRoots = (c: Ctx) => (env(c, 'AMP_DATA_DIR')?.split(',').map(s => s.trim()).filter(Boolean)) ?? [join(c.data, 'amp')];
const amp: Provider = {
  id: 'amp', name: 'Amp', cli: ['amp'],
  roots: c => ampRoots(c).map(r => [join(r, 'threads'), 'threads'] as [string, string]),
  files: c => ampRoots(c).flatMap(r => walk(join(r, 'threads'), f => f.endsWith('.json'), 4)),
  parse(file) {
    const t = json(file);
    if (!t?.id || !Array.isArray(t.messages)) return [];
    const sid = `amp:${t.id}`, recs: Rec[] = [], ledger: any[] = t.usageLedger?.events ?? [];
    t.messages.forEach((m: any, i: number) => {
      const id = `${sid}:${m.messageId ?? m.id ?? i}`, ts = ms(m.meta?.sentAt ?? m.usage?.timestamp ?? m.timestamp ?? t.created), blocks: any[] = Array.isArray(m.content) ? m.content : [], text = textOf(m.content);
      if (m.role === 'user' && text && !blocks.some(b => b.type === 'tool_result')) recs.push({ k: 'prompt', id, ts, text });
      if (m.role === 'assistant') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        blocks.forEach((b, j) => b.type === 'tool_use' && recs.push({ k: 'tool', id: b.id ? `${sid}:${b.id}` : `${id}:t${j}`, ts, name: b.name, args: b.input, call: b.id }));
        const u = m.usage;
        if (u && !ledger.length) recs.push({ k: 'usage', id, ts, model: u.model, input: n(u.inputTokens), output: n(u.outputTokens), cacheRead: n(u.cacheReadInputTokens), cacheWrite: n(u.cacheCreationInputTokens) });
      }
    });
    for (const e of ledger) {
      const to = t.messages.find((m: any) => (m.messageId ?? m.id) === e.toMessageId)?.usage ?? {};
      recs.push({ k: 'usage', id: `${sid}:ledger:${e.id}`, ts: ms(e.timestamp), model: e.model, input: n(e.tokens?.input), output: n(e.tokens?.output), cacheRead: n(to.cacheReadInputTokens), cacheWrite: n(to.cacheCreationInputTokens) });
    }
    const tree = t.env?.initial?.trees?.[0];
    return [{ sid, cwd: pathOf(tree?.uri), group: 'Amp', title: t.title, started: ms(t.created), recs: answers(recs, t.messages) }];
  },
};

// --- Cline, Roo Code, Kilo Code and IBM Bob in an editor: <globalStorage>/<extension>/tasks/<id>/ui_messages.json --
// One list of what the panel showed: say "task" is the request, "api_req_started" carries the tokens.
function clineTask(agent: string, file: string): Parsed[] {
  const list = json(file);
  if (!Array.isArray(list)) return [];
  const dir = dirname(file), task = basename(dir), sid = `${agent}:${task}`, recs: Rec[] = [];
  let hist = '';
  try { hist = readFileSync(join(dir, 'api_conversation_history.json'), 'utf8').slice(0, 200_000); } catch { /* not there */ }
  const cwd = /Current (?:Workspace|Working) Directory \(([^)]+)\)/.exec(hist)?.[1] ?? null, model = /<model>([^<]+)<\/model>/.exec(hist)?.[1] ?? null;
  list.forEach((m: any, i: number) => {
    const id = `${sid}:${m.ts ?? i}:${i}`, ts = ms(m.ts);
    if (m.type === 'say' && (m.say === 'task' || m.say === 'user_feedback')) recs.push({ k: 'prompt', id, ts, text: String(m.text ?? '') });
    else if (m.type === 'say' && (m.say === 'text' || m.say === 'completion_result') && m.text) recs.push({ k: 'reply', id, ts, text: String(m.text) });
    else if (m.type === 'say' && m.say === 'api_req_started') { const u = parseMaybe(m.text) ?? {}; if (u.tokensIn != null || u.tokensOut != null) recs.push({ k: 'usage', id, ts, model, input: n(u.tokensIn), output: n(u.tokensOut), cacheRead: n(u.cacheReads), cacheWrite: n(u.cacheWrites) }); }
    else if (m.type === 'ask' && m.ask === 'command') recs.push({ k: 'tool', id, ts, name: 'Bash', args: { command: String(m.text ?? '') } });
    else if (m.type === 'say' && /^(command_output|mcp_server_response|browser_action_result)$/.test(m.say) || m.ask === 'command_output') { const r = recs.findLast(r => r.k === 'tool') as any; if (r && m.text) r.output = (r.output ?? '') + '\n' + m.text; }
    else if (m.type === 'ask' && m.ask === 'use_mcp_server') { const a = parseMaybe(m.text) ?? {}; if (a.toolName) recs.push({ k: 'tool', id, ts, name: 'use_mcp_tool', args: a }); }
    else if ((m.type === 'ask' || m.type === 'say') && (m.ask === 'tool' || m.say === 'tool')) {
      const a = parseMaybe(m.text) ?? {}, t = String(a.tool ?? 'tool');
      const name = /newFileCreated/i.test(t) ? 'Write' : /edited|appliedDiff|replace/i.test(t) ? 'Edit' : /read/i.test(t) ? 'Read' : /search|list/i.test(t) ? 'Grep' : t;
      recs.push({ k: 'tool', id, ts, name, args: name === 'Write' ? { path: a.path, content: a.content } : { path: a.path, diff: a.diff, query: a.regex }, output: /^(Read|Grep)$/.test(name) && typeof a.content === 'string' ? a.content : undefined });
    }
  });
  return [{ sid, cwd, model, recs }];
}
const CLINE_EDITORS = (c: Ctx) => [...c.editors, editorUserDir('Cursor', c.os, c.home, c.env), editorUserDir('Windsurf', c.os, c.home, c.env)];
const tasksIn = (dirs: string[]) => dirs.flatMap(d => ls(join(d, 'tasks')).map(t => join(d, 'tasks', t, 'ui_messages.json')).filter(isFile));
const clineFamily = (id: string, name: string, ext: string, extra: (c: Ctx) => string[] = () => []): Provider => ({
  id, name, ext: [ext],
  roots: c => [...CLINE_EDITORS(c).map(e => [join(e, 'globalStorage', ext), 'tasks'] as [string, string]), ...extra(c).map(d => [d, 'tasks'] as [string, string])],
  files: c => tasksIn([...CLINE_EDITORS(c).map(e => join(e, 'globalStorage', ext)), ...extra(c)]),
  parse: f => clineTask(id, f),
});
const cline = clineFamily('cline', 'Cline', 'saoudrizwan.claude-dev', c => [join(c.home, '.cline', 'data')]);
const roo = clineFamily('roo', 'Roo Code', 'rooveterinaryinc.roo-cline');
const kiloTasks = clineFamily('kilo-code', 'Kilo Code', 'kilocode.kilo-code');
const bobDirs = (c: Ctx) => ['IBM Bob', 'Bob-IDE'].map(b => join(editorUserDir(b, c.os, c.home, c.env), 'globalStorage', 'ibm.bob-code'));
const ibmBob: Provider = { id: 'ibm-bob', name: 'IBM Bob', apps: ['IBM Bob'], roots: c => bobDirs(c).map(d => [d, 'tasks'] as [string, string]), files: c => tasksIn(bobDirs(c)), parse: f => clineTask('ibm-bob', f) };

// --- Cline CLI: ~/.cline/data/sessions/<id>/<id>.json with <id>.messages.json beside it -------------------------------
const clineSessions = (c: Ctx) => env(c, 'CLINE_SESSION_DATA_DIR') ?? join(env(c, 'CLINE_DATA_DIR') ?? join(env(c, 'CLINE_DIR') ?? join(c.home, '.cline'), 'data'), 'sessions');
const clineCli: Provider = {
  id: 'cline-cli', name: 'Cline CLI', cli: ['cline'],
  roots: c => [[clineSessions(c), 'sessions']],
  files: c => ls(clineSessions(c)).map(d => join(clineSessions(c), d, d + '.messages.json')).filter(isFile),
  parse(file) {
    const meta = json(file.replace(/\.messages\.json$/, '.json')) ?? {}, sid = `cline-cli:${meta.session_id ?? basename(dirname(file))}`, recs: Rec[] = [];
    const msgs: any[] = json(file)?.messages ?? [];
    msgs.forEach((m, i) => {
      const id = `${sid}:${m.id ?? i}`, ts = ms(m.ts), blocks: any[] = Array.isArray(m.content) ? m.content : [], text = textOf(m.content);
      if (m.role === 'user' && text && !blocks.some(b => b.type === 'tool_result')) recs.push({ k: 'prompt', id, ts, text });
      if (m.role === 'assistant') {
        if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
        blocks.forEach((b, j) => b.type === 'tool_use' && recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: b.name, args: b.input, call: b.id }));
        const u = m.metrics;
        if (u) recs.push({ k: 'usage', id, ts, model: m.modelInfo?.id ?? meta.model, input: Math.max(0, n(u.inputTokens) - n(u.cacheReadTokens) - n(u.cacheWriteTokens)), output: n(u.outputTokens), cacheRead: n(u.cacheReadTokens), cacheWrite: n(u.cacheWriteTokens) });
      }
    });
    return [{ sid, cwd: meta.workspace_root ?? meta.cwd, model: meta.model, started: ms(meta.started_at), ended: ms(meta.ended_at), recs: answers(recs, msgs) }];
  },
};

// --- Continue: ~/.continue/sessions/<id>.json. Records no tokens. --------------------------------------------------
const cont: Provider = {
  id: 'continue', name: 'Continue', ext: ['continue.continue'], cli: ['cn'],
  roots: c => [[join(c.home, '.continue', 'sessions'), 'sessions']],
  files: c => ls(join(c.home, '.continue', 'sessions')).filter(f => f.endsWith('.json') && f !== 'sessions.json').map(f => join(c.home, '.continue', 'sessions', f)),
  parse(file) {
    const s = json(file);
    if (!s || !Array.isArray(s.history)) return [];
    const sid = `continue:${s.sessionId ?? basename(file, '.json')}`, at = mtime(file), recs: Rec[] = [];
    let asked = '';
    s.history.forEach((h: any, i: number) => {
      const m = h.message ?? {}, id = `${sid}:${m.id ?? i}`, text = textOf(m.content), model = h.promptLogs?.[0]?.modelTitle ?? h.promptLogs?.[0]?.completionOptions?.model;
      if (m.role === 'user') { asked = text; recs.push({ k: 'prompt', id, ts: at, text }); }
      if (m.role === 'assistant') {
        if (text) { recs.push({ k: 'reply', id: id + ':r', ts: at, text }); recs.push(guess(id, at, asked, text, model)); asked = ''; }
        (m.toolCalls ?? []).forEach((t: any, j: number) => recs.push({ k: 'tool', id: `${id}:t${j}`, ts: at, name: t.function?.name ?? 'tool', args: t.function?.arguments, call: t.id }));
      }
    });
    return [{ sid, cwd: pathOf(s.workspaceDirectory), group: 'Continue', title: s.title, recs: paired(recs, s.history.filter((h: any) => h.message?.role !== 'assistant' || h.toolCallStates)) }];
  },
};

// --- Zerostack and CodeWhale: one JSON file a session -----------------------------------------------------------------
const zsRoot = (c: Ctx) => env(c, 'ZS_DATA_DIR') ? join(env(c, 'ZS_DATA_DIR')!, 'sessions') : c.os === 'darwin' ? join(c.home, 'Library', 'Application Support', 'zerostack', 'sessions') : join(c.data, 'zerostack', 'sessions');
const plainChat = (sid: string, msgs: any[], ts: number | null): Rec[] => msgs.flatMap((m, i): Rec[] => {
  const text = textOf(m.content), id = `${sid}:${i}`;
  return m.role === 'user' && text ? [{ k: 'prompt', id, ts, text }] : m.role === 'assistant' && text ? [{ k: 'reply', id, ts, text }] : [];
});
const zerostack: Provider = {
  id: 'zerostack', name: 'Zerostack', cli: ['zerostack', 'zs'],
  roots: c => [[zsRoot(c), 'sessions']],
  files: c => ls(zsRoot(c)).filter(f => f.endsWith('.json')).map(f => join(zsRoot(c), f)),
  parse(file) {
    const s = json(file); if (!s?.id) return [];
    const sid = `zerostack:${s.id}`, ts = ms(s.updated_at) ?? ms(s.created_at);
    const recs = plainChat(sid, s.messages ?? [], ts);
    recs.push({ k: 'usage', id: `${sid}:total`, ts, model: s.model, input: n(s.total_input_tokens), output: n(s.total_output_tokens) });
    return [{ sid, cwd: s.working_dir, model: s.model, started: ms(s.created_at), ended: ms(s.updated_at), recs }];
  },
};
const whaleRoots = (c: Ctx) => env(c, 'CODEWHALE_HOME') ? [join(env(c, 'CODEWHALE_HOME')!, 'sessions')] : [join(c.home, '.codewhale', 'sessions'), join(c.home, '.deepseek', 'sessions')];
const codewhale: Provider = {
  id: 'codewhale', name: 'CodeWhale', cli: ['codewhale'],
  roots: c => whaleRoots(c).map(r => [r, 'sessions'] as [string, string]),
  files: c => whaleRoots(c).flatMap(r => ls(r).filter(f => f.endsWith('.json')).map(f => join(r, f))),
  parse(file) {
    const s = json(file), m = s?.metadata; if (!m?.id) return [];
    const sid = `codewhale:${m.id}`, ts = ms(m.updated_at) ?? ms(m.created_at), recs = plainChat(sid, s.messages ?? [], ts);
    recs.push({ k: 'usage', id: `${sid}:total`, ts, model: m.model, input: n(m.total_tokens), output: 0 }); // only a total is kept
    return [{ sid, cwd: m.workspace, model: m.model, started: ms(m.created_at), ended: ts, recs }];
  },
};

// --- DeepSeek Harness (dsh): ~/.dsh/sessions/<folder>/session-<id>/session.jsonl, often zstd-compressed -------------
const dshHome = (c: Ctx) => env(c, 'DSH_HOME') ?? join(c.home, '.dsh');
export function unzstd(buf: Buffer): string | null {
  try { return zstdDecompressSync(buf, { maxOutputLength: 256 * 2 ** 20 } as any).toString('utf8'); } catch { return null; }
}
const dsh: Provider = {
  id: 'dsh', name: 'DeepSeek Harness', cli: ['dsh'],
  roots: c => [[join(dshHome(c), 'sessions'), 'sessions']],
  // the newest log in each session folder, compressed before plain
  files: c => ls(join(dshHome(c), 'sessions')).flatMap(w => ls(join(dshHome(c), 'sessions', w)).filter(s => s.startsWith('session-')).map(s => join(dshHome(c), 'sessions', w, s)))
    .flatMap(d => { const logs = ls(d).filter(f => /^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(f)).sort((a, b) => (Number(/v(\d+)/.exec(b)?.[1] ?? 0) - Number(/v(\d+)/.exec(a)?.[1] ?? 0)) || +b.endsWith('.zstd') - +a.endsWith('.zstd')); return logs.length ? [join(d, logs[0])] : []; }),
  parse(file) {
    const raw = readFileSync(file), text = file.endsWith('.zstd') ? unzstd(raw) : raw.toString('utf8');
    if (text === null) throw new Error('compressed log could not be opened');
    const lines = linesOf(text), head = lines.find(o => o.type === 'session') ?? {}, sid = `dsh:${head.id ?? basename(dirname(file))}`, recs: Rec[] = [];
    const attempts = lines.some(o => o.type === 'assistant/attempt' && o.data?.usage);
    let model: string | null = null;
    lines.forEach((o, i) => {
      const d = o.data ?? {}, id = `${sid}:${i}`, ts = ms(o.ts ?? o.timestamp ?? d.timestamp);
      if (o.type === 'request/header') model = d.header?.config?.model ?? model;
      if (o.type === 'request/context') model = d.model ?? model;
      if (o.type === 'user/message' && (d.source?.kind ?? 'user') === 'user') recs.push({ k: 'prompt', id, ts, text: textOf(d.content ?? d.message?.content ?? d.text) });
      if (o.type === 'tool/call') recs.push({ k: 'tool', id, ts, name: d.name, args: d.arguments, call: d.callId ?? d.toolCallId ?? d.id });
      if (o.type === 'assistant/message') { const t = textOf(d.message?.content ?? d.content); if (t) recs.push({ k: 'reply', id: id + ':r', ts, text: t }); }
      if ((o.type === 'assistant/attempt' || (!attempts && o.type === 'assistant/message')) && d.usage) {
        const u = d.usage; recs.push({ k: 'usage', id, ts, model: d.message?.source?.model ?? model, input: n(u.inputTokens), output: n(u.outputTokens), cacheRead: n(u.cacheReadTokens), cacheWrite: n(u.cacheWriteTokens) });
      }
    });
    return [{ sid, cwd: head.cwd, started: ms(head.createdAt), model, recs: paired(recs, lines.filter(o => o.type !== 'tool/call')) }];
  },
};

// --- Grok Build: ~/.grok/sessions/<folder, url-encoded>/<id>/{summary.json, updates.jsonl} ---------------------------
// updates.jsonl is an ACP log: chunks of requests and replies, tool calls, and each finished turn's tokens. A parent's
// turns already count what its helpers used, so a helper's own tokens are left out; so is what a fork copied.
const grokHome = (c: Ctx) => env(c, 'GROK_HOME') ?? join(c.home, '.grok');
const grok: Provider = {
  id: 'grok', name: 'Grok Build', cli: ['grok'],
  roots: c => [[join(grokHome(c), 'sessions'), 'sessions']],
  files: c => walk(join(grokHome(c), 'sessions'), f => f === 'updates.jsonl', 2),
  parse(file) {
    const dir = dirname(file), id = basename(dir), sum = json(join(dir, 'summary.json')) ?? {}, sid = `grok:${id}`, recs: Rec[] = [], done = new Map<string, any>(), tools = new Map<string, any>();
    const forked = ms(sum.forked_at) ?? 0, mother = ls(dirname(dir)).find(d => d !== id && isDir(join(dirname(dir), d, 'subagents', id)));
    let cwd = sum.info?.cwd, model = sum.current_model_id ?? null, asked: any = null, said: any = null, asks = '', says = '';
    if (!cwd) try { cwd = decodeURIComponent(basename(dirname(dir))); } catch { /* a name that is not one */ }
    jsonl(file).forEach((o, i) => {
      const u = o.params?.update ?? {}, meta = o.params?._meta ?? {}, ts = ms(meta.agentTimestampMs ?? o.timestamp), kind = u.sessionUpdate, rid = `${sid}:${i}`;
      if (forked && ts && ts <= forked) return;
      const text = u.content?.text ?? '';
      if (kind === 'user_message_chunk') {
        if (u._meta?.modelId) model = u._meta.modelId;
        if (!asked || said || asked.turn !== u._meta?.promptIndex) recs.push(asked = { k: 'prompt', id: rid, ts, text: '', turn: u._meta?.promptIndex });
        asked.text += text; asks += text; said = null;
      } else if (kind === 'agent_message_chunk') { if (!said) recs.push(said = { k: 'reply', id: rid, ts, text: '' }); said.text += text; says += text; }
      else if (kind === 'tool_call' && !tools.has(u.toolCallId)) {
        const args = u.rawInput ?? {}, on = u.title === 'use_tool' ? String(args.tool_name ?? 'use_tool') : String(u.title ?? 'tool');
        const t = { k: 'tool' as const, id: `${sid}:${u.toolCallId ?? i}`, ts, name: on.includes('__') ? `mcp__${on.replace(/^mcp__/, '')}` : on, args: args.target_file ? { ...args, path: args.target_file } : args };
        tools.set(u.toolCallId, t); recs.push(t); said = null;
      } else if (kind === 'tool_call_update' && /^(completed|failed)$/.test(u.status)) { const t = tools.get(u.toolCallId); if (t) { t.end = ts; t.failed = u.status === 'failed' || !!u.rawOutput?.exit_code; t.output = u.rawOutput ?? u.content; } }
      else if (kind === 'turn_completed') { if (u.usage) done.set(u.prompt_id ?? rid, { usage: u.usage, ts, model }); said = null; } // told again: the last one counts
    });
    if (!mother) for (const [turn, { usage, ts, model: m }] of done) {
      const parts = Object.entries<any>(usage.modelUsage ?? {});
      for (const [name, u] of parts.length ? parts : [[m, usage]] as [string, any][]) { const read = Math.min(n(u.cachedReadTokens), n(u.inputTokens)), write = Math.min(n(u.cacheCreationTokens), n(u.inputTokens) - read);
        recs.push({ k: 'usage', id: `${sid}:${turn}:${name}`, ts, model: String(name ?? model ?? '').replace(/^(grok-[\d.]+)-build$/, '$1') || null, input: n(u.inputTokens) - read - write, output: n(u.outputTokens), cacheRead: read, cacheWrite: write }); }
    }
    if (!done.size && says) recs.push(guess(`${sid}:est`, ms(sum.updated_at), asks, says, model));
    return [{ sid, cwd, group: 'Grok Build', title: sum.generated_title ?? sum.session_summary, model, started: ms(sum.created_at), ended: ms(sum.updated_at), parent: mother ? `grok:${mother}` : sum.parent_session_id ? `grok:${sum.parent_session_id}` : null, recs }];
  },
};

// --- Mistral Vibe: ~/.vibe/logs/session/<id>/{meta.json, messages.jsonl}, helpers in agents/ below it. Tokens are the
// session's total. Versions from 2.25 keep another layout (unified/), which is not read.
const vibeRoot = (c: Ctx) => join(env(c, 'VIBE_HOME')?.replace(/^~(?=$|[\\/])/, c.home) ?? join(c.home, '.vibe'), 'logs', 'session');
const vibe: Provider = {
  id: 'mistral-vibe', name: 'Mistral Vibe', cli: ['vibe'],
  roots: c => [[vibeRoot(c), 'sessions']],
  files: c => walk(vibeRoot(c), f => f === 'messages.jsonl', 3),
  parse(file) {
    const dir = dirname(file), meta = json(join(dir, 'meta.json')) ?? {}, sid = `mistral-vibe:${meta.session_id ?? basename(dir)}`, start = ms(meta.start_time), end = ms(meta.end_time) ?? start, recs: Rec[] = [];
    const on = meta.config?.active_model, model = (meta.config?.models ?? []).find((m: any) => m.alias === on || m.name === on)?.name ?? on ?? null;
    jsonl(file).forEach((m, i) => {
      const id = `${sid}:${m.message_id ?? i}`, ts = ms(m.timestamp) ?? start, text = textOf(m.content);
      if (m.role === 'user' && text) recs.push({ k: 'prompt', id, ts, text });
      if (m.role !== 'assistant') return;
      if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
      (m.tool_calls ?? []).forEach((t: any, j: number) => t.function?.name && recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: t.function.name, args: t.function.arguments, call: t.id }));
    });
    const st = meta.stats ?? {}; if (st.session_prompt_tokens || st.session_completion_tokens) recs.push({ k: 'usage', id: `${sid}:total`, ts: end, model, input: n(st.session_prompt_tokens), output: n(st.session_completion_tokens) });
    return [{ sid, cwd: meta.environment?.working_directory, group: 'Mistral Vibe', title: meta.title, model, started: start, ended: end, recs: paired(recs, jsonl(file).filter(m => m.role !== 'assistant')) }];
  },
};

// --- Codebuff: ~/.config/manicode[-dev|-staging]/projects/<project>/chats/<time>/chat-messages.json, folder in run-state.json
const buffRoots = (c: Ctx) => env(c, 'CODEBUFF_DATA_DIR') ? [env(c, 'CODEBUFF_DATA_DIR')!] : ['manicode', 'manicode-dev', 'manicode-staging'].map(d => join(c.home, '.config', d));
const codebuff: Provider = {
  id: 'codebuff', name: 'Codebuff', cli: ['codebuff'],
  roots: c => buffRoots(c).map(r => [r, 'chats'] as [string, string]),
  files: c => buffRoots(c).flatMap(r => walk(join(r, 'projects'), f => f === 'chat-messages.json', 3)),
  parse(file, c) {
    const dir = dirname(file), project = dirname(dirname(dir)), msgs = json(file), channel = basename(dirname(dirname(project))), sid = `codebuff:${channel}/${basename(project)}/${basename(dir)}`, recs: Rec[] = [];
    if (!Array.isArray(msgs)) return [];
    const folder = (r: any) => r?.sessionState?.projectContext?.cwd ?? r?.sessionState?.fileContext?.cwd ?? r?.sessionState?.cwd ?? r?.cwd;
    let cwd = folder(json(join(dir, 'run-state.json'))), model: string | null = null, asked = '', at = ms(basename(dir).replace(/(T\d\d)-(\d\d)-(\d\d)/, '$1:$2:$3'));
    msgs.forEach((m: any, i: number) => {
      const id = `${sid}:${m.id ?? i}`, ts = ms(m.timestamp ?? m.metadata?.timestamp) ?? at, md = m.metadata ?? {}; at = ts; cwd ??= folder(md.runState);
      if (m.variant === 'user') { asked = String(m.content ?? ''); if (asked) recs.push({ k: 'prompt', id, ts, text: asked }); return; }
      if (!/^(ai|agent|assistant)$/.test(m.variant)) return;
      const said: string[] = [m.content ?? ''], calls: any[] = [];
      const dig = (l: any) => { for (const b of Array.isArray(l) ? l : []) { if (b?.type === 'text') said.push(b.content ?? ''); else if (b?.type === 'tool' && !/^(suggest_followups|end_turn)$/.test(b.toolName)) calls.push(b); else if (b?.type === 'agent') dig(b.blocks); } };
      dig(m.blocks);
      const text = said.filter(Boolean).join('\n'); if (text) recs.push({ k: 'reply', id: id + ':r', ts, text });
      calls.forEach((b, j) => recs.push({ k: 'tool', id: `${id}:t${j}`, ts, name: String(b.toolName), args: b.input, output: b.output ?? undefined }));
      const past = (md.runState?.sessionState?.mainAgentState?.messageHistory ?? []).filter((h: any) => h?.role === 'assistant' && h.providerOptions).at(-1)?.providerOptions, u = md.usage ?? md.codebuff?.usage ?? past?.usage ?? past?.codebuff?.usage;
      model = md.model ?? md.modelId ?? md.codebuff?.model ?? past?.codebuff?.model ?? model;
      if (u) recs.push({ k: 'usage', id, ts, model, input: n(u.inputTokens ?? u.input_tokens ?? u.promptTokens ?? u.prompt_tokens), output: n(u.outputTokens ?? u.output_tokens ?? u.completionTokens ?? u.completion_tokens),
        cacheRead: n(u.cacheReadInputTokens ?? u.cache_read_input_tokens ?? u.promptTokensDetails?.cachedTokens ?? u.prompt_tokens_details?.cached_tokens), cacheWrite: n(u.cacheCreationInputTokens ?? u.cache_creation_input_tokens) });
      else if (text) recs.push(guess(id, ts, asked, text, model));
    });
    return [{ sid, cwd, group: basename(project), model, recs }];
  },
};

export const FILE_AGENTS: Provider[] = [grok, vibe, codebuff, gemini, qwen, cursorAgent, kiro, droid, commandCode, pi, omp, openclawFiles, kimiCode, kimi, mux, amp, cline, roo, kiloTasks, ibmBob, clineCli, cont, zerostack, codewhale, dsh];
export { isDir };
