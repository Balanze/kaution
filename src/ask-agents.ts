// Asking first in any agent: where each keeps hooks that run before a step, and how one is written there. The check itself is the
// same for all (ask-first.ts). An agent either lets a hook ask you, or only lets it stop the step: that is told apart here, as
// "ask" where it can't be done runs the step anyway (Codex) or changes nothing (Droid, Kiro).
// Nothing is written until you turn it on for that agent. Where hooks can be a file or folder of their own, KAUTION adds only that.
// Where all hooks share one file, only KAUTION's own entry is put in and taken out, and a file that can't be read whole is left alone.
// Read December 2026: docs.github.com/en/copilot/reference/hooks-configuration, cursor.com/docs/hooks, antigravity.google/docs/hooks,
// qwen-code docs/users/features/hooks.md, learn.chatgpt.com/docs/hooks, gemini-cli docs/hooks, docs.factory.com/harness/hooks,
// docs.x.ai/build/features/hooks, kiro.dev/docs/hooks, docs.devin.ai/cli/extensibility/hooks.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { remove } from './disk.ts';
import { factoryHome, kiroHome } from './agent-homes.ts';
import { askDir, askOff, askOn, askState, PROGRAM } from './ask-hook.ts';
import type { Places } from './inventory.ts';
import { launch, nodePath } from './launch.ts';

export type State = 'off' | 'on' | 'old' | 'other'; // old: ours, from another version or place. other: something there that is not ours, or can't be read
export type Can = 'ask' | 'block';
type Doc = Record<string, any>;
// own: a file or folder of ours. shared: the agent's one hooks file. list: where in it the entries are, made if asked for
type Spec = { id: string; name: string; can: Can; ids: string[]; note?: string; shell?: 'both';
  own?: (p: Places) => { at: string; files: (h: Hook) => Record<string, Doc> };
  shared?: (p: Places) => { file: string; clash?: () => string | null; put: (d: Doc, h: Hook) => void; drop: (d: Doc) => void } };
type Hook = { line: string; bash: string; powershell: string };
export type AskAgent = { id: string; name: string; can: Can; state: State; file: string; shared: boolean; note: string | null };

const MARK = '--kaution-ask', NAME = 'kaution-ask', SAYS = 'KAUTION looks at a step before it runs. Turn it off with: kaution ask-first off';
const POST = '(create|add|send|post|publish|reply|comment|submit|merge|push|upload|share|forward|delete|destroy|drop|install|sql|query)';
const obj = (v: any): v is Doc => !!v && typeof v === 'object' && !Array.isArray(v), ours = (v: unknown) => JSON.stringify(v)?.includes(MARK) ?? false;
const grouped = (matcher: string, h: Hook, timeout = 10) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: h.line, timeout }] });
// One event's list inside a file. Only our entries are ever taken out; what was empty before us goes too
const inList = (at: (d: Doc, make: boolean) => Doc | null, event: string, entry: (h: Hook) => Doc) => ({
  put: (d: Doc, h: Hook) => { const o = at(d, true)!; o[event] = [...(Array.isArray(o[event]) ? o[event] : []), entry(h)]; },
  drop: (d: Doc) => {
    const o = at(d, false), was = o?.[event]; if (!o || !Array.isArray(was) || !ours(was)) return;
    // a group may hold a hook of yours beside ours: only ours goes
    const left = was.flatMap((x: any) => !ours(x) ? [x] : Array.isArray(x.hooks) && x.hooks.some((y: any) => !ours(y)) ? [{ ...x, hooks: x.hooks.filter((y: any) => !ours(y)) }] : []);
    if (left.length) o[event] = left; else delete o[event]; if (o === d.hooks && !Object.keys(o).length) delete d.hooks;
  } });
const under = (d: Doc, make: boolean) => obj(d.hooks) ? d.hooks : make ? d.hooks = {} : null, top = (d: Doc) => d;

