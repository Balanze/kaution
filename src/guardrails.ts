// The limits each agent was given in its own settings: what it may do without asking, what it may never do, hooks that
// check its steps. Only read. Then what to add: suggestions from your access reviews and from best practice, for the agents
// found on this computer. They are text to copy: KAUTION never changes an agent's config.
import { fileText } from './disk.ts';
import { join } from 'node:path';
import type { Db } from './db.ts';
import { GLOBAL } from './context.ts';
import { slash, type Item, type State, type Action } from './access.ts';
import { samePath, under } from './paths.ts';
import { redact } from './detect.ts';
import { editorUserDir, VSCODE_BUILDS } from './platform.ts';
import { type Places, placesOf } from './inventory.ts';
import type { Hook } from './hooks.ts';
import { read as readAny, settingsOf } from './newcomers.ts';
import { COWORK } from './sources/others.ts';

const raw = fileText;
export const json = (f: string) => { const t = raw(f); if (t == null) return null; try { return JSON.parse(t.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? '').replace(/,(\s*[}\]])/g, '$1')); } catch { return null; } };
const list = (v: unknown) => Array.isArray(v) ? v.map(x => redact(String(x))).slice(0, 200) : [];

const BYPASS_OFF = 'Bypass mode is turned off', YOLO_OFF = 'YOLO mode is turned off';
export const SKIPS = /^(?:yolo|yolo_?mode|auto_?approve(?:_?all)?|auto_?accept(?:_?all)?|skip_?permissions|bypass_?permissions|dangerously_?skip_?permissions)$/i;
export type Guard = { agent: string; scope: string; file: string; mode: string | null; open: boolean; allow: string[]; deny: string[]; ask: string[]; hooks: string[]; sandbox: string | null; notes: string[] };

