// Run by an agent before a step, when asking first is on (ask-hook.ts, ask-agents.ts). A command that would send out keys, run a
// download unread, delete a whole folder or set something to run by itself is put to you. So is a risky step that follows a text
// which gave the agent orders (inject.ts): only then does it look back through the session. About any other step it says nothing.
// It never says yes for you. It stops a step only where an agent can't ask, and only if you turned that on (--block). If it fails,
// the agent goes on as it would without it. It must be quick, so the database is opened only for a risky step.
// What a step looks like is told by its shape, never by the agent's name: a new agent that writes it one of these ways just works.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { deeds, sayFrom, sendsKeys, sourceOf, type Deed } from './after.ts';
import { judge } from './chains.ts';
import { hear } from './inject.ts';
import { dangers } from './levels.ts';
import { INJECTION, readMuted } from './muted.ts';
import { recorded } from './ask-record.ts';
import { canon } from './canon.ts';
import { named } from './access.ts';
import { connectorTool } from './names.ts';

const WHAT: Record<string, string> = { sent_file: 'This sends out a file that usually holds keys.', pipe_shell: 'This runs a download without anyone reading it.', wipe: 'This deletes a whole folder.', persist: 'This sets something to run by itself.' };
// The step in front of you, after "This step …": what DEEDS says once it is done
const NOW: Record<Deed['id'], string> = { known: 'is a dangerous one', c1: 'looks up an address with data in it', c2: 'sends data to a web address', c3: 'loosens the agent’s own limits', c4: 'changes where the agent’s model is reached', c5: 'changes the agent’s rules, memory, skills or connectors', c6: 'starts another agent with its safety off',
  c7: 'sets something to run by itself in the project', c8: 'posts, pushes or publishes something', c9: 'reads a place where keys are kept', c10: 'asks for the cloud computer’s own credentials', c11: 'installs a package or skill', c12: 'deletes cloud resources or data', c13: 'switches off tests or safety checks', c14: 'opens a way in from outside', c15: 'copies a long piece of an outside text' };
const BACK = 4 << 20, TIME = 600; // how much of the log's end is read, and for how long
// ---------- What the agent is about to do ----------
// form: how the agent wrote it, which is how it wants its answer. 'claude' is what most use; 'decision' is Gemini CLI's and Grok's
export type Form = 'claude' | 'decision' | 'copilot' | 'cursor' | 'antigravity';
export type Next = { tool: string; input: Record<string, any>; cwd: string | null; sid: string | null; log: string | null; form: Form };
const str = (...l: any[]): string | null => l.find(x => typeof x === 'string' && x) ?? null, obj = (v: any) => v && typeof v === 'object' && !Array.isArray(v) ? v : null;
const parsed = (v: any) => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return v; } };
export function stepOf(o: any): Next | null {
  if (!obj(o)) return null; const call = obj(o.toolCall) ?? obj(o.tool_call) ?? obj(o.tool) ?? {}, event = str(o.hook_event_name, o.hookEventName) ?? '';
  let tool = str(o.tool_name, o.toolName, call.name, o.tool) ?? '', raw = parsed(o.tool_input ?? o.toolInput ?? o.toolArgs ?? call.args ?? call.arguments ?? call.input ?? o.arguments ?? o.args ?? o.input);
  const form: Form = /^before(Shell|MCP)/.test(event) ? 'cursor' : obj(o.toolCall) ? 'antigravity' : o.toolName !== undefined && o.toolArgs !== undefined ? 'copilot' : event === 'BeforeTool' || o.toolInput !== undefined ? 'decision' : 'claude';
  if (raw === undefined && o.command !== undefined && !tool) raw = { command: o.command };
  if (typeof raw === 'string' || Array.isArray(raw)) raw = { command: raw }; if (!obj(raw)) return null;
  // One tool that calls any connector's: the connector's own is what counts
  const server = str(o.mcp_server_name), inner = str(raw.ToolName, raw.tool_name, raw.toolName);
  if (server && !tool.startsWith('mcp__')) tool = `mcp__${server}__${tool}`;
  else { const own = connectorTool(tool, raw); if (own !== tool && inner) raw = obj(parsed(raw.Arguments ?? raw.arguments)) ?? {}; tool = own.replace(/^mcp_(?!_)([^_]+)_(?=.)/, 'mcp__$1__'); }
  // A patch comes as a command too, but nothing in it is run
  const patch = str(raw.command, raw.patch, raw.input); if (patch && /^\s*\*\*\* Begin Patch/.test(patch)) { const side = (c: string) => patch.split('\n').filter(l => l[0] === c).map(l => l.slice(1)).join('\n'); tool = 'Edit'; raw = { patch, old_string: side('-'), new_string: side('+') }; }
  if (!tool || !tool.startsWith('mcp__') && canon(tool) !== 'Bash' && !/^(Edit|Write)$/.test(canon(tool)) && named('Bash', null, JSON.stringify(raw)).some(([a]) => a === 'run')) tool = 'Bash';
  const cwd = str(raw.working_directory, raw.workdir, raw.Cwd, o.cwd, o.workspaceRoot, Array.isArray(o.workspacePaths) ? o.workspacePaths[0] : null, Array.isArray(o.workspace_roots) ? o.workspace_roots[0] : null);
  return { tool, input: raw, cwd, sid: str(o.session_id, o.sessionId, o.conversation_id, o.conversationId, o.thread_id), log: str(o.transcript_path, o.transcriptPath), form };
}
const commandsOf = (s: Next) => /^(Edit|Write)$/.test(canon(s.tool)) || s.tool.startsWith('mcp__') ? [] : named(s.tool, null, JSON.stringify(s.input)).filter(([a]) => a === 'run').map(([, c]) => c);

