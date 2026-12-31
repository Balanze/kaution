// What the agents on this computer have to work with: models used, MCP connectors configured, skills installed.
// Config files are only read. A connector's secrets never leave here: its env values are dropped (only their names
// are kept), and its command, arguments and address are masked.
import { isCallTo, isServer, squash } from './names.ts';
import { normPath, samePath } from './paths.ts';
import { fileText } from './disk.ts';
import { homeConfigs } from './homes.ts';
import { runsThis } from './launch.ts';
import { sweepAll, type Sweep } from './sweep.ts';
import { inProject, newcomers, unlisted, type Pack } from './newcomers.ts';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Db } from './db.ts';
import { standIn, detect, redact, sureOf } from './detect.ts';
import { ctxOf, ls, isFile, isDir, walk } from './sources/generic.ts';
import { desktopBases, COWORK } from './sources/others.ts';
import { editorUserDir, VSCODE_BUILDS, copilotHome, appDirs } from './platform.ts';
import { type Range, where } from './filters.ts';
import { globalMcp, projectMcp, continueMcpDirs, globalSkills, projectSkills, managedDirs, type McpSpot } from './surfaces.ts';

type Env = Record<string, string | undefined>;
// apps: folders apps are installed in (VS Code's own skills are found there); none in tests
export type Places = { home: string; claude: string; codex: string; copilot: string; gemini: string; os: NodeJS.Platform; env: Env; apps?: string[] };
export const placesOf = (env: Env = process.env, home = homedir(), os: NodeJS.Platform = process.platform): Places => ({
  home, os, env, claude: env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'), codex: env.CODEX_HOME ?? join(home, '.codex'),
  copilot: copilotHome(home, env), gemini: join(home, '.gemini'), apps: os === 'linux' ? ['/usr/share', '/opt'] : appDirs(os, env, home),
});
const text = (f: string, max = 2 << 20) => readText(f, max);
const readText = (f: string, max = 2 << 20) => { const t = fileText(f); return t == null || t.length > max ? null : t; };
const json = (f: string) => readJson(f);
const readJson = (f: string) => { const t = readText(f); if (t == null) return null; try { return JSON.parse(t.replace(/^\uFEFF/, '')); } catch { try { return JSON.parse(stripComments(t)); } catch { return null; } } };
// VS Code's JSON allows comments and trailing commas
const stripComments = (t: string) => t.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? '').replace(/,(\s*[}\]])/g, '$1');

// --- models -----------------------------------------------------------------------------------------------------------
export function models(db: Db, r: Range = {}) {
  const [w, a] = where(r, 'm.ts');
  return (db.prepare(`SELECT coalesce(m.model, s.model) model, count(DISTINCT s.id) sessions, count(*) calls, sum(m.in_tok+m.out_tok+m.cache_read+m.cache_create) tokens,
      group_concat(DISTINCT s.agent) agents, count(DISTINCT s.project_path) projects, min(m.ts) first, max(m.ts) last
      FROM messages m JOIN sessions s ON s.id=m.session_id ${w} GROUP BY 1 ORDER BY tokens DESC`).all(...a) as any[])
    .filter(m => m.model).map(m => ({ ...m, agents: String(m.agents ?? '').split(','), vendor: vendorOf(m.model) }));
}
// Who makes a model, from its name however an agent writes it: "grok-code-fast-1", "x-ai/grok-4", "us.anthropic.claude-…".
// One nobody here knows is named by the maker written before the slash, so it is never just "Other".
const MAKERS: [RegExp, string][] = [
  [/grok|(^|[/.])x-?ai\b/i, 'xAI'], [/claude|opus|sonnet|haiku|fable|mythos|anthropic/i, 'Anthropic'], [/deepseek/i, 'DeepSeek'], [/qwen|qwq|alibaba|tongyi/i, 'Alibaba'],
  [/kimi|moonshot/i, 'Moonshot'], [/glm|zhipu|z-ai/i, 'Zhipu'], [/minimax|abab/i, 'MiniMax'], [/mi[sx]tral|codestral|devstral|magistral|ministral|pixtral/i, 'Mistral'],
  [/gemini|gemma|\bgoogle\b/i, 'Google'], [/nemotron|nvidia/i, 'NVIDIA'], [/hermes|nousresearch/i, 'Nous Research'], [/llama|\bmeta\b/i, 'Meta'],
  [/gpt|codex|(^|[/.])o\d(\b|-)|davinci|openai/i, 'OpenAI'], [/composer|cursor/i, 'Cursor'], [/\bswe-|windsurf|cognition/i, 'Cognition'], [/raptor|\bphi-?\d|\bmai-|microsoft|copilot|github/i, 'Microsoft'],
  [/\bnova\b|titan|amazon/i, 'Amazon'], [/command-?[ar]\b|cohere/i, 'Cohere'], [/granite|\bibm\b/i, 'IBM'], [/sonar|perplexity/i, 'Perplexity'], [/seed-|doubao|bytedance/i, 'ByteDance'],
  [/ernie|baidu/i, 'Baidu'], [/hunyuan|tencent/i, 'Tencent'], [/\bstep-|stepfun/i, 'StepFun'], [/mercury|inception/i, 'Inception'], [/mimo|xiaomi/i, 'Xiaomi'], [/longcat|meituan/i, 'Meituan'],
  [/\bjamba|ai21/i, 'AI21'], [/kat-|kwai/i, 'Kwai'], [/starcoder/i, 'BigCode'], [/codebuff/i, 'Codebuff'], [/\bamp\b/i, 'Amp'],
];
export function vendorOf(m: string): string {
  const known = MAKERS.find(([re]) => re.test(m)); if (known) return known[1];
  if (/^(auto|default|unknown|<?synthetic>?)$/i.test(m)) return 'Not recorded';
  const by = /^(?:openrouter\/)?([a-z][\w-]+)\//i.exec(m)?.[1];
  return by ? by.charAt(0).toUpperCase() + by.slice(1) : 'Maker not known';
}

// --- MCP connectors ---------------------------------------------------------------------------------------------------
export type Server = { name: string; agent: string; scope: string; file: string; transport: 'stdio' | 'http'; command: string | null; args: string[];
  url: string | null; envKeys: string[]; inlineSecrets: number; sureSecrets?: number; placeholders?: number; calls: number; lastUsed: number | null; risk: string[];
  // source: yours, a plugin ("plugin <name>"), or "in use, no config file" for one only seen in the logs (built into the app, or added from your account)
  // checked: its settings were found, so risk means something. account: its id, for one added in claude.ai
  source: string; configured: boolean; checked: boolean; readBy?: string[]; account?: string };