export function guardrails(db: Db, p: Places = placesOf()): { guards: Guard[] } {
  const out: Guard[] = [];
  const claude = (file: string, scope: string) => {
    const j = json(file); if (!j) return;
    const per = j.permissions ?? {}, mode = per.defaultMode ?? null;
    out.push({ agent: 'claude-code', scope, file, mode, open: mode === 'bypassPermissions', allow: list(per.allow), deny: list(per.deny), ask: list(per.ask),
      hooks: Object.keys(j.hooks ?? {}), sandbox: j.sandbox?.enabled === true ? 'on' : j.sandbox?.enabled === false ? 'off' : null,
      notes: [per.disableBypassPermissionsMode === 'disable' ? BYPASS_OFF : '', j.enableAllProjectMcpServers ? 'Every project MCP server is allowed without asking' : ''].filter(Boolean) });
  };
  claude(join(p.claude, 'settings.json'), 'global');
  claude(join(p.claude, 'settings.local.json'), 'global');
  const projects = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path);
  for (const path of projects) { claude(join(path, '.claude', 'settings.json'), path); claude(join(path, '.claude', 'settings.local.json'), path); }
  const toml = raw(join(p.codex, 'config.toml'));
  if (toml) {
    const top = toml.split(/^\s*\[/m)[0], get = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*["']?([^"'\\n#]+)`, 'm').exec(top)?.[1]?.trim() ?? null;
    const approval = get('approval_policy'), sandbox = get('sandbox_mode');
    out.push({ agent: 'codex', scope: 'global', file: join(p.codex, 'config.toml'), mode: approval, open: approval === 'never' && sandbox === 'danger-full-access',
      allow: [], deny: [], ask: [], hooks: /^\s*\[hooks/m.test(toml) ? ['hooks'] : [], sandbox, notes: [] });
  }
  for (const b of VSCODE_BUILDS) {
    const file = join(editorUserDir(b, p.os, p.home, p.env), 'settings.json'), j = json(file); if (!j) continue;
    const auto = Object.entries(j).filter(([k]) => /autoApprove|autoRun|yolo/i.test(k));
    if (!auto.length) continue;
    const on = auto.some(([, v]) => v === true || (v && typeof v === 'object' && Object.values(v).some(x => x === true)));
    out.push({ agent: 'copilot', scope: 'global', file, mode: on ? 'auto-approve on' : 'asks first', open: auto.some(([k, v]) => /global\.autoApprove|chat\.tools\.autoApprove$/i.test(k) && v === true),
      allow: auto.flatMap(([k, v]) => v && typeof v === 'object' ? Object.entries(v).filter(([, x]) => x === true).map(([c]) => `${k}: ${redact(c)}`) : v === true ? [k] : []),
      deny: auto.flatMap(([k, v]) => v && typeof v === 'object' ? Object.entries(v).filter(([, x]) => x === false).map(([c]) => `${k}: ${redact(c)}`) : []), ask: [], hooks: [], sandbox: null, notes: [] });
  }
  const g = json(join(p.gemini, 'settings.json'));
  if (g) out.push({ agent: 'gemini', scope: 'global', file: join(p.gemini, 'settings.json'), mode: g.autoAccept || g.tools?.autoAccept ? 'auto-accept' : 'asks first', open: !!(g.autoAccept || g.tools?.autoAccept),
    allow: list(g.tools?.allowed ?? g.allowedTools), deny: list(g.tools?.exclude ?? g.excludeTools), ask: [], hooks: Object.keys(g.hooks ?? {}), sandbox: g.tools?.sandbox ?? g.sandbox ?? null, notes: g.security?.disableYoloMode === true ? [YOLO_OFF] : [] });
  // every other agent, listed or new: allow and deny lists, and a switch that skips every question, in the spellings agents share
  const paths = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path as string).filter(x => !samePath(x, p.home));
  for (const s of settingsOf(p, paths)) {
    const toml = /\.toml$/i.test(s.file), t = toml ? raw(s.file) ?? '' : '', j = toml ? {} : readAny(s.file); if (!j || typeof j !== 'object') continue;
    const per = j.permissions && typeof j.permissions === 'object' ? j.permissions : j.tools && typeof j.tools === 'object' ? j.tools : {}, flags = [...Object.entries(j), ...Object.entries(per)];
    const open = flags.some(([k, v]) => SKIPS.test(k) && v === true) || new RegExp(`^\\s*${SKIPS.source.slice(1, -1)}\\s*=\\s*true`, 'im').test(t);
    const allow = list(per.allow ?? per.allowed ?? j.allowedTools), deny = list(per.deny ?? per.exclude ?? per.denied ?? j.excludeTools), ask = list(per.ask);
    if (open || allow.length || deny.length || ask.length) out.push({ agent: s.agent, scope: s.scope, file: s.file, mode: open ? 'approves everything' : null, open, allow, deny, ask, hooks: [], sandbox: null, notes: [] });
  }
  return { guards: out };
}

// ---------- What to add ----------

// The guidance behind each suggestion, checked on the publishers' own sites in December 2026. Which suggestion goes with
// which document is KAUTION's reading of it, not a quote. ASI05's own page was not confirmed, so it has no link.
export const REFS: Record<string, { name: string; url: string | null }> = {
  LLM02: { name: 'OWASP LLM02:2025 Sensitive Information Disclosure', url: 'https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/' },
  LLM06: { name: 'OWASP LLM06:2025 Excessive Agency', url: 'https://genai.owasp.org/llmrisk/llm062025-excessive-agency/' },
  ASI02: { name: 'OWASP Agentic ASI02 Tool Misuse and Exploitation', url: 'https://genai.owasp.org/agentic-applications-2026/asi02-tool-misuse-and-exploitation/' },
  ASI03: { name: 'OWASP Agentic ASI03 Identity and Privilege Abuse', url: 'https://genai.owasp.org/agentic-applications-2026/asi03-identity-and-privilege-abuse/' },
  ASI05: { name: 'OWASP Agentic ASI05 Unexpected Code Execution', url: null },
  ASI06: { name: 'OWASP Agentic ASI06 Memory and Context Poisoning', url: 'https://genai.owasp.org/agentic-applications-2026/asi06-memory-context-poisoning/' },
  NIST: { name: 'NIST AI 600-1, Generative AI Profile', url: 'https://doi.org/10.6028/NIST.AI.600-1' },
};
export const PRACTICES: Record<string, string> = {
  least: 'Least privilege: an agent gets only the files and tools its task needs',
  approve: 'Human approval: a person confirms high-impact or irreversible actions first',
  memory: 'Protect instructions and memory: changes that steer later sessions are reviewed',
  boundary: 'Check at the tool boundary: each call is checked by a policy the agent can’t change',
  contain: 'Contain exposure: assume a secret an agent read is exposed',
  audit: 'Audit trail: record what was accessed, and by which program, and review it',
};

// rules: the paths a rule-based one covers; missing: those not in your settings yet. inPlace: where it is already set.
export type Suggestion = { id: string; best: boolean; title: string; why: string; where: string; lang: 'json' | 'toml' | 'text' | 'powershell'; code: string; practice: string; refs: string[]; rules?: string[]; missing?: string[]; inPlace?: string };

// The limits set now that a suggestion is checked against: Claude Code settings and Codex config from the versions KAUTION
// keeps, VS Code's and Gemini's from the settings just read. A project's own only count in that project.
export type Limits = { rules: { rule: string; list: 'deny' | 'ask'; file: string; project: string }[]; hooks: { command: string; file: string; project: string }[]; codex: { text: string; file: string; project: string }[]; guards: Guard[] };
// hooks: those from plugins and your admin, which the kept versions don't have
export function limitsOf(db: Db, guards: Guard[] = [], hooks: Hook[] = []): Limits {
  const out: Limits = { rules: [], hooks: [], codex: [], guards };
  for (const h of hooks) if (h.agent === 'claude-code' && h.source !== 'settings') for (const r of h.runs) if (coversShell(r.matcher)) out.hooks.push({ command: r.command, file: h.file, project: h.scope === 'global' ? GLOBAL : h.scope });
  for (const f of db.prepare("SELECT project_path project, path file, kind, content FROM context_versions v WHERE kind IN ('hooks', 'codex_config') AND content IS NOT NULL AND ts=(SELECT max(ts) FROM context_versions w WHERE w.path=v.path)").all() as any[]) {
    if (f.kind === 'codex_config') { out.codex.push({ text: f.content, file: f.file, project: f.project }); continue; }
    let j: any; try { j = JSON.parse(f.content); } catch { continue; }
    for (const l of ['deny', 'ask'] as const) for (const rule of Array.isArray(j?.permissions?.[l]) ? j.permissions[l] : []) if (typeof rule === 'string') out.rules.push({ rule, list: l, file: f.file, project: f.project });
    const pre = (j?.hooks ?? (j?.PreToolUse ? j : {})).PreToolUse; // a file with only hooks is kept without the outer name
    for (const m of Array.isArray(pre) ? pre : []) if (coversShell(m?.matcher)) for (const h of Array.isArray(m?.hooks) ? m.hooks : []) if (h?.command) out.hooks.push({ command: String(h.command), file: f.file, project: f.project });
  }
  return out;
}
const coversShell = (m: unknown) => { if (!m || m === '*') return true; try { return new RegExp(`^(?:${m})$`).test('Bash'); } catch { return false; } };
const mine = <T extends { project: string }>(l: T[], project: string | null) => l.filter(x => x.project === GLOBAL || (!!project && samePath(x.project, project)));

// Folders where every file is a secret or steers an agent: the rule covers the whole folder.
const FOLDERS = /^(\.ssh|\.aws|\.azure|\.config\/gcloud|AppData\/Roaming\/gcloud|\.kube|\.claude\/(?:hooks|rules|skills|agents|commands|output-styles|agent-memory)|\.codex\/memories|\.git\/hooks|\.husky|\.cursor\/rules|\.windsurf\/rules|\.github\/(?:hooks|instructions|agents|skills|prompts))\//i;
const HOME_ONLY = /^(\.ssh|\.aws|\.azure|\.config\/gcloud|AppData\/Roaming\/gcloud|\.kube|\.docker|\.codex\/(?:auth\.json|memories)|\.gemini\/(?:oauth_creds|google_accounts)|\.git-credentials|\.netrc|\.pypirc|\.claude\/\.credentials\.json|\.claude\.json)/i; // never in a project
const HOME = /(?:^|[\s'"=(])(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)\/([^\s'"]*)$/i;

// The paths a rule needs to cover what was touched, as Claude Code writes them: ~/ is your home folder, **/ is anywhere in
// the project you work in, // is a full path.
export function rulePaths({ target, matched, project, action }: Pick<Item, 'target' | 'matched' | 'project'> & { action?: Action }, home: string): string[] {
  const t = slash(target), at = Math.max(0, t.toLowerCase().lastIndexOf(matched.toLowerCase())), before = t.slice(0, at);
  const tail = action === 'run' ? t.slice(at).split(/[\s'"\x60;|&()<>]/)[0] : t.slice(at);
  if (/^\.claude\/projects\/[^/]+\/memory\//i.test(tail)) return ['~/.claude/projects/*/memory/**'];
  const inProject = !!project && !samePath(project, home) && under(target, project), full = action !== 'run' && /^([a-z]:)?\//i.test(t);
  const inHome = full && !inProject && under(target, home), token = HOME.exec(before)?.[1];
  let base = '**/';
  if (HOME_ONLY.test(tail)) base = '~/';
  else if (token !== undefined) base = '~/' + token;
  else if (inHome) base = '~/' + before.slice(slash(home).replace(/\/+$/, '').length + 1);
  else if (full && !inProject) base = '//' + before.replace(/^([a-z]):/i, (_, d) => d.toLowerCase()).replace(/^\//, '');
  if (/^\.env\b/i.test(tail)) return [base + '.env', base + '.env.*'];
  const ext = /^[^/]*\.(pem|key|pfx|p12)$/i.exec(tail)?.[1], folder = FOLDERS.exec(tail)?.[1];
  return [base + (ext ? '*.' + ext.toLowerCase() : folder ? folder + '/**' : tail)];
}

const show = (o: unknown) => JSON.stringify(o, null, 2);
const inFile = (r: string) => r.replace(/^[A-Za-z]+\((.*)\)$/, '$1');
// Codex and VS Code spell the same paths their own way
const forCodex = (r: string) => { const p = inFile(r).replace(/\/\*\*$/, ''); return p.startsWith('//') ? (/^\/\/[a-z]\//.test(p) ? `${p[2].toUpperCase()}:/${p.slice(4)}` : p.slice(1)) : p; };
const forVsCode = (r: string) => '**/' + inFile(r).replace(/^(~\/|\/\/|\*\*\/)/, '');
function codexProfile(rules: string[]): string {
  const paths = [...new Set(rules.map(forCodex))], anywhere = paths.filter(p => p.startsWith('**/')), full = paths.filter(p => !p.startsWith('**/')), line = (p: string) => `"${p}" = "deny"`;
  return ['default_permissions = "guarded"', '', '[permissions.guarded]', 'extends = ":workspace"', '', '[permissions.guarded.filesystem]', 'glob_scan_max_depth = 4', ...full.map(line),
    ...(anywhere.length ? ['', '[permissions.guarded.filesystem.":workspace_roots"]', ...anywhere.map(line)] : [])].join('\n');
}
// What the profile in use denies. Codex ignores profiles while sandbox_mode is set.
function codexDenied(text: string): Set<string> {
  const out = new Set<string>(), name = /^default_permissions\s*=\s*"([^"]+)"/m.exec(text)?.[1];
  if (!name || /^\s*sandbox_mode\s*=/m.test(text)) return out;
  let section = '';
  for (const l of text.split('\n')) {
    const h = /^\s*\[(.+)\]\s*$/.exec(l); if (h) { section = h[1]; continue; }
    const m = /^\s*(?:"([^"]*)"|'([^']*)')\s*=\s*"deny"/.exec(l);
    if (m && section.startsWith(`permissions.${name}.filesystem`)) out.add(slash(m[1] ?? m[2]));
  }
  return out;
}
// The snippet for a rule-based one, so rules from many items make one snippet
const SNIPPET: Record<string, (rules: string[]) => string> = {
  'claude-deny-read': r => show({ permissions: { deny: r } }), 'claude-ask-edit': r => show({ permissions: { ask: r } }), 'codex-deny': codexProfile,
  'copilot-ask-edit': r => show({ 'chat.tools.edits.autoApprove': Object.fromEntries(r.map(x => [forVsCode(x), false])) }),
};
const snippet = (s: Suggestion) => SNIPPET[s.id](s.id === 'codex-deny' || !s.missing?.length ? s.rules! : s.missing); // a Codex profile is pasted whole

const homely = (p: string, home: string) => under(p, home) ? '~' + slash(p).slice(slash(home).replace(/\/+$/, '').length) : p;
type Where = { home: string; device: string; os?: NodeJS.Platform };
type Rules = Omit<Suggestion, 'code' | 'missing' | 'inPlace' | 'lang' | 'rules'> & { rules: string[] };
function ruleBased(s: Rules, l: Limits, project: string | null, home: string): Suggestion {
  const set = mine(l.rules, project), denied = s.id === 'codex-deny' ? mine(l.codex, project).map(c => ({ at: c.file, has: codexDenied(c.text) })) : [];
  const vscode = l.guards.filter(g => g.agent === 'copilot'), tool = s.id === 'claude-ask-edit' ? 'Edit' : 'Read';
  const there = (r: string): string | null => {
    if (s.id === 'codex-deny') return denied.find(d => d.has.has(forCodex(r)))?.at ?? null;
    if (s.id === 'copilot-ask-edit') return vscode.find(g => g.deny.includes(`chat.tools.edits.autoApprove: ${forVsCode(r)}`))?.file ?? null;
    // the same rule, another spelling of it (a bare name matches in any folder), or one for every file
    const p = inFile(r), same = [p, p.replace(/\/\*\*$/, ''), ...(p.startsWith('**/') ? ['//' + p, '**', ...(p.indexOf('/', 3) < 0 ? [p.slice(3)] : [])] : [])];
    const covers = (rule: string, t: string) => rule === t || same.some(x => rule === `${t}(${x})`);
    return set.find(x => (tool === 'Edit' && covers(x.rule, 'Edit')) || (x.list === 'deny' && covers(x.rule, 'Read')))?.file ?? null; // Claude can't edit what it may not read
  };
  const found = s.rules.map(there), missing = s.rules.filter((_, i) => !found[i]), out: Suggestion = { ...s, lang: s.id === 'codex-deny' ? 'toml' : 'json', code: '', missing };
  if (!missing.length) out.inPlace = `Set in ${homely(found[0]!, home)}`;
  out.code = snippet(out);
  return out;
}

// --- each suggestion, written once and used for reviews and best practice alike
const USER = '~/.claude/settings.json, for every project';
const DENY = { id: 'claude-deny-read', where: USER, practice: 'least', refs: ['LLM02', 'ASI03', 'LLM06'],
  why: 'A deny rule stops Claude’s file tools from reading it, and wins over any allow rule. It also covers shell commands Claude Code recognises, such as cat, but not a script or a wide search that opens the file.' };
const ASK_EDIT = { id: 'claude-ask-edit', where: USER, why: 'An ask rule makes Claude show you the change first in every built-in tool that edits files, even when edits are allowed. Use deny instead to block it.' };
const CODEX_DENY = { id: 'codex-deny', where: '~/.codex/config.toml', practice: 'least', refs: ['LLM02', 'ASI03', 'LLM06'],
  why: 'A permission profile (beta in Codex) stops the commands Codex runs from reading these files. Remove sandbox_mode and [sandbox_workspace_write] first: while they are set, Codex ignores profiles. To have it ask before every edit too, extend ":read-only" instead.' };
const VSCODE_ASK = { id: 'copilot-ask-edit', where: 'VS Code settings.json', why: 'VS Code asks you before Copilot edits a file matching one of these, even when other edits are approved automatically. It covers VS Code only, not the Copilot CLI or app, and it covers edits, not reads.' };

function hook(l: Limits, project: string | null, home: string, best: boolean): Suggestion {
  const h = mine(l.hooks, project)[0];
  return { id: 'claude-hook', best, title: 'Check shell commands with a PreToolUse hook', lang: 'json', practice: 'boundary', refs: ['ASI02', 'ASI05', 'LLM06'], where: '~/.claude/settings.json, with your script saved outside any project',
    why: 'Read and Edit rules can’t see what a script or an unusual command opens. A hook gets each command before it runs and can block it or make Claude ask. Save your script first and put its path here: if the file is missing, Python’s error can block every command.',
    code: show({ hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: 'python3 /path/to/your-check.py' }] }] } }),
    ...(h ? { inPlace: `A hook already runs ${h.command.slice(0, 80)} (${homely(h.file, home)}). Check that it covers this.` } : {}) };
}
function keyring(l: Limits, best: boolean): Suggestion {
  const c = l.codex.find(c => c.project === GLOBAL && /^cli_auth_credentials_store\s*=\s*"keyring"/m.test(c.text));
  return { id: 'codex-keyring', best, title: 'Keep the Codex login out of a plain file', lang: 'toml', practice: 'least', refs: ['ASI03', 'LLM02'], where: '~/.codex/config.toml, then sign in again with codex login',
    why: 'The login then lives in the system’s own keychain instead of ~/.codex/auth.json, where any command could read it.', code: 'cli_auth_credentials_store = "keyring"', ...(c ? { inPlace: 'Set in your Codex config' } : {}) };
}
const approve = (agent: string, why: string, best = true): Suggestion => ({ id: 'approve', best, title: 'Keep the agent asking before edits and commands', lang: 'text', practice: 'approve', refs: ['ASI03', 'LLM06'],
  where: agent === 'copilot' ? 'VS Code chat, and the Copilot CLI and app' : 'The agent’s own settings', why: `${why} When it asks for approval, allow once rather than always, and leave modes that skip approval off.`, code: 'Allow once, not always, for edits and terminal commands.' });
const NO_RULE = 'KAUTION knows of no rule in this agent for a single file.';

const QUOTED = /'(?:[^']|'')*'/g, auditing = (folders: string[]) => `.\\windows\\enable-audit.ps1${folders.length ? ' -ProjectPaths ' + folders.join(', ') : ''}\n.\\windows\\query-audit.ps1 -Hours 24`;
// What would have stopped this access, or made the agent ask you first, best fit first.
export function suggestionsFor(i: Pick<Item, 'tier' | 'action' | 'agent' | 'target' | 'matched' | 'project' | 'via'> & { count?: number; declined?: number; blocked?: number }, l: Limits, at: Where): Suggestion[] {
  const { home, device, os = process.platform } = at, out: Suggestion[] = [], paths = rulePaths(i, home), secret = i.tier === 'secret', steer = i.tier === 'steer';
  const change = { practice: steer ? 'memory' : 'approve', refs: steer ? ['ASI06', 'ASI03', 'LLM06'] : secret ? ['ASI03', 'LLM02'] : ['ASI05', 'ASI03', 'LLM06'] };
  const rules = (tool: string) => paths.map(p => `${tool}(${p})`);
  if (i.via === COWORK) out.push(approve(i.agent, 'KAUTION knows of no rule in Cowork for a single file.'));
  else if (i.agent === 'claude-code') {
    if (i.action === 'write') out.push(ruleBased({ ...ASK_EDIT, ...change, best: true, title: `Make Claude ask before it ${secret ? 'writes' : 'changes'} it`, rules: rules('Edit') }, l, i.project, home));
    if (secret && i.action !== 'write') out.push(ruleBased({ ...DENY, best: i.action === 'read', title: 'Block Claude from reading it', rules: rules('Read') }, l, i.project, home));
    if (i.action === 'run') out.unshift(hook(l, i.project, home, true));
  } else if (i.agent === 'codex') {
    if (secret && /\.codex\/auth\.json/i.test(slash(i.target))) out.push(keyring(l, true));
    if (secret) out.push(ruleBased({ ...CODEX_DENY, best: !out.length, title: 'Block Codex from reading it', rules: rules('Read') }, l, i.project, home),
      { id: 'codex-move', best: false, title: 'Keep secrets out of the folders Codex works in', lang: 'text', practice: 'least', refs: ['LLM02', 'ASI03'], where: 'Your project',
        why: 'A secret that isn’t in the project can’t be read by accident. Load it from your system’s secret store, or a file outside the project, when the app starts.', code: 'Move the value out of the project folder.' });
    else {
      const c = mine(l.codex, i.project).find(c => /^sandbox_mode\s*=\s*"read-only"/m.test(c.text) || /^default_permissions\s*=\s*":read-only"/m.test(c.text));
      out.push({ id: 'codex-readonly', best: true, title: 'Make Codex ask before every edit', lang: 'toml', ...change, where: 'The project’s .codex/config.toml, or ~/.codex/config.toml for every project',
        why: 'In the read-only sandbox, and with approval_policy not set to "never", Codex asks you before any change, so its config or instructions can’t change unseen. It asks for every other edit too. While sandbox_mode is set, Codex ignores permission profiles, so use one or the other.',
        code: 'sandbox_mode = "read-only"', ...(c ? { inPlace: `Set in ${homely(c.file, home)}` } : {}) });
    }
  } else if (i.agent === 'copilot') {
    if (i.action === 'write') out.push(ruleBased({ ...VSCODE_ASK, ...change, best: true, title: 'Make VS Code ask before Copilot edits it', rules: rules('Edit') }, l, i.project, home));
    out.push(approve('copilot', i.action === 'write' ? 'This covers the Copilot CLI and app, where KAUTION knows of no rule for a single file.' : 'KAUTION knows of no Copilot rule that stops it reading, or running a command on, a single file.', i.action !== 'write'));
  } else out.push(approve(i.agent, NO_RULE));

  if (secret && i.action !== 'write' && !(i.count && (i.declined ?? 0) + (i.blocked ?? 0) >= i.count)) // not when every try was refused
    out.push({ id: 'rotate', best: false, title: 'Rotate the secret', lang: 'text', practice: 'contain', refs: ['LLM02'], where: 'Wherever the key or token was issued',
      why: 'Once an agent has read a key it can be in its log, in a summary, or with the model’s provider. Replacing it is the only way to be sure the old one is useless.', code: 'Create a new key, update where it is used, then revoke the old one.' });
  if (secret && device === 'PC') out.push({ id: 'os-audit', best: false, title: 'Record every read with Windows file auditing', lang: 'powershell', practice: 'audit', refs: ['NIST'], where: 'An elevated PowerShell, in your agent-watch folder',
    why: 'An agent’s log misses a script that opens the file itself. Windows can record each read by any program: agent-watch’s enable-audit.ps1 turns that on for these files, and query-audit.ps1 shows what read them.',
    code: auditing(i.project && /^[a-z]:/i.test(i.project) ? [`'${i.project.replace(/'/g, "''")}'`] : []) });
  else if (secret && os === 'linux') {
    const abs = paths[0].startsWith('~/') ? slash(home).replace(/\/+$/, '') + paths[0].slice(1) : paths[0].startsWith('//') ? paths[0].slice(1) : `${slash(i.project ?? '.')}/${paths[0].slice(3)}`;
    const path = i.action !== 'run' && i.target.startsWith('/') ? i.target : abs.replace(/\/\*\*$/, '');
    if (!/[\s*]/.test(path)) out.push({ id: 'os-audit', best: false, title: 'Record every read with auditd', lang: 'text', practice: 'audit', refs: ['NIST'], where: '/etc/audit/rules.d/agents.rules',
      why: 'An agent’s log misses a script that opens the file itself. An auditd watch records each read by any program.', code: `-w ${path} -p rwa -k agent-secret` });
  }
  if (!secret && i.action === 'write' && i.project && under(i.target, i.project))
    out.push({ id: 'git', best: false, title: 'Keep it in git and review changes', lang: 'text', practice: 'audit', refs: steer ? ['ASI06', 'NIST'] : ['NIST'], where: 'The project’s repository',
      why: 'Once the file is committed, any change an agent makes shows in git diff and in review, and can be put back.', code: `git diff -- "${slash(i.target).slice(slash(i.project).replace(/\/+$/, '').length + 1)}"` });
  return out;
}