const SPECS: Spec[] = [
  { id: 'copilot', name: 'Copilot', can: 'ask', ids: ['copilot'], shell: 'both', note: 'In the CLI, the app and VS Code. Where nobody is there to answer, as in autopilot, Copilot refuses the step.',
    own: p => ({ at: join(p.copilot, 'hooks', `${NAME}.json`), files: h => ({ '': { version: 1, hooks: { preToolUse: [{ type: 'command', bash: h.bash, powershell: h.powershell, matcher: `bash|powershell|edit|create|str_replace_editor|apply_patch|.*${POST}.*`, timeoutSec: 10 }] } } }) }) },
  { id: 'cursor', name: 'Cursor', can: 'ask', ids: ['cursor', 'cursor-agent'], note: 'Before commands and connector calls. Cursor can’t ask before a file edit.',
    shared: p => { const a = inList(under, 'beforeShellExecution', h => ({ command: h.line, timeout: 10 })), b = inList(under, 'beforeMCPExecution', h => ({ command: h.line, timeout: 10 }));
      return { file: join(p.home, '.cursor', 'hooks.json'), put: (d, h) => { d.version ??= 1; a.put(d, h); b.put(d, h); }, drop: d => { a.drop(d); b.drop(d); } }; } },
  { id: 'antigravity', name: 'Antigravity', can: 'ask', ids: ['antigravity'], note: 'Some people report that its desktop app does not run hooks. Try it once with a harmless test before you rely on it.',
    shared: p => ({ file: join(p.gemini, 'config', 'hooks.json'), put: (d, h) => { d[NAME] = { PreToolUse: [grouped('run_command|write_file|edit_file|write_to_file|replace_file_content|call_mcp_tool|mcp_.*', h)] }; }, drop: d => { if (ours(d[NAME])) delete d[NAME]; } }) },
  { id: 'qwen', name: 'Qwen Code', can: 'ask', ids: ['qwen'], note: 'Where nobody is there to answer, Qwen Code refuses the step.',
    own: p => ({ at: join(p.home, '.qwen', 'extensions', NAME), files: h => ({ 'qwen-extension.json': { name: NAME, version: '1.0.0', description: SAYS, hooks: { PreToolUse: [grouped(`^(run_shell_command|monitor|edit|write_file|mcp__.*${POST}.*)$`, h)] } } }) }) },
  { id: 'codex', name: 'Codex', can: 'block', ids: ['codex'], note: 'Codex runs a new hook only after you allow it: type /hooks in Codex and trust the one from KAUTION.',
    shared: p => ({ file: join(p.codex, 'hooks.json'), ...inList(under, 'PreToolUse', h => grouped(`^(Bash|apply_patch|mcp__.*${POST}.*)$`, h)) }) },
  { id: 'gemini', name: 'Gemini CLI', can: 'block', ids: ['gemini'],
    own: p => ({ at: join(p.gemini, 'extensions', NAME), files: h => ({ 'gemini-extension.json': { name: NAME, version: '1.0.0', description: SAYS }, 'hooks/hooks.json': { hooks: { BeforeTool: [grouped('run_shell_command|write_file|replace|mcp_.*', h, 10_000)] } } }) }) }, // its times are in milliseconds
  { id: 'droid', name: 'Droid', can: 'block', ids: ['droid'],
    shared: p => { const dir = factoryHome(p), file = join(dir, 'hooks.json'), has = (f: string) => existsSync(join(dir, f));
      // An event in hooks.json replaces the same one in settings.json, and the file itself replaces the older hooks/hooks.json
      return { file, clash: () => { const d = open(file), s = open(join(dir, 'settings.json')); return !has('hooks.json') && has('hooks/hooks.json') ? 'Droid still uses its older hooks/hooks.json, which a new file would switch off. Save any hook once with /hooks in Droid, then try again.' : !d?.doc.PreToolUse && s?.doc.hooks?.PreToolUse ? 'Your Droid settings.json has hooks of its own for this moment, and a hooks.json would switch them off. Move them to hooks.json first.' : null; }, ...inList(top, 'PreToolUse', h => grouped('Execute|Edit|Create|ApplyPatch|mcp__.*', h)) }; } },
  { id: 'grok', name: 'Grok Build', can: 'block', ids: ['grok'],
    own: p => ({ at: join(p.env.GROK_HOME ?? join(p.home, '.grok'), 'hooks', `${NAME}.json`), files: h => ({ '': { hooks: { PreToolUse: [grouped('', h)] } } }) }) },
  { id: 'kiro', name: 'Kiro', can: 'block', ids: ['kiro'], note: 'Only in Kiro’s command line, version 3.4 or newer: its editor has no hooks for every project.',
    own: p => ({ at: join(kiroHome(p), 'hooks', `${NAME}.json`), files: h => ({ '': { version: 'v1', hooks: [{ name: 'KAUTION', description: SAYS, trigger: 'PreToolUse', action: { type: 'command', command: h.line }, timeout: 10 }] } }) }) },
  { id: 'windsurf', name: 'Devin / Windsurf', can: 'block', ids: ['windsurf', 'devin'],
    shared: p => ({ file: join(p.os === 'win32' ? p.env.APPDATA ?? join(p.home, 'AppData', 'Roaming') : p.env.XDG_CONFIG_HOME ?? join(p.home, '.config'), 'devin', 'config.json'), ...inList(under, 'PreToolUse', h => grouped(`exec|edit|write|mcp__.*${POST}.*`, h)) }) },
];