const RAW = /^\s*(\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_]+%|\{\{[^}]+\}\})\s*$/i; // a reference, not a value
const SECRETISH = /key|token|secret|password|passwd|auth|credential|cookie|session/i;
function server(name: string, raw: any, agent: string, scope: string, file: string): Server {
  const s = norm(raw);
  const env = s.env && typeof s.env === 'object' ? s.env : {}, headers = s.headers && typeof s.headers === 'object' ? s.headers : {};
  const args: string[] = Array.isArray(s.args) ? s.args.map(String) : [];
  const values = [...Object.entries(env), ...Object.entries(headers)] as [string, unknown][];
  // a value where a key belongs: a stand-in for one ("YOUR_API_KEY") is counted apart, as nothing is written there yet
  const keyed = values.filter(([k, v]) => typeof v === 'string' && v && !RAW.test(v) && (detect(v).some(f => f.type !== 'email') || (SECRETISH.test(k) && v.length >= 8))) as [string, string][], filled = keyed.filter(([, v]) => !standIn(v));
  // --api-key YOUR_KEY and --api-key=YOUR_KEY
  const given = args.map((a, i) => /^--?[\w-]*(key|token|secret|password)=(.+)$/i.exec(a)?.[2] ?? (/^--?[\w-]*(key|token|secret|password)$/i.test(args[i - 1] ?? '') ? a : null)).filter((v): v is string => !!v && !RAW.test(v));
  let inline = filled.length + args.filter(x => detect(x).some(f => f.type !== 'email')).length, stand = keyed.length - filled.length + given.filter(standIn).length;
  const url = s.url ?? s.httpUrl ?? s.serverUrl ?? null;
  const inUrl = typeof url === 'string' ? /[?&](?:key|token|api_key|apikey|access_token)=([^&]+)/i.exec(url)?.[1] : undefined;
  if (inUrl && !RAW.test(inUrl)) { if (standIn(inUrl)) stand++; else inline++; }
  // of those, the ones that look like a real key, not a user name or a placeholder
  const sure = filled.filter(([k, v]) => (detect(v).some(f => f.sure && f.type !== 'email') || (SECRETISH.test(k) && sureOf('password_literal', v.replace(/^(bearer|basic|token)\s+/i, ''), k, '', '')))).length + args.filter(x => detect(x).some(f => f.sure && f.type !== 'email')).length
    + (inUrl && sureOf('password_literal', inUrl, '', '', '') ? 1 : 0);
  const command = typeof s.command === 'string' ? s.command : null, risk: string[] = [];
  if (inline) risk.push('secret written in the config');
  if (command && !runsThis({ command, args }) && !/^(npx|uvx|uv|node|python3?|docker|bunx|deno|pnpm|yarn|npm|pipx|go)(\.exe|\.cmd)?$/i.test(basename(command))) risk.push('runs an unknown program');
  if (typeof url === 'string' && /^http:\/\//i.test(url) && !/localhost|127\.0\.0\.1|\[::1\]/.test(url)) risk.push('unencrypted address');
  return { name, agent, scope, file, transport: command ? 'stdio' : 'http', command: command && redact(command), args: args.map(x => redact(x)).slice(0, 20),
    url: typeof url === 'string' ? redact(url.replace(/([?&](key|token|api_key|apikey|access_token)=)[^&]+/gi, '$1…')) : null,
    envKeys: [...Object.keys(env), ...Object.keys(headers).map(h => `header ${h}`)], inlineSecrets: inline, sureSecrets: sure, placeholders: stand, calls: 0, lastUsed: null, risk, source: 'yours', configured: true, checked: true };
}
// Agents write the same thing differently: Goose cmd/envs/uri, OpenCode command: [prog, …args] and environment,
// Zed command: { path, args, env }, a Desktop Extension's mcp_config
const norm = (x: any): any => {
  if (!x || typeof x !== 'object') return x;
  const o = { ...x };
  if (o.cmd != null && o.command == null) o.command = o.cmd;
  if (o.envs && !o.env) o.env = o.envs; if (o.environment && !o.env) o.env = o.environment;
  if (o.uri && !o.url) o.url = o.uri;
  if (Array.isArray(o.command)) { o.args = [...o.command.slice(1), ...(Array.isArray(o.args) ? o.args : [])]; o.command = o.command[0]; }
  if (o.command && typeof o.command === 'object') { const c = o.command; o.args = c.args ?? o.args; o.env = c.env ?? o.env; o.command = c.path ?? c.command; }
  return o;
};
// The servers at key: a literal key ("amp.mcpServers"), else a dotted path; a list of { name, … } becomes a map.
// OpenCode puts them straight under "mcp"; some files nest them once more under "servers".
export const pick = (doc: any, key: string): any => {
  let v = !key ? doc : key in (doc ?? {}) ? doc[key] : key.split('.').reduce((o, k) => o?.[k], doc);
  if (Array.isArray(v)) v = Object.fromEntries(v.filter(e => e && typeof e === 'object').map((e, i) => [String(e.name ?? i), e]));
  if (v?.servers && typeof v.servers === 'object' && !('command' in v || 'url' in v)) v = v.servers;
  return v;
};
export const parseJson = (t: string) => { try { return JSON.parse(t.replace(/^\uFEFF/, '')); } catch { try { return JSON.parse(stripComments(t)); } catch { return null; } } };

// A small YAML reader for agent config files: nested maps, lists ("- "), plain, quoted and [a, b] values. Enough for
// Goose, Hermes and Continue; anchors and multi-line strings are not needed there and are read as plain text.
export function yaml(t: string): any {
  const lines = t.replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.replace(/\s+#.*$/, '')).filter(l => l.trim() && !/^\s*#/.test(l) && !/^---|^\.\.\./.test(l));
  const ind = (l: string) => l.length - l.trimStart().length;
  const scalar = (v: string): any => {
    v = v.trim();
    if (/^".*"$/.test(v)) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
    if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
    if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map(x => x.trim()).filter(Boolean).map(scalar);
    if (/^\{.*\}$/.test(v)) return Object.fromEntries(v.slice(1, -1).split(',').map(x => x.split(/:\s*/)).filter(p => p[0].trim()).map(([k, ...r]) => [k.trim().replace(/^["']|["']$/g, ''), scalar(r.join(':'))]));
    if (v === 'true' || v === 'false') return v === 'true';
    if (v === 'null' || v === '~') return null;
    return /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  };
  let i = 0;
  const block = (at: number): any => {
    if (i >= lines.length) return null;
    const list = lines[i].trimStart().startsWith('- ') || lines[i].trim() === '-';
    const out: any = list ? [] : {};
    while (i < lines.length && ind(lines[i]) === at) {
      const l = lines[i].trim();
      if (list) {
        if (!l.startsWith('-')) break;
        const rest = l.replace(/^-\s?/, '');
        if (/^[^"'\s][^:]*:(\s|$)/.test(rest)) { lines[i] = ' '.repeat(at + 2) + rest; out.push(block(at + 2)); }
        else { i++; out.push(rest ? scalar(rest) : i < lines.length && ind(lines[i]) > at ? block(ind(lines[i])) : null); }
        continue;
      }
      const m = /^("[^"]*"|'[^']*'|[^:]+?):(?:\s+(.*))?$/.exec(l);
      i++;
      if (!m) continue;
      const k = m[1].replace(/^["']|["']$/g, '');
      if (m[2] != null && m[2] !== '' && !/^[|>]/.test(m[2])) out[k] = scalar(m[2]);
      else if (i < lines.length && (ind(lines[i]) > at || ind(lines[i]) === at && lines[i].trimStart().startsWith('- '))) out[k] = block(ind(lines[i]));
      else out[k] = null;
    }
    return out;
  };
  try { return block(ind(lines[0] ?? '')); } catch { return null; }
}
const from = (obj: any, agent: string, scope: string, file: string, source = 'yours'): Server[] =>
  obj && typeof obj === 'object' ? Object.entries(obj).filter(([, s]) => s && typeof s === 'object').map(([n, s]) => ({ ...server(n, s, agent, scope, file), source, ...((s as any).builtin === true ? { transport: 'stdio' as const, source: 'built in' } : {}) })) : []; // builtin: comes with the agent, which names no program for it
// The servers a config file sets up, in any agent's way of writing it; null when it sets up none
const KEYS = ['mcpServers', 'servers', 'mcp', 'context_servers', 'amp.mcpServers', 'mcp_servers', 'mcp.servers', 'server.mcp_config'];
const RUNS = ['command', 'cmd', 'url', 'uri', 'type', 'serverUrl', 'httpUrl'], runs = (s: any) => !!s && typeof s === 'object' && RUNS.some(x => x in s);
export function serversIn(f: string): Record<string, any> | null {
  const t = readText(f, 4 << 20); if (t == null) return null;
  const y = /\.ya?ml$/i.test(f), doc = f.endsWith('.toml') ? { mcp_servers: tomlServers(t) } : y ? yaml(t) : parseJson(t);
  if (!doc || typeof doc !== 'object') return null;
  for (const k of [...KEYS, ...(y ? ['extensions'] : [])]) {
    const v = pick(doc, k); if (!v || typeof v !== 'object') continue;
    if (k === 'server.mcp_config' && runs(v)) return { [String(doc.name ?? basename(dirname(f)))]: v }; // a Desktop Extension's manifest
    const l = Object.entries(v).filter(([, s]) => runs(s)); if (l.length) return Object.fromEntries(l);
  }
  return null;
}
// Copilot's own names for a connector's tools when its log gives no server: <server>-<tool>, <server>_<tool>
// Connectors added in claude.ai: the Claude app keeps, beside each session, the list that session had (id, name, address).
// Nothing else in those files is kept. now: in the newest list of its folder, so still added.
const added = new Map<string, { at: number; list: { id: string; name: string; url: string }[] }>();
function accountServers(p: Places, seen: Set<string>): { id: string; name: string; url: string; agent: string; file: string; now: boolean }[] {
  const out = new Map<string, any>();
  for (const app of claudeAppDirs(p)) for (const [sub, agent] of [['claude-code-sessions', 'claude-code'], ['local-agent-mode-sessions', 'claude-code']])
    for (const dir of ls(join(app, sub)).flatMap(a => ls(join(app, sub, a)).map(b => join(app, sub, a, b)))) {
      const files = ls(dir).filter(n => /^local_.*\.json$/.test(n)).map(n => join(dir, n)).map(f => ({ f, at: mtime(f) })).sort((a, b) => b.at - a.at).slice(0, 60);
      let newest = true;
      for (const { f, at } of files) {
        let c = added.get(f);
        if (c?.at !== at) {
          let j: any = null; try { j = JSON.parse(readText(f, 32 << 20) ?? 'null'); } catch { /* being written: read next time */ }
          const raw = Array.isArray(j?.remoteMcpServersConfig) ? j.remoteMcpServersConfig : [];
          c = { at, list: raw.filter((s: any) => typeof s?.name === 'string' && typeof s.url === 'string').map((s: any) => ({ id: String(s.uuid ?? s.name), name: redact(s.name).slice(0, 80), url: s.url })) };
          added.set(f, c);
        }
        if (!c.list.length) continue;
        seen.add(f);
        for (const s of c.list) { const k = `${agent}|${s.id}`, had = out.get(k); if (!had) out.set(k, { ...s, agent, file: f, now: newest }); else had.now ||= newest; } // still added if Claude Code or Cowork has it now
        newest = false;
      }
    }
  return [...out.values()];
}
// How a connector's name is written inside a tool's name
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, '_');

// A plugin's .mcp.json: { mcpServers: {...} }, or the servers themselves
const pluginServers = (j: any) => j?.mcpServers ?? (j && typeof j === 'object' && Object.values(j).every(v => v && typeof v === 'object' && ('command' in (v as any) || 'url' in (v as any) || 'type' in (v as any))) ? j : null);

// Codex's config.toml: only [mcp_servers.<name>] tables and their env sub-tables, as plain strings, arrays and inline tables.
export function tomlServers(t: string): Record<string, any> {
  const out: Record<string, any> = {};
  let cur: any = null;
  const val = (v: string): any => {
    v = v.trim();
    if (/^"/.test(v)) { try { return JSON.parse(v.replace(/"\s*#.*$/, '"')); } catch { return v.slice(1, v.lastIndexOf('"')); } }
    if (/^'/.test(v)) return v.slice(1, v.lastIndexOf("'"));
    if (/^\[/.test(v)) return [...v.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'/g)].map(m => m[1] ?? m[2]);
    if (/^\{/.test(v)) return Object.fromEntries([...v.slice(1, v.lastIndexOf('}')).matchAll(/([\w-]+|"[^"]+")\s*=\s*("(?:\\.|[^"\\])*"|'[^']*'|[^,}]+)/g)].map(m => [m[1].replace(/"/g, ''), val(m[2])]));
    return v.replace(/\s*#.*$/, '');
  };
  const listed: any[] = [];
  for (const line of t.split(/\r?\n/)) {
    if (/^\s*\[\[\s*mcp_servers\s*\]\]/.test(line)) { cur = {}; listed.push(cur); continue; }
    const h = /^\s*\[\s*mcp_servers\.("?)([^\]."]+)\1(?:\.(env|headers|http_headers))?\s*\]/.exec(line);
    if (h) { const s = out[h[2]] ??= {}; cur = h[3] ? (s[h[3] === 'env' ? 'env' : 'headers'] ??= {}) : s; continue; }
    if (/^\s*\[/.test(line)) { cur = null; continue; }
    const kv = cur && /^\s*([\w-]+)\s*=\s*(.+)$/.exec(line);
    if (kv) cur[kv[1]] = val(kv[2]);
  }
  for (const s of listed) if (typeof s.name === 'string' && s.name) out[s.name] ??= s;
  return out;
}

// Every config file that can hold MCP servers, global and per project, for each agent that reads it.
// seen: every config file read, whether or not it held servers (the coverage check asks)
export function mcpServers(db: Db, p: Places = placesOf(), seen = new Set<string>(), swept: Sweep = sweepAll(db, p)): Server[] {
  const out: Server[] = [];
  const json = (f: string) => { const j = readJson(f); if (j) seen.add(f); return j; }, text = (f: string, max?: number) => { const t = readText(f, max); if (t != null) seen.add(f); return t; };
  const add = (file: string, agent: string, scope: string, pick: (j: any) => any) => { const j = json(file); if (j) out.push(...from(pick(j), agent, scope, file)); };
  const cj = (() => { const t = text(join(p.home, '.claude.json'), 64 << 20); try { return t ? JSON.parse(t) : null; } catch { return null; } })();
  if (cj) {
    out.push(...from(cj.mcpServers, 'claude-code', 'global', join(p.home, '.claude.json')));
    for (const [path, v] of Object.entries<any>(cj.projects ?? {})) out.push(...from(v?.mcpServers, 'claude-code', path, join(p.home, '.claude.json')));
  }
  const toml = text(join(p.codex, 'config.toml'));
  if (toml) out.push(...from(tomlServers(toml), 'codex', 'global', join(p.codex, 'config.toml')));
  const projects = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path as string);
  const spot = (s: McpSpot, scope: string) => {
    const t = text(s.file); if (t == null) return;
    const doc = s.fmt === 'toml' ? { mcp_servers: tomlServers(t) } : s.fmt === 'yaml' ? yaml(t) : parseJson(t);
    const got = doc && (s.fmt === 'toml' ? doc.mcp_servers : pick(doc, s.key));
    out.push(...from(got, s.agent, scope, s.file, s.source).map(x => ({ ...x, readBy: s.readBy ?? [s.agent] })));
  };
  for (const s of globalMcp(p)) spot(s, 'global');
  for (const s of homeConfigs(p, projects)) spot(s, 'global');
  for (const a of [...newcomers(p), ...unlisted(p)]) { for (const s of a.mcp) spot(s, 'global'); for (const d of projects) for (const s of inProject(a, d).mcp) spot(s, d); }
  const everywhere = new Set(out.filter(s => s.scope === 'global').map(s => normPath(s.file))); // work done in the home folder: its files are the ones read above, not a project's
  for (const path of projects) for (const s of projectMcp(path)) if (!everywhere.has(normPath(s.file))) spot(s, path);
  for (const d of continueMcpDirs(p, [])) for (const n of ls(d)) if (/\.(ya?ml|json)$/i.test(n)) spot({ agent: 'continue', file: join(d, n), fmt: /json$/i.test(n) ? 'json' : 'yaml', key: 'mcpServers' }, 'global');
  for (const path of projects) for (const d of continueMcpDirs(p, [path]).slice(1)) for (const n of ls(d)) if (/\.(ya?ml|json)$/i.test(n)) spot({ agent: 'continue', file: join(d, n), fmt: /json$/i.test(n) ? 'json' : 'yaml', key: 'mcpServers' }, path);
  if (p.apps) { const m = managedDirs(p); spot({ agent: 'claude-code', file: join(m.claude, 'managed-mcp.json'), fmt: 'json', key: 'mcpServers', source: 'set by your admin' }, 'global'); }
  // connectors that come with plugins: Claude Code's, the Claude app's (its Code tab and Cowork), Copilot's
  const pluginName = namer();
  const inPlugins = (root: string, agent: string, depth: number, tag = '') => {
    for (const f of walk(root, n => n === '.mcp.json', depth)) {
      let d = dirname(f), name: string | null = null;
      while (d.length > root.length && !name) { name = pluginName(d); d = dirname(d); }
      const j = json(f); if (j) out.push(...from(pluginServers(j), agent, 'global', f, `plugin ${name ?? basename(dirname(f))}${tag}`));
    }
  };
  inPlugins(join(p.claude, 'plugins'), 'claude-code', 7);
  inPlugins(join(p.copilot, 'installed-plugins'), 'copilot', 5);
  for (const app of claudeAppDirs(p)) {
    { const f = join(app, 'claude_desktop_config.json'), n = out.length; add(f, 'claude-code', 'global', j => j.mcpServers); for (const s of out.slice(n)) s.source = 'yours (Claude app)'; }
    inPlugins(join(app, 'rpm'), 'claude-code', 6, ' (Claude app)');
    inPlugins(join(app, 'local-agent-mode-sessions', 'skills-plugin'), 'claude-code', 5, ` (${COWORK})`);
    // Desktop Extensions (.mcpb): each unpacked with a manifest.json whose server.mcp_config is how it runs
    for (const e of ls(join(app, 'Claude Extensions'))) {
      const m = json(join(app, 'Claude Extensions', e, 'manifest.json')), run = m?.server?.mcp_config;
      if (run) out.push(...from({ [String(m.name ?? e)]: run }, 'claude-code', 'global', join(app, 'Claude Extensions', e, 'manifest.json'), `extension ${m.display_name ?? m.name ?? e}`.slice(0, 67) + ' (Claude app)'));
    }
  }
  // Gemini CLI extensions (gemini-extension.json) and Antigravity's plugins (mcp_config.json)
  for (const [root, file, agent] of [[join(p.gemini, 'extensions'), 'gemini-extension.json', 'gemini'], [join(p.gemini, 'config', 'plugins'), 'mcp_config.json', 'antigravity']] as const)
    for (const e of ls(root)) { const m = json(join(root, e, file)); if (m) out.push(...from(m.mcpServers, agent, 'global', join(root, e, file), `${agent === 'antigravity' ? 'plugin' : 'extension'} ${m.name ?? e}`)); }
  // plugins VS Code installs for Copilot's agents: <editor>/agent-host/<plugin>/<version>/<platform>/{plugin.json, mcp.json}
  for (const d of agentHostPlugins(p)) { const j = json(join(d.dir, 'mcp.json')); if (j) out.push(...from(pluginServers(j), 'copilot', 'global', join(d.dir, 'mcp.json'), `plugin ${d.name} (built in, ${d.editor})`)); }
  // a Claude Code plugin can also list its connectors in .claude-plugin/plugin.json
  for (const root of [join(p.claude, 'plugins'), ...claudeAppDirs(p).map(a => join(a, 'rpm'))])
    for (const f of walk(root, n => n === 'plugin.json', 8)) { const m = json(f); if (m?.mcpServers && typeof m.mcpServers === 'object') out.push(...from(m.mcpServers, 'claude-code', 'global', f, `plugin ${m.name ?? basename(dirname(dirname(f)))}`)); }
  // and any other file in an agent's folders that sets up servers, in a place no reader above knows (sweep.ts). A copy of
  // one its agent already has (same name, same program or address) is not another: editors keep snapshots of plugins
  { const had = new Set([...seen].map(normPath)), id = (s: Server) => JSON.stringify([s.agent, s.scope, s.name, s.command, s.args, s.url]), has = new Set(out.map(id));
    for (const f of swept.files) if (f.kind === 'config' && !f.idle && !had.has(normPath(f.path))) {
    const got = serversIn(f.path); if (got) { seen.add(f.path); for (const s of from(got, f.agent, f.scope, f.path, f.source)) if (!has.has(id(s))) { has.add(id(s)); out.push({ ...s, readBy: f.readBy ?? [f.agent] }); } } } }
  // the same plugin in Claude Code's cache and its marketplace copy: one entry
  const dup = new Set<string>(), list = out.map(s => ({ ...s, readBy: s.readBy ?? [s.agent] })).filter(s => { const k = `${s.agent}|${s.scope}|${s.source}|${s.name}`; return !dup.has(k) && !!dup.add(k); });
  // how often each was called, by any agent that reads its config file, however it writes the call (names.ts).
  // Each call counts once: for the longest name that fits, then the one set up in that call's project, then everywhere.
  const readers = (s: Server) => [s.agent, ...(s.readBy ?? [])], strict = (agent: string) => agent === 'claude-code' || agent === 'codex';
  const calls = (db.prepare(`SELECT s.agent, s.project_path project, e.tool, count(*) n, max(e.ts) last FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' AND e.tool IS NOT NULL GROUP BY 1, 2, 3`).all() as { agent: string; project: string | null; tool: string; n: number; last: number | null }[]);
  const names = [...new Set(list.map(s => s.name))], fit = new Map<string, Set<string>>(), fits = (tool: string, hard: boolean) => { const k = `${hard}|${tool}`; return fit.get(k) ?? fit.set(k, new Set(names.filter(n => isCallTo(tool, n, hard)))).get(k)!; };
  const add1 = (s: Server, c: { n: number; last: number | null }) => { s.calls += c.n; if (c.last != null) s.lastUsed = Math.max(s.lastUsed ?? c.last, c.last); };
  const pickFor = (c: typeof calls[number], ok: (s: Server) => boolean) => { let best: Server | null = null, rank = -1;
    for (const s of list) if (readers(s).includes(c.agent) && ok(s)) { const r = s.name.length * 10 + (s.scope !== 'global' && c.project && samePath(s.scope, c.project) ? 4 : s.scope === 'global' ? 2 : 0) + (s.agent === c.agent ? 1 : 0); if (r > rank) { best = s; rank = r; } }
    return best; };
  const loose: typeof calls = [];
  for (const c of calls) { const f = fits(c.tool, strict(c.agent)), s = f.size ? pickFor(c, x => f.has(x.name)) : null; if (s) add1(s, c); else if (!/^mcp__.+?__/.test(c.tool)) loose.push(c); }
  // Some logs keep only the connector's tool ("find_ticket": Zed, Kimi). Known by its name, when another agent's log says whose it is
  const whose = new Map<string, Set<string>>(); for (const c of calls) { const m = /^mcp__(.+?)__(.+)$/.exec(c.tool); if (m && m[2].length > 5 && /[_-]/.test(m[2])) for (const n of names) if (isServer(m[1], n)) (whose.get(m[2].toLowerCase()) ?? whose.set(m[2].toLowerCase(), new Set()).get(m[2].toLowerCase())!).add(squash(n)); }
  for (const c of loose) { const w = strict(c.agent) ? undefined : whose.get(c.tool.toLowerCase()), s = w?.size === 1 ? pickFor(c, x => w.has(squash(x.name))) : null; if (s) { add1(s, c); c.n = 0; } }
  // connectors seen in the logs that no config file here sets up: built into the app (the Claude app's own tools,
  // the Copilot CLI's GitHub server), or added from your account (claude.ai connectors). Listed so nothing in use is missing.
  // Those from your account are named by the Claude app's own files, and an app's built-in ones by the files it ships.
  const account = accountServers(p, seen);
  const join1 = (a: typeof account[number], agent: string) => { const s: Server = { ...server(a.name, { url: a.url }, agent, 'global', a.file), source: /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(a.id) ? 'added in your account' : 'built into the Claude app', configured: false, readBy: [agent], account: a.id }; list.push(s); return s; };
  for (const a of account) if (a.now) join1(a, a.agent);
  const cliPkg = copilotPkgDirs(p).map(d => newestIn(d, true)).find(Boolean);
  const shipped = (name: string) => { const f = cliPkg && join(cliPkg, 'plugins', name, '.mcp.json'), j = f && json(f), s = j && from(pluginServers(j), 'copilot', 'global', f).find(x => x.name === name); return s ? { ...s, risk: s.risk.filter(r => r !== 'runs an unknown program') } : null; }; // the program is Copilot's own
  const more = (s: Server, r: { n: number; last: number }) => { s.calls += r.n; s.lastUsed = Math.max(s.lastUsed ?? 0, r.last ?? 0) || null; };
  for (const r of db.prepare(`SELECT s.agent, substr(e.tool, 6, instr(substr(e.tool, 6), '__') - 1) name, count(*) n, max(e.ts) last FROM events e JOIN sessions s ON s.id=e.session_id
      WHERE e.kind='tool' AND e.tool LIKE 'mcp\\_\\_%\\_\\_%' ESCAPE '\\' GROUP BY 1, 2`).all() as any[]) {
    if (!r.name) continue;
    // named by its id, by its name, or (in the terminal) as claude_ai_<name>
    const mine = account.find(a => a.id.toLowerCase() === r.name.toLowerCase() || plain(r.name) === `claude_ai_${plain(a.name)}`) ?? (r.agent.startsWith('claude') ? account.find(a => plain(a.name) === plain(r.name) && !list.some(s => !s.account && s.agent === r.agent && plain(s.name) === plain(r.name))) : undefined);
    if (mine) { more(list.find(s => s.account === mine.id && s.agent === r.agent) ?? join1(mine, r.agent), r); continue; }
    if (list.some(s => readers(s).includes(r.agent) && isServer(r.name, s.name))) continue;
    // Claude names a plugin's connector plugin_<plugin>_<server>; one added in claude.ai has an id for a name
    const pl = /^plugin_([^_]+)_(.+)$/.exec(r.name), acct = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(r.name);
    const known = pl && list.find(s => s.agent === r.agent && plain(s.name) === plain(pl[2]) && s.source.startsWith(`plugin ${pl[1]}`)) || list.find(s => s.agent === r.agent && !s.account && s.name.toLowerCase() !== plain(s.name) && plain(s.name) === plain(r.name)); // "google calendar" is google_calendar in a tool's name
    if (known) { more(known, r); continue; }
    const own = r.agent === 'copilot' ? shipped(r.name) : null;
    list.push(own ? { ...own, calls: r.n, lastUsed: r.last, source: 'built into Copilot', configured: false } : { name: pl ? pl[2] : r.name.replace(/^user-(?=.)/, ''), agent: r.agent, scope: 'global', file: '', transport: 'stdio', command: null, args: [], url: null, envKeys: [], inlineSecrets: 0,
      calls: r.n, lastUsed: r.last, risk: [], source: pl ? `plugin ${pl[1]}, built in` : acct ? 'connector added in your account' : 'in use, no config file', configured: false, checked: false });
    if (!strict(r.agent)) for (const c of loose) if (c.n && c.agent === r.agent && isCallTo(c.tool, r.name)) { add1(list.at(-1)!, c); c.n = 0; } // and its calls from logs that name no server
  }
  return list;
}

// The same connector set up in several files, or by several plugins, is one: same name, same program or address. The files
// stay with it (places); alerts, reviews and posture look at each file, so they use mcpServers().
export type Connector = Server & { places: { agent: string; scope: string; source: string; file: string }[] };
export function connectors(list: Server[]): Connector[] {
  const by = new Map<string, Connector>();
  for (const s of list) {
    const runs = s.url ? s.url.replace(/[?#].*$/, '').replace(/\/+$/, '') : s.command ? [s.command, ...s.args].join(' ').replace(/\$\{(workspaceFolder|workspaceRoot|CLAUDE_PROJECT_DIR)\}/g, s.scope === 'global' ? '$&' : () => s.scope).replace(/\\/g, '/').replace(/^cmd(\.exe)? \/c /i, '') : `${s.agent}|${s.source}`;
    const k = `${s.name}|${runs}`.toLowerCase(), had = by.get(k), place = { agent: s.agent, scope: s.scope, source: s.source, file: s.file };
    if (!had) { by.set(k, { ...s, readBy: [...new Set([s.agent, ...(s.readBy ?? [])])], places: [place] }); continue; }
    had.places.push(place); had.calls += s.calls; had.lastUsed = Math.max(had.lastUsed ?? 0, s.lastUsed ?? 0) || null; had.inlineSecrets += s.inlineSecrets;
    had.readBy = [...new Set([...had.readBy!, s.agent, ...(s.readBy ?? [])])]; had.risk = [...new Set([...had.risk, ...s.risk])]; had.envKeys = [...new Set([...had.envKeys, ...s.envKeys])];
    had.configured ||= s.configured; had.checked ||= s.checked; had.account ??= s.account; if (s.scope === 'global') had.scope = 'global';
  }
  for (const c of by.values()) c.source = [...new Set(c.places.map(p => p.source))].join(', ');
  return [...by.values()];
}

// --- skills -----------------------------------------------------------------------------------------------------------
// readBy: every agent that loads it (a folder like ~/.agents/skills is read by many)
export type Skill = { name: string; description: string; agent: string; scope: string; source: string; path: string; uses: number; lastUsed: number | null; readBy: string[]; pack?: number };
export const front = (t: string) => {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(t), o: Record<string, string> = {};
  let last = ''; // a value can go on over the next lines, further in ("description: >")
  if (m) for (const l of m[1].split(/\r?\n/)) { const kv = /^([\w-]+):\s*(.*)$/.exec(l); if (kv) o[last = kv[1]] = /^[|>][-+]?$/.test(kv[2].trim()) ? '' : kv[2].replace(/^["']|["']$/g, '').trim(); else if (last && /^\s+\S/.test(l)) o[last] = `${o[last]} ${l.trim()}`.trim(); }
  return o;
};
const nameOfPlugin = (dir: string): string | null => { const j = isFile(join(dir, '.claude-plugin', 'plugin.json')) ? json(join(dir, '.claude-plugin', 'plugin.json')) : null; return typeof j?.name === 'string' && j.name ? j.name.slice(0, 80) : null; };
// A plugin's skills share its folders, so within one look each folder is asked once
const namer = () => { const known = new Map<string, string | null>(); return (d: string) => { let n = known.get(d); if (n === undefined) known.set(d, n = nameOfPlugin(d)); return n; }; };
// The folder in dir changed last (or, with versions, the highest version: "1.0.128-2" after "1.0.99")
const newestIn = (dir: string, versions = false): string | null => {
  const l = ls(dir).map(n => join(dir, n)).filter(isDir);
  if (!l.length) return null;
  const v = (s: string) => basename(s).split(/[^0-9]+/).filter(Boolean).map(Number);
  const cmp = (a: string, b: string) => { const x = v(a), y = v(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return 0; };
  return versions ? l.sort(cmp).at(-1)! : l.sort((a, b) => mtime(a) - mtime(b)).at(-1)!;
};
const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
// The Claude desktop app's own folder (the Store build keeps it under Claude-Data or Packages)
export function claudeAppDirs(p: Places): string[] {
  return [...new Set(desktopBases(ctxOf(p.home, p.os, p.env)).map(b => dirname(b)))].filter(isDir);
}
// Installed VS Code extensions, newest version of each: <publisher>.<name>-<version>[-<platform>]
function extensionDirs(p: Places): string[] {
  const out = new Map<string, string>();
  for (const e of ['.vscode', '.vscode-insiders']) {
    const root = join(p.home, e, 'extensions');
    for (const n of ls(root).sort()) { const m = /^([a-z0-9-]+\.[a-z0-9-]+?)-\d+\.\d+/i.exec(n); if (m && isDir(join(root, n))) out.set(`${e}|${m[1].toLowerCase()}`, join(root, n)); }
  }
  return [...out.values()];
}
// The plugins a VS Code build keeps beside its user folder for Copilot's agents, newest version of each, for this platform
export function agentHostPlugins(p: Places): { dir: string; name: string; editor: string }[] {
  const out: { dir: string; name: string; editor: string }[] = [];
  for (const b of VSCODE_BUILDS) {
    const root = join(dirname(editorUserDir(b, p.os, p.home, p.env)), 'agent-host');
    for (const plug of ls(root)) {
      const v = newestIn(join(root, plug), true); if (!v) continue;
      for (const dir of [v, ...ls(v).map(x => join(v, x))].filter(d => isFile(join(d, 'plugin.json')) || isFile(join(d, 'mcp.json')))) {
        const m = json(join(dir, 'plugin.json'));
        out.push({ dir, name: typeof m?.name === 'string' ? m.name.slice(0, 80) : plug, editor: b === 'Code' ? 'VS Code' : b });
      }
    }
  }
  return out;
}
// Where the Copilot CLI unpacks itself, one folder per version: <root>/<platform>/<version>
function copilotPkgDirs(p: Places): string[] {
  const local = p.env.LOCALAPPDATA ?? join(p.home, 'AppData', 'Local');
  const roots = p.os === 'win32' ? [join(local, 'copilot', 'pkg')] : p.os === 'darwin' ? [join(p.home, 'Library', 'Caches', 'copilot', 'pkg')] : [join(p.env.XDG_CACHE_HOME ?? join(p.home, '.cache'), 'copilot', 'pkg')];
  roots.push(join(p.copilot, 'pkg'));
  return roots.flatMap(r => ls(r).map(plat => join(r, plat))).filter(isDir);
}
// The Copilot skills VS Code ships: in its install (the current build's folder) or an older Copilot Chat extension
function vscodeCopilotSkills(p: Places): string[] {
  const names = p.os === 'win32' ? ['Microsoft VS Code', 'Microsoft VS Code Insiders'] : p.os === 'darwin' ? ['Visual Studio Code.app/Contents', 'Visual Studio Code - Insiders.app/Contents']
    : ['code', 'code-insiders', 'visual-studio-code'];
  const installs = (p.apps ?? []).flatMap(r => names.map(n => join(r, n)));
  const out: string[] = [];
  for (const i of installs.filter(isDir)) {
    const apps = [join(i, 'resources', 'app'), join(i, 'Resources', 'app'), ...ls(i).map(c => join(i, c, 'resources', 'app'))].filter(isDir);
    const app = apps.sort((a, b) => mtime(a) - mtime(b)).at(-1);
    if (app) out.push(join(app, 'extensions', 'copilot', 'assets', 'prompts', 'skills'));
  }
  for (const e of ['.vscode', '.vscode-insiders']) {
    const ext = ls(join(p.home, e, 'extensions')).filter(n => /^github\.copilot-chat-\d/i.test(n)).map(n => join(p.home, e, 'extensions', n));
    const last = ext.sort((a, b) => mtime(a) - mtime(b)).at(-1);
    if (last) out.push(join(last, 'assets', 'prompts', 'skills'));
  }
  return out.filter(isDir);
}

export function skills(db: Db, p: Places = placesOf(), seen = new Set<string>(), swept: Sweep = sweepAll(db, p)): Skill[] {
  const out: Skill[] = [];
  const read = (file: string, agent: string, scope: string, source: string) => {
    const t = text(file, 200_000); if (t == null) return;
    seen.add(file);
    const f = front(t.slice(0, 8000));
    out.push({ name: f.name || basename(dirname(file)), description: redact(f.description ?? '').slice(0, 400), agent, scope, source, path: file, uses: 0, lastUsed: null, readBy: [agent] });
  };
  const inDir = (d: string, agent: string, scope: string, source: string, readBy?: string[]) => { for (const s of ls(d)) if (isFile(join(d, s, 'SKILL.md'))) { read(join(d, s, 'SKILL.md'), agent, scope, source); if (readBy) out.at(-1)!.readBy = readBy; } };
  const packs = new Map<Skill, Set<string>>(); // the skills in each pack, by folder name
  const OURS = /[\/.-](bundled|built-?in)\b/i, slash = (p: string) => p.replace(/\\/g, '/');
  const pluginName = namer();
  // Every SKILL.md under root, each named for its plugin: the nearest folder above it with a .claude-plugin/plugin.json
  // (Claude and Copilot plugins both have one), else its folder (cache/<market>/<plugin>/<version>/skills/...).
  const plugins = (root: string, agent: string, depth: number, tag = '') => {
    for (const f of walk(root, n => n === 'SKILL.md', depth)) {
      let d = dirname(f), name: string | null = null;
      while (d.length > root.length && !name) { name = pluginName(d); d = dirname(d); }
      if (!name) { const rel = f.slice(root.length + 1).split(/[\\/]/), i = rel.indexOf('skills'); name = rel.slice(0, i).filter(x => !/^v?\d+(\.\d+)*/.test(x)).pop() ?? rel[0]; }
      read(f, agent, 'global', `plugin ${name}${tag}`);
    }
  };
  // every agent's own folders (surfaces.ts), then the plugins, extensions and built-in skills below
  for (const s of globalSkills(p)) inDir(s.dir, s.agent, 'global', s.source ?? 'yours', s.readBy);
  for (const a of newcomers(p)) { { const n = out.length; for (const s of a.skills) inDir(s.dir, s.agent, 'global', 'yours');
    for (const s of out.slice(n)) if (OURS.test(slash(s.path)) || ls(dirname(s.path)).some(f => OURS.test('/' + f))) s.source = 'built in'; } // the agent's own, by its folder or a marker beside it
    for (const r of db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]) for (const s of inProject(a, r.path).skills) inDir(s.dir, s.agent, r.path, 'project');
    // a pack is one row, named and described by its own file when it has one (pack.yaml, manifest.json, …)
    const pack = (k: Pack, scope: string) => {
      const f = ls(k.dir).find(n => /^(pack|plugin|manifest|package)\.(ya?ml|json)$/i.test(n)), t = f ? text(join(k.dir, f), 200_000) : null; let m: any = null;
      if (t) try { m = /json$/i.test(f!) ? JSON.parse(t) : yaml(t); } catch { /* the folder's name will do */ }
      const say = (key: string) => [m?.metadata?.[key], m?.[key]].find(v => typeof v === 'string' && v.trim()) ?? '';
      const row: Skill = { name: say('name') || basename(k.dir), description: redact(say('description')).slice(0, 400), agent: a.id, scope, source: `pack of ${k.files.length} skill${k.files.length === 1 ? '' : 's'}`, path: f ? join(k.dir, f) : k.dir, uses: 0, lastUsed: null, readBy: [a.id], pack: k.files.length };
      for (const x of k.files) seen.add(x); packs.set(row, new Set(k.files.map(x => basename(dirname(x)).toLowerCase()))); out.push(row);
    };
    for (const k of a.packs) pack(k, 'global');
    for (const r of db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]) for (const k of inProject(a, r.path).packs) pack(k, r.path); }
  if (p.apps) { const m = managedDirs(p); inDir(join(m.claude, '.claude', 'skills'), 'claude-code', 'global', 'set by your admin'); if (m.codex) inDir(join(m.codex, 'skills'), 'codex', 'global', 'set by your admin'); }
  // Claude Code
  plugins(join(p.claude, 'plugins'), 'claude-code', 9);
  // The Claude app: plugins your organization or you added (its Code tab is Claude Code), and Cowork's own skills
  for (const app of claudeAppDirs(p)) {
    plugins(join(app, 'rpm'), 'claude-code', 9, ' (Claude app)');
    plugins(join(app, 'local-agent-mode-sessions', 'skills-plugin'), 'claude-code', 7, ` (${COWORK})`);
  }
  // the skills Claude Code comes with, unpacked by the Claude app into the temp folder, one folder per version
  const temp = p.env.TEMP ?? p.env.TMP ?? p.env.TMPDIR, bundled = temp ? newestIn(join(temp, 'claude', 'bundled-skills'), true) : null;
  if (bundled) for (const f of walk(bundled, n => n === 'SKILL.md', 3)) read(f, 'claude-code', 'global', 'built in');
  // Codex: its docs name ~/.agents/skills (below), each project's .agents/skills and /etc/codex/skills; it keeps the
  // skills it comes with in ~/.codex/skills/.system, and older versions read ~/.codex/skills
  plugins(join(p.codex, 'plugins'), 'codex', 7);
  // Copilot: your skills, installed plugins, and the skills that come with the Copilot CLI and with VS Code
  plugins(join(p.copilot, 'installed-plugins'), 'copilot', 8);
  const cliPkg = copilotPkgDirs(p).map(d => newestIn(d, true)).find(Boolean);
  if (cliPkg) for (const f of walk(cliPkg, n => n === 'SKILL.md', 5)) {
    const rel = f.slice(cliPkg.length + 1).split(/[\\/]/);
    read(f, 'copilot', 'global', rel[0] === 'plugins' ? `plugin ${rel[1]} (built in)` : 'built in (Copilot CLI)');
  }
  for (const d of vscodeCopilotSkills(p)) inDir(d, 'copilot', 'global', 'built in (VS Code)');
  // skills VS Code extensions give Copilot: "contributes": { "chatSkills": [{ "path": "./…/SKILL.md" }] } in their package.json
  for (const ext of extensionDirs(p)) {
    const pkg = json(join(ext, 'package.json')), list = pkg?.contributes?.chatSkills;
    if (!Array.isArray(list)) continue;
    const who = typeof pkg.displayName === 'string' && !pkg.displayName.startsWith('%') ? pkg.displayName : `${pkg.publisher}.${pkg.name}`;
    for (const s of list) if (typeof s?.path === 'string') { const f = join(ext, s.path); if (f.startsWith(ext)) read(f, 'copilot', 'global', `extension ${who}`.slice(0, 80)); }
  }
  for (const d of agentHostPlugins(p)) for (const f of walk(d.dir, n => n === 'SKILL.md', 4)) read(f, 'copilot', 'global', `plugin ${d.name} (built in, ${d.editor})`);
  // Gemini CLI extensions and Antigravity plugins carry skills/<name>/SKILL.md
  for (const [root, agent, kind] of [[join(p.gemini, 'extensions'), 'gemini', 'extension'], [join(p.gemini, 'config', 'plugins'), 'antigravity', 'plugin']] as const)
    for (const e of ls(root)) inDir(join(root, e, 'skills'), agent, 'global', `${kind} ${e}`);
  for (const { path } of db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[])
    for (const s of projectSkills(path)) inDir(s.dir, s.agent, path, 'project', s.readBy);
  // and any other skill in an agent's folders, in a place no reader above knows (sweep.ts). A copy of one it already
  // has is not another, and one inside a skill's or pack's own folder is part of that
  { const had = new Set([...seen].map(normPath)), has = new Set(out.map(s => `${s.agent}|${s.scope}|${s.name}`)), whole = new Set(out.map(s => normPath(s.pack && isDir(s.path) ? s.path : dirname(s.path))));
    const partOf = (f: string) => { for (let d = dirname(dirname(f)); dirname(d) !== d; d = dirname(d)) if (whole.has(normPath(d))) return true; return false; };
    for (const f of swept.files) if (f.kind === 'skill' && !f.idle && !had.has(normPath(f.path))) {
      if (partOf(f.path)) { seen.add(f.path); continue; }
      const n = out.length; read(f.path, f.agent, f.scope, f.source); const s = out[n]; if (!s) continue;
      if (has.has(`${s.agent}|${s.scope}|${s.name}`)) { out.pop(); continue; }
      has.add(`${s.agent}|${s.scope}|${s.name}`);
      if (f.readBy) s.readBy = f.readBy; } }
  // the same skill from a plugin's cache and its marketplace copy: one entry
  // (Cowork's own copy is a skill of its own: Claude Code doesn't load it)
  const dup = new Set<string>(), uniq = out.filter(s => { const k = `${s.agent}|${s.scope}|${s.name}|${s.pack ? s.path : s.source.endsWith(`(${COWORK})`)}`; return !dup.has(k) && !!dup.add(k); });
  // Uses: the log is read once, and each skill call counts for the name it gives, in its target or its input. Copilot calls the tool skill; a plugin's skill is plugin:name
  const used = new Map<string, { n: number; last: number | null }>();
  for (const e of db.prepare("SELECT e.target, e.detail, e.ts, s.agent FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' AND e.tool IN ('Skill', 'skill', 'SKILL')").all() as any[]) {
    const names = new Set<string>();
    for (const v of [e.target ?? '', ...[...String(e.detail ?? '').matchAll(/"skill":"([^"]*)"/gi)].map(m => m[1])]) for (let n = v.toLowerCase(); n; ) { names.add(n); const i = n.indexOf(':'); n = i < 0 ? '' : n.slice(i + 1); }
    for (const [s, has] of packs) if (s.agent === e.agent && [...names].some(n => has.has(n))) { s.uses++; if (e.ts != null) s.lastUsed = Math.max(s.lastUsed ?? e.ts, e.ts); } // a pack's: only by the agent it is for
    for (const n of names) { const u = used.get(n) ?? used.set(n, { n: 0, last: null }).get(n)!; u.n++; if (e.ts != null) u.last = Math.max(u.last ?? e.ts, e.ts); }
  }
  for (const s of uniq) if (!s.pack) { const u = used.get(s.name.toLowerCase()); if (u) { s.uses = u.n; s.lastUsed = u.last; } }
  return uniq.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
}