// Good settings for an agent whatever it has done, from the same practices. Only for agents KAUTION knows the settings of;
// any other gets the one thing that holds for all.
function bestPractice(agent: string, places: string[], l: Limits, home: string): Suggestion[] {
  const read = (...p: string[]) => p.map(x => `Read(${x})`), edit = (...p: string[]) => p.map(x => `Edit(${x})`), secrets = ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '~/.ssh/**', '~/.aws/**'];
  const g = l.guards.filter(x => x.agent === agent), rule = (s: Rules) => ruleBased(s, l, null, home);
  if (agent === 'claude-code') {
    const off = g.find(x => x.scope === 'global' && x.notes.includes(BYPASS_OFF));
    return [rule({ ...DENY, best: false, title: 'Block Claude from reading common secrets', rules: read(...secrets) }),
      rule({ ...ASK_EDIT, best: false, title: 'Make Claude ask before it changes its settings and instructions', practice: 'memory', refs: ['ASI06', 'ASI03'], rules: edit('~/.claude/settings.json', '**/.claude/settings.json', '**/.mcp.json', '**/CLAUDE.md') }),
      { id: 'claude-no-bypass', best: false, title: 'Turn off the mode that skips every question', lang: 'json', practice: 'approve', refs: ['ASI03', 'LLM06'], where: USER, why: 'With bypass mode off, no session can run without your permission rules and questions.',
        code: show({ permissions: { disableBypassPermissionsMode: 'disable' } }), ...(off ? { inPlace: `Set in ${homely(off.file, home)}` } : {}) }, hook(l, null, home, false)];
  }
  if (agent === 'codex') {
    const c = l.codex.find(c => c.project === GLOBAL && /^approval_policy\s*=\s*"(on-request|untrusted)"/m.test(c.text));
    return [rule({ ...CODEX_DENY, best: false, title: 'Block Codex from reading common secrets', rules: read(...secrets) }), keyring(l, false),
      { id: 'codex-ask', best: false, title: 'Make Codex ask before it leaves the sandbox', lang: 'toml', practice: 'approve', refs: ['ASI03', 'LLM06'], where: '~/.codex/config.toml', why: 'Codex stops and asks you when a command needs more than its sandbox allows.',
        code: 'approval_policy = "on-request"', ...(c ? { inPlace: 'Set in your Codex config' } : {}) }];
  }
  if (agent === 'copilot') return [...(places.some(p => /VS Code|VSCodium/.test(p)) ? [rule({ ...VSCODE_ASK, best: false, title: 'Make VS Code ask before Copilot edits secrets, config and instructions', practice: 'approve', refs: ['ASI03', 'ASI06', 'LLM06'],
    rules: edit('**/.env', '**/.env.*', '**/.vscode/*.json', '**/AGENTS.md', '**/.github/copilot-instructions.md') })] : []), approve(agent, 'Copilot works in several places, and each asks in its own way.', false)];
  if (agent === 'gemini') {
    const off = g.find(x => x.notes.includes(YOLO_OFF) && x.sandbox);
    return [{ id: 'gemini-safe', best: false, title: 'Run Gemini CLI in its sandbox, with YOLO mode off', lang: 'json', practice: 'approve', refs: ['ASI03', 'ASI05', 'LLM06'], where: '~/.gemini/settings.json', why: 'YOLO mode approves every action by itself. Turning it off means Gemini CLI has to ask, and the sandbox limits what a command can reach.',
      code: show({ security: { disableYoloMode: true }, tools: { sandbox: true } }), ...(off ? { inPlace: `Set in ${homely(off.file, home)}` } : {}) }, approve(agent, NO_RULE, false)];
  }
  return [approve(agent, NO_RULE, false)];
}