// ---------- How the check is started ----------
// Most agents give one line to a shell, and on Windows it can be cmd, PowerShell or Git Bash. A bare "node" and a path in "…"
// means the same in all three; a full path to node with a space in it does not.
const onPath = (env: Places['env']) => (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean).map(d => join(d, 'node.exe')).find(f => existsSync(f));
const real = (f: string) => { try { return realpathSync(f).toLowerCase(); } catch { return f.toLowerCase(); } };
export const canStart = (p: Places) => p.os !== 'win32' || (f => !!f && [real(process.execPath), real(nodePath())].includes(real(f)))(onPath(p.env));
export function hookFor(p: Places, can: Can): Hook {
  const node = nodePath(), db = launch().env.KAUTION_DB, args = ['--disable-warning=ExperimentalWarning', PROGRAM, ...(db ? [db] : []), MARK, ...(can === 'block' ? ['--block'] : [])];
  const sh = (w: string) => /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`, ps = (w: string) => `'${w.replace(/'/g, "''")}'`, win = (w: string) => /^[\w@%+=:,./-]+$/.test(w) ? w : `"${w}"`, slash = (w: string) => p.os === 'win32' ? w.replace(/\\/g, '/') : w;
  return { line: p.os === 'win32' ? ['node', ...args.map(slash)].map(win).join(' ') : [node, ...args].map(sh).join(' '),
    // Copilot refuses every step when a hook fails. So with KAUTION moved or taken off the computer, these must still end well
    bash: `[ -f ${sh(slash(PROGRAM))} ] && ${[slash(node), ...args.map(slash)].map(sh).join(' ')}; exit 0`,
    powershell: `if ((Test-Path -LiteralPath ${ps(PROGRAM)}) -and (Test-Path -LiteralPath ${ps(node)})) { & ${[node, ...args].map(ps).join(' ')} }; exit 0` };
}

// ---------- Files ----------
// null: not there. bad: there, but not plain JSON, as with comments: written back, those would be lost
function open(file: string): { doc: Doc; text: string; bad?: true } | null {
  let text; try { text = readFileSync(file, 'utf8'); } catch (e: any) { return e.code === 'ENOENT' ? null : { doc: {}, text: '', bad: true }; }
  if (!text.trim()) return { doc: {}, text }; try { const doc = JSON.parse(text.replace(/^\uFEFF/, '')); return obj(doc) ? { doc, text } : { doc: {}, text, bad: true }; } catch { return { doc: {}, text, bad: true }; }
}
// In the file's own style, all at once, and through a link to where it leads
function save(file: string, doc: Doc, was: string) {
  const ind = /\n([ \t]+)"/.exec(was)?.[1] ?? 2, eol = was.includes('\r\n') ? '\r\n' : '\n'; let to = file; try { to = realpathSync(file); } catch { mkdirSync(dirname(file), { recursive: true }); }
  const text = (was.startsWith('\uFEFF') ? '\uFEFF' : '') + JSON.stringify(doc, null, ind).replace(/\n/g, eol) + (!was || /\n$/.test(was) ? eol : ''), part = `${to}.kaution-${process.pid}`; let mode: number | undefined; try { mode = statSync(to).mode; } catch { /* new */ }
  try { writeFileSync(part, text, mode === undefined ? undefined : { mode }); renameSync(part, to); } catch (e) { remove(part); throw e; }
}
const sorted = (v: any): any => Array.isArray(v) ? v.map(sorted).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1) : obj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b), spec = (id: string) => SPECS.find(s => s.id === id);