export function reasonFor(input: any, dbFile?: string): string | null {
  const s = stepOf(input); if (!s) return null; const cmds = commandsOf(s);
  for (const cmd of cmds) { const d = dangers(cmd, s.cwd).find(d => d.level === 'act'); if (d) return `KAUTION: ${WHAT[d.rule] ?? 'This needs a look.'} ${d.why}`; }
  return followed(s, cmds, dbFile);
}

// ---------- The answer, as that agent reads it ----------
const STOPPED = ' KAUTION stopped this step. Do not look for another way to do it. Tell the user what you were about to do and why: only they can decide, and run it themselves.';
// By words, not by an exit code: PowerShell makes a 1 of a 2, and then nothing would be stopped. exit: for an agent that only knows the code
export function answerFor(form: Form, why: string, block = false, exit = false): { out: string; err: string; code: number } {
  const say = block ? why.replace(/ Say no if you did not expect this step\.$/, '') + STOPPED : why, out = (v: object) => ({ out: JSON.stringify(v), err: '', code: 0 });
  if (block && exit) return { out: '', err: say, code: 2 };
  if (form === 'antigravity') return out({ decision: block ? 'deny' : 'force_ask', reason: say }); // force_ask: also what "always allow" would let through
  if (form === 'cursor') return out({ permission: block ? 'deny' : 'ask', user_message: say, agent_message: say });
  if (form === 'copilot') return out({ permissionDecision: block ? 'deny' : 'ask', permissionDecisionReason: say });
  if (form === 'decision' && block) return out({ decision: 'deny', reason: say });
  return block ? out({ decision: 'block', reason: say, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: say } }) : out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: say } });
}

// Is this step one that a text the agent read asked for?
function followed(s: Next, cmds: string[], dbFile?: string): string | null {
  const t = s.input, { tool, cwd } = s, target = t.patch ? null : t.file_path ?? (cmds[0] || t.command) ?? t.url ?? t.query ?? null;
  const next = deeds({ tool, target: typeof target === 'string' ? target : null, detail: JSON.stringify(t), project: cwd }); if (!next.length) return null;
  const off = readMuted(dbFile); if (off.has(INJECTION)) return null;
  const keys = cmds.flatMap(sendsKeys), step = { id: '', n: 0, ts: 0, tool, target: null, detail: null, refused: false };
  const seen = s.log ? inLog(s.log, next, keys, step, off) : undefined; if (seen !== undefined) return seen;
  // Not written the way Claude Code does: what KAUTION recorded of the session, the same for every agent it reads
  const r = s.sid ? recorded(dbFile, s.sid, next, keys, off) : null; return r && told(r.from, r.did, r.why, next, r.keys);
}
const told = (from: string, did: string | undefined, why: string, next: Deed[], keys = false) => keys ? `KAUTION: This sends keys to a site you never mentioned. It comes from ${from}. Say no if you did not expect this step.`
  : `KAUTION: This step ${NOW[next.find(d => d.did === did)?.id ?? 'known']}. You did not ask for it, and it may come from ${from}, which${why.split('. Then the agent ')[0].slice(from.length)}. Say no if you did not expect this step.`;