// ---------- Suggestions for the agents on this computer ----------
export type Ranked = Suggestion & { from: 'reviews' | 'practice'; score: number; items: number; wanted: number; pending: number; because: string[]; key?: boolean };
export type Advice = { agent: string; name: string; read: boolean; places: string[]; reviewed: number; note?: string; list: Ranked[] };
const VERB: Record<Action, string> = { read: 'read', write: 'changed', run: 'ran a command on' };
const STATE: Record<State, number> = { guard: 4, pending: 2, ok: 0.5 }; // you want a guardrail > not looked at yet > you said it was fine

// One list per agent found. From your access reviews: the calls each would have caught x how serious they were x your
// answer x 2 when it is the best fit. Then best practice not already among those. What is already set goes last.
export function advise(items: Item[], agents: { id: string; name: string; read?: boolean; places?: { label: string }[] }[], l: Limits, at: Where): Advice[] {
  return agents.map(a => {
    const own = items.filter(i => i.agent === a.id), places = [...new Set((a.places ?? []).map(p => p.label))], by = new Map<string, Ranked & { what: Map<string, number> }>();
    for (const i of own) for (const s of suggestionsFor(i, l, at)) {
      let r = by.get(s.id);
      if (!r) by.set(s.id, r = { ...s, from: 'reviews', score: 0, items: 0, wanted: 0, pending: 0, because: [], what: new Map() });
      else {
        r.refs = [...new Set([...r.refs, ...s.refs])]; r.best ||= s.best;
        if (s.rules) { r.rules = [...new Set([...r.rules!, ...s.rules])]; r.missing = [...new Set([...r.missing!, ...s.missing!])]; }
        else if (s.id === 'os-audit' && s.lang === 'powershell') r.code = auditing([...new Set([...r.code.matchAll(QUOTED), ...s.code.matchAll(QUOTED)].map(m => m[0]))]);
        else if (s.lang !== 'json') r.code = [...new Set([...r.code.split('\n'), ...s.code.split('\n')])].join('\n');
        if (!s.inPlace) r.inPlace = undefined; // only in place when it is for every item
        if (s.rules) { r.title = GROUP[s.id]; r.code = snippet(r); }
      }
      r.score += i.count * (i.tier === 'secret' ? 3 : 2) * STATE[i.state] * (s.best ? 2 : 1);
      r.items++; if (i.state === 'guard') r.wanted++; if (i.state === 'pending') r.pending++;
      const w = `${VERB[i.action]} ${i.matched}`; r.what.set(w, (r.what.get(w) ?? 0) + i.count);
    }
    const list: Ranked[] = [...by.values()].map(({ what, ...r }) => ({ ...r, because: [...what].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([w, n]) => n > 1 ? `${w} (${n} times)` : w) }));
    for (const s of bestPractice(a.id, places, l, at.home)) {
      const r = by.get(s.id);
      if (r && !s.rules) continue; // your reviews already ask for it
      if (r && s.id === 'codex-deny') { // one profile: two of the same name would not load
        const add = s.rules!.filter(x => !r.rules!.includes(x)); r.rules!.push(...add); r.missing!.push(...s.missing!.filter(x => add.includes(x)));
        const shown = list.find(x => x.id === s.id)!; shown.code = snippet(r); shown.title = GROUP[s.id]; if (r.missing!.length) shown.inPlace = undefined; shown.why += ' Common secrets are included as best practice.'; continue;
      }
      if (r) { s.rules = s.rules!.filter(x => !r.rules!.includes(x)); s.missing = s.missing!.filter(x => !r.rules!.includes(x)); if (!s.rules.length) continue; if (!s.missing.length) s.inPlace ??= 'Set, or part of a suggestion above'; s.code = snippet(s); }
      list.push({ ...s, from: 'practice', score: 0, items: 0, wanted: 0, pending: 0, because: [] });
    }
    list.sort((x, y) => +!!x.inPlace - +!!y.inPlace || y.score - x.score);
    // The few worth doing now: at most three, the ones you asked for first. Extra steps count only when you asked for them,
    // and what you said was expected does not call for a limit.
    const keys = new Set<string>();
    for (const s of list.filter(s => !s.inPlace && (s.wanted || !SIDE.has(s.id)) && (s.from === 'practice' || s.wanted || s.pending)).sort((x, y) => +!!y.wanted - +!!x.wanted || y.score - x.score))
      if (keys.size < 3 && !keys.has(s.id)) { keys.add(s.id); s.key = true; }
    const note = a.read === false ? 'KAUTION doesn’t read this agent’s history yet, so there are no access reviews to base a guardrail on. This is best practice only.'
      : !own.length ? 'No access to secrets, config or instructions is recorded for this agent. This is best practice only.' : undefined;
    return { agent: a.id, name: a.name, read: a.read !== false, places, reviewed: own.filter(i => i.state !== 'pending').length, note, list };
  }).sort((x, y) => +y.read - +x.read || Math.max(0, ...y.list.map(r => r.score)) - Math.max(0, ...x.list.map(r => r.score)));
}
const SIDE = new Set(['git', 'os-audit', 'codex-move', 'rotate', 'claude-hook', 'codex-keyring', 'approve']); // good to know, but not the key steps
const GROUP: Record<string, string> = { 'claude-deny-read': 'Block Claude from reading these secrets', 'claude-ask-edit': 'Make Claude ask before it changes these', 'codex-deny': 'Block Codex from reading these secrets', 'copilot-ask-edit': 'Make VS Code ask before Copilot edits these' };