function stateOf(s: Spec, p: Places): State {
  const h = hookFor(p, s.can);
  if (s.own) {
    const { at, files } = s.own(p), want = Object.entries(files(h)); let st; try { st = lstatSync(at); } catch { return 'off'; }
    const folder = want[0][0] !== ''; if (folder !== st.isDirectory()) return 'other';
    const have = want.map(([f]) => open(join(at, f))); if (!have.some(x => x && (ours(x.doc) || folder && x.doc.name === NAME))) return 'other';
    return want.every(([, d], i) => have[i] && same(have[i]!.doc, d)) ? 'on' : 'old';
  }
  const { file, put, drop } = s.shared!(p), x = open(file); if (!x) return 'off'; if (x.bad) return 'other'; if (!ours(x.doc)) return 'off';
  const now = structuredClone(x.doc); drop(now); put(now, h); return same(sorted(now), sorted(x.doc)) ? 'on' : 'old'; // where in a list it is does not matter
}

// ---------- For the command and the page ----------
const CLAUDE = { id: 'claude-code', name: 'Claude Code', can: 'ask' as const };
// found: the agents on this computer, by id. One that is not listed here is named too, so that nothing is quietly left out
export function askAgents(p: Places, found: { id: string; name: string }[]): { list: AskAgent[]; rest: { id: string; name: string }[] } {
  const ids = new Set(found.map(a => a.id)), list: AskAgent[] = [], known = new Set(['claude-code']);
  if (existsSync(p.claude)) list.push({ ...CLAUDE, state: askState(p.claude), file: askDir(p.claude), shared: false, note: null });
  for (const s of SPECS) { s.ids.forEach(i => known.add(i)); const state = stateOf(s, p); if (s.ids.some(i => ids.has(i)) || state === 'on' || state === 'old') list.push({ id: s.id, name: s.name, can: s.can, state, file: s.own ? s.own(p).at : s.shared!(p).file, shared: !!s.shared, note: s.note ?? null }); }
  return { list, rest: found.filter(a => !known.has(a.id)).map(({ id, name }) => ({ id, name })) };
}
export function turnAsk(p: Places, id: string, on: boolean): void {
  if (id === 'claude-code') { if (on && !existsSync(p.claude)) throw new Error('Claude Code was not found on this computer.'); return (on ? askOn : askOff)(p.claude); }
  const s = spec(id); if (!s) throw new Error(`KAUTION can’t set up “${id}” by itself. See: kaution ask-first setup`);
  const st = stateOf(s, p), h = hookFor(p, s.can), where = s.own ? s.own(p).at : s.shared!(p).file;
  if (st === 'other') throw new Error(s.own ? `${where} is not KAUTION’s, so it was left alone.` : `${where} has comments or can’t be read, so it was left alone. To add the hook yourself: kaution ask-first setup`);
  if (on && !s.shell && !canStart(p)) throw new Error(`${s.name} starts hooks with “node”, and the Node that runs KAUTION is not the one on your PATH. Put ${dirname(nodePath())} on your PATH first.`);
  if (s.own) {
    if (!on) { remove(where); return; }
    for (const [f, d] of Object.entries(s.own(p).files(h))) { const file = join(where, f); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(d, null, 2) + '\n'); } return;
  }
  const { file, put, drop, clash } = s.shared!(p), no = on && clash?.(); if (no) throw new Error(no);
  const x = open(file); if (!x && !on) return; const doc = x?.doc ?? {}; drop(doc); if (on) put(doc, h);
  // Only what a file of ours alone would have is left: it goes
  if (!on && !Object.keys(doc).some(k => k !== 'version')) { if (!lstatSync(file).isSymbolicLink()) { remove(file); return; } }
  save(file, doc, x?.text ?? '');
}

// For an agent that is not listed: what to paste into its chat. The check knows a step by its shape, so the agent only has to run it
export function askSetup(p: Places): string {
  const ask = hookFor(p, 'ask').line, block = hookFor(p, 'block').line + ' --exit';
  return `Add a hook to your own settings, for every project (user level), that runs before each tool call: commands, file edits and connector (MCP) calls.\n\nCommand to run: ${ask}\nTimeout: 10 seconds\n\nIt reads the tool call as JSON on stdin (the tool's name and its input). Usually it prints nothing: then go on as you would without it. When a step looks dangerous it prints {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"…"}} and exits with 0, and you must stop and ask me, showing the reason.\n\nIf your hooks can't ask, only stop a step, use this command instead. It exits with 2 and gives the reason on stderr when a step must not run: ${block}\n\nUse the settings file and format your own documentation gives for hooks, and keep every hook that is already there. If you have no hooks that run before a tool call, change nothing and tell me so. Show me the change before you save it, then tell me whether I need to restart you.`;
}