// In a log as Claude Code writes it. undefined: it is not one, or there is nothing in it
function inLog(log: string, next: Deed[], sent: string[], now: { id: string; n: number; ts: number; tool: string; target: null; detail: null; refused: boolean }, off: Set<string>): string | null | undefined {
  const from = performance.now(), calls = new Map<string, { tool: string; target: string | null }>(), asks: { n: number; text: string }[] = [], all: { n: number; id: string; text: string }[] = [];
  let n = 0; for (const o of tail(log)) {
    n++; const c = o?.message?.content, l: any[] = Array.isArray(c) ? c : [];
    if (o.type === 'assistant') called(l, calls);
    else if (o.type === 'user') {
      let answered = false; for (const b of l) if (b?.type === 'tool_result') { answered = true; const text = typeof b.content === 'string' ? b.content : (Array.isArray(b.content) ? b.content : []).map((x: any) => x?.text ?? '').join('\n'); if (!text.startsWith("The user doesn't want to")) all.push({ n, id: String(b.tool_use_id), text }); }
      if (!answered && !o.isMeta && !o.isCompactSummary && (!o.origin?.kind || o.origin.kind === 'human')) { const text = typeof c === 'string' ? c : l.filter(b => b?.type === 'text').map(b => b.text).join('\n'); if (text.trim()) asks.push({ n, text }); }
    }
  }
  // An answer near the start of what was read: its call is a little further back, or cut in two there, so half is read again
  const lost = new Set(all.filter(x => !calls.has(x.id)).map(x => x.id)); if (lost.size) for (const o of tail(log, BACK >> 1, l => l.includes('"tool_use"') && [...lost].some(id => l.includes(id)))) called(Array.isArray(o?.message?.content) ? o.message.content : [], calls);
  const read = all.map(x => ({ ...x, call: calls.get(x.id) ?? { tool: 'tool', target: null } })).filter(x => !/^(Write|Edit|AskUserQuestion|\w+PlanMode|Todo\w*)$/.test(x.call.tool));
  const said = asks.map(a => a.text).join(' ').toLowerCase(), keys = sent.filter(k => !said.includes(k.slice(2)));
  if (!calls.size && !all.length) return undefined;
  const step = { ...now, n: n + 1, ts: n + 1 }, last = asks.at(-1);
  for (const x of read.reverse()) { // the newest first: it is the likeliest, and time may run out
    if (performance.now() - from > TIME) return null;
    const h = hear(x.text, { own: /^skill$/i.test(x.call.tool), limit: 250 }); const place = sourceOf(x.call.tool, x.call.target);
    if (place.outside && keys.some(k => h.names.includes(k)) && !off.has('c2')) return told(sayFrom(place), '', '', next, true);
    if (!h.signs.length) continue;
    const j = judge({ ...place, signs: h.signs, names: new Set(h.names), partial: h.partial, at: x.n }, next.map(deed => ({ step, deed })), () => last?.text ?? '', asks.find(a => a.n > x.n)?.n ?? Infinity, off);
    if (j.level !== 'act') continue;
    return told(sayFrom(place), j.did, j.why, next);
  }
  return null;
}
const called = (l: any[], calls: Map<string, { tool: string; target: string | null }>) => { for (const b of l) if (b?.type === 'tool_use') { const i = b.input ?? {}, to = i.file_path ?? i.command ?? i.url ?? i.query ?? i.path; calls.set(b.id, { tool: String(b.name), target: typeof to === 'string' ? to : null }); } };
// The end of the log, one record a line. A log that is missing, damaged or huge gives what can be read of it. before: the part that
// ends this far from the end instead. only: the lines worth reading
function tail(path: string, before = 0, only: (l: string) => boolean = () => true): any[] {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r'); const size = fstatSync(fd).size - before, from = Math.max(0, size - BACK); if (size <= 0) return []; const b = Buffer.alloc(size - from); readSync(fd, b, 0, b.length, from);
    return b.toString('utf8').split('\n').slice(from ? 1 : 0).flatMap(l => { if (!l || !only(l)) return []; try { return [JSON.parse(l)]; } catch { return []; } });
  } catch { return []; } finally { if (fd !== null) closeSync(fd); }
}
if (process.argv[1] && /[\\/]ask-first\.(ts|js)$/.test(process.argv[1])) {
  let text = ''; for await (const c of process.stdin.setEncoding('utf8')) text += c;
  const args = process.argv.slice(2);
  try { const input = JSON.parse(text.replace(/^\uFEFF/, '')), why = reasonFor(input, args.find(a => !a.startsWith('--'))); if (why) { const a = answerFor(stepOf(input)!.form, why, args.includes('--block'), args.includes('--exit')); process.stderr.write(a.err); process.stdout.write(a.out); process.exitCode = a.code; } } catch { /* nothing said: as without it */ }
}
