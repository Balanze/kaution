// Agents KAUTION has no entry for: a new one you just installed. Nothing here knows a name. An agent is recognised by what
// it leaves behind: conversations between you and a model, or its program together with its own settings. Its logs are then
// read by shape (who spoke, which tool ran, how many tokens), and its connectors, skills, hooks and limits by the
// spellings agents share. An agent with an entry of its own is left to that entry, which knows it better.
import { connectorTool } from './names.ts';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative } from 'node:path';
import type { Db } from './db.ts';
import { under, samePath } from './paths.ts';
import { entries, fileText, statOf } from './disk.ts';
import { who } from '../web/ui.js';
import { isBrowserFolder, isBrowserName } from './browsers.ts';
import { VSCODE_BUILDS } from './platform.ts';
import { type Ctx, type Parsed, type Provider, type Rec, ctxOf, cols, est, isDir, isFile, json, jsonl, ls, ms, n, parseMaybe, pathOf, scanGeneric, sidOf, sqlite, textOf } from './sources/generic.ts';
import { PROVIDERS, CLAUDE_LIKE, PENDING } from './sources/others.ts';
import { scanClaude } from './sources/claude-code.ts';
import { scanCodex } from './sources/codex.ts';
import { scanCopilot } from './sources/copilot.ts';
import { agentHome, globalMcp, globalSkills, projectMcp, projectSkills, type Fmt, type McpSpot, type SkillSpot, type Where } from './surfaces.ts';
import { parseJson, pick, tomlServers, yaml } from './inventory.ts';

// engines: many new agents are built on Claude Code, Codex or Copilot and keep that one's logs in their own folder. Those are
// read by its full reader, then named for the agent they belong to.
export type Engine = { kind: 'claude' | 'codex' | 'copilot'; home: string };
// host: the agent whose engine it runs on ("copilot"), when its files say so. dirs: its own folders. logs: files that hold conversations. dots: its folder's name inside a project (".nova").
export type Newcomer = { id: string; name: string; dirs: string[]; logs: string[]; engines: Engine[]; programs: string[]; dots: string[]; mcp: McpSpot[]; skills: SkillSpot[]; packs: Pack[]; configs: string[]; host?: string };
export type Pack = { dir: string; files: string[] }; // a group of skills that comes as one, and each skill's SKILL.md

// "NovaAgent", ".nova-agent" and "nova_agent" are one agent
export const slugOf = (s: string) => s.replace(/^\.+/, '').replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z\d]+/g, '-').replace(/^-|-$/g, '').replace(/-cli$/, '');

// Folders that are never an agent's: keys and cloud logins (never opened), package managers, KAUTION itself. Browsers: browsers.ts
const NOT = new Set(['ssh', 'gnupg', 'aws', 'azure', 'azd', 'kube', 'docker', 'password-store', 'gcloud', 'kaution', 'agents', 'config', 'local', 'cache', 'trash', 'npm', 'npm-cache', 'nvm', 'cargo', 'rustup', 'dotnet', 'nuget',
  'gradle', 'm2', 'pyenv', 'conda', 'git', 'vscode', 'vscode-insiders', 'vscode-oss', 'vscode-shared', 'vscode-server', 'microsoft', 'google', 'mozilla', 'brave-software', 'chromium', 'packages', 'temp', 'programs', 'application-data',
  'temporary-internet-files', 'history', 'crash-dumps', 'd3dscache', 'package-cache', 'virtual-store', 'one-drive', 'apple', '1password', 'bitwarden', 'keepass-xc', 'signal', 'whats-app']);
const NOISE = /^(github|gh|git|cli|desktop|data|updater|sdk|app|nodejs|\d+p?|[\da-f]{20,})$/; // "copilot-desktop-gh-2" is still Copilot
const SKIP = new Set(['node_modules', '.git', 'cache', 'code cache', 'gpucache', 'indexeddb', 'local storage', 'session storage', 'service worker', 'blob_storage', 'partitions', 'crashpad', 'logs', 'log', 'tmp', 'temp', 'bin', 'extensions',
  'backups', 'backup', 'file-history', 'snapshots', 'marketplaces', 'dist', 'venv', '.venv', 'site-packages', 'workspacestorage']);
const TALK = /session|conversation|chat|histor|thread|transcript|project|task|message|rollout|trajector/i, LOG = /\.(jsonl|ndjson|json)$/i, BASE = /\.(db|sqlite3?|vscdb)$/i;
const CONFIG = /^((?:[\w-]*[-_.])?mcp(?:[-_]?(?:config|servers|settings))?|settings(\.local)?|config|hooks|permissions)\.(jsonc?|toml|ya?ml)$/i, INSTRUCTIONS = /^(AGENTS|RULES|INSTRUCTIONS|MEMORY)\.md$/i;
const KEYS = ['mcpServers', 'mcp_servers', 'mcp.servers', 'servers', 'mcp', 'context_servers', 'extensions'];
const fmtOf = (f: string): Fmt => /\.toml$/i.test(f) ? 'toml' : /\.ya?ml$/i.test(f) ? 'yaml' : 'json';
export const read = (f: string): any => { if ((statOf(f)?.size ?? Infinity) > 2 << 20) return null; const t = fileText(f); if (t == null) return null; return fmtOf(f) === 'toml' ? { mcp_servers: tomlServers(t) } : fmtOf(f) === 'yaml' ? yaml(t) : parseJson(t); };
const isServer = (v: any) => v && typeof v === 'object' && ['command', 'cmd', 'url', 'uri', 'serverUrl', 'httpUrl', 'builtin'].some(k => k in v); // builtin: comes with the agent, so its settings name no program
const keyOf = (f: string) => { const d = read(f); return d && typeof d === 'object' ? KEYS.find(k => { const v = pick(d, k); return v && typeof v === 'object' && Object.values(v).some(isServer); }) : undefined; };

// The folders that hold skills (<folder>/<skill>/SKILL.md) in and below a skills folder: some group them ("skills/team/<skill>").
// A group with a skills folder of its own ("skills/kit/content/<pack>/skills/<skill>") is a pack, kept as one: a library can
// hold thousands. Hidden folders are the agent's own staging and trash.
const foldersIn = (d: string) => (entries(d) ?? []).filter(e => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink() && isDir(join(d, e.name)))).map(e => e.name);
const packed = (d: string, deep = 4): string[] => foldersIn(d).flatMap(x => { const f = join(d, x, 'SKILL.md'); return isFile(f) ? [f] : deep ? packed(join(d, x), deep - 1) : []; });
const anySkill = (d: string, deep = 4): boolean => foldersIn(d).some(x => isFile(join(d, x, 'SKILL.md')) || deep > 0 && anySkill(join(d, x), deep - 1));
// Listed again when its folder changes, or after half an hour (a change deeper down)
const packsRead = new Map<string, { at: number; read: number; files: string[] }>();
function packFiles(d: string): string[] {
  let at = 0; try { at = statSync(d).mtimeMs; } catch { return []; }
  const had = packsRead.get(d); if (had?.at === at && Date.now() - had.read < 30 * 60_000) return had.files;
  const files = packed(d); packsRead.set(d, { at, read: Date.now(), files }); return files;
}
function skillsIn(d: string, deep = 4): { dirs: string[]; packs: Pack[] } {
  const kids = foldersIn(d), has = new Set(kids.filter(x => isFile(join(d, x, 'SKILL.md')))), out = { dirs: has.size ? [d] : [], packs: [] as Pack[] };
  if (deep) for (const x of kids.filter(x => !has.has(x)).slice(0, 1000)) {
    const at = join(d, x), own = foldersIn(at).find(k => /^skills$/i.test(k)), held = own ? join(at, own) : null;
    if (held && anySkill(held)) out.packs.push({ dir: at, get files() { return packFiles(held); } }); // listed when asked for: a pack can hold thousands
    else if (!own) { const r = skillsIn(at, deep - 1); out.dirs.push(...r.dirs); out.packs.push(...r.packs); }
  }
  return out;
}

// What is in one folder, looked at no deeper and no longer than needed: names only. deep: folders below which only talk is followed.
function look(root: string, deep: number) {
  const logs: string[] = [], bases: string[] = [], configs: string[] = [], skills: string[] = []; let dirs = 0, told = false;
  const queue: [string, number][] = [[root, 0]];
  while (queue.length && dirs < 1500 && logs.length < 5000) {
    const [d, depth] = queue.shift()!; dirs++;
    const inTalk = TALK.test(relative(root, d));
    const es = entries(d); if (!es || isBrowserFolder(es.map(e => e.name))) continue; // an agent can keep a browser of its own in here too
    for (const e of es) {
      const f = join(d, e.name);
      if (e.isDirectory()) {
        if (/^skills$/i.test(e.name)) { skills.push(f); continue; }
        if (!SKIP.has(e.name.toLowerCase()) && depth < 7 && (depth < deep || inTalk || TALK.test(e.name))) queue.push([f, depth + 1]);
      } else if (!e.isFile()) continue;
      else if (CONFIG.test(e.name) && depth <= 2) configs.push(f);
      else if (/^hooks$/i.test(basename(d)) && LOG.test(e.name)) configs.push(f);
      else if (LOG.test(e.name) && (inTalk || TALK.test(e.name)) && !/^(package(-lock)?|tsconfig|manifest|index)\.json$/i.test(e.name)) logs.push(f);
      else if (BASE.test(e.name) && depth <= 3) bases.push(f);
      else if (depth === 0 && INSTRUCTIONS.test(e.name)) told = true;
    }
  }
  const found = skills.map(s => skillsIn(s));
  return { logs, bases, configs, skills: found.flatMap(f => f.dirs), packs: found.flatMap(f => f.packs), told };
}

// Whose format a log is in, by where it is and how it starts, and the folder that engine takes as its home
function engineOf(f: string): Engine | null {
  const s = f.split(/[\\/]/), up = (name: string) => { const i = s.lastIndexOf(name); return i > 0 ? f.slice(0, s.slice(0, i).join('/').length) : null; }, n = basename(f);
  const kind = n === 'events.jsonl' ? 'copilot' : /^rollout-.*\.jsonl$/.test(n) ? 'codex' : n.endsWith('.jsonl') && s.at(-3) === 'projects' ? 'claude' : null; if (!kind) return null;
  const home = up(kind === 'copilot' ? 'session-state' : kind === 'codex' ? 'sessions' : 'projects'); if (!home) return null;
  let top = ''; try { const h = openSync(f, 'r'), b = Buffer.alloc(8192); try { top = b.toString('utf8', 0, readSync(h, b, 0, 8192, 0)); } finally { closeSync(h); } } catch { return null; }
  return (kind === 'copilot' ? /"type"\s*:\s*"session\.start"/ : kind === 'codex' ? /"session_meta"/ : /"sessionId"[\s\S]*"parentUuid"|"parentUuid"[\s\S]*"sessionId"/).test(top) ? { kind, home } : null;
}

// Which agent's engine this one runs on, even before it has a log: a folder of its own laid out like that agent's home, or
// that agent's package inside its program. Only when there is one answer.
const LAYOUT: [string, RegExp, string][] = [['copilot', /./, 'session-state'], ['codex', /codex/i, 'sessions'], ['claude-code', /claude/i, 'projects']];
const PACKAGES: [string, string[]][] = [['copilot', ['@github/copilot', '@github/copilot-sdk']], ['codex', ['@openai/codex', '@openai/codex-sdk']], ['claude-code', ['@anthropic-ai/claude-code', '@anthropic-ai/claude-agent-sdk']]];
function hostOf(a: Newcomer): string | undefined {
  const one = (l: string[]) => new Set(l).size === 1 ? l[0] : undefined;
  const subs = (d: string, n: number): string[] => [d, ...(n ? ls(d).filter(x => !SKIP.has(x.toLowerCase())).map(x => join(d, x)).filter(isDir).slice(0, 200).flatMap(x => subs(x, n - 1)) : [])];
  const homes = a.dirs.flatMap(d => subs(d, 2)), mods = a.programs.filter(isDir).flatMap(p => [[], ['resources', 'app'], ['resources', 'app.asar.unpacked'], ['Contents', 'Resources', 'app'], ['Contents', 'Resources', 'app.asar.unpacked']].map(s => join(p, ...s, 'node_modules')));
  return one(a.engines.map(e => e.kind === 'claude' ? 'claude-code' : e.kind)) ?? one(LAYOUT.filter(([, name, inside]) => homes.some(h => name.test(basename(h)) && isDir(join(h, inside)))).map(l => l[0]))
    ?? one(PACKAGES.filter(([, names]) => mods.some(m => names.some(n => isDir(join(m, n))))).map(p => p[0]));
}

// Do these files hold a person and a model talking? A few of the newest are opened to see.
const newest = (l: string[], k: number) => l.map(f => { try { return [statSync(f).mtimeMs, f] as const; } catch { return [0, f] as const; } }).sort((a, b) => b[0] - a[0]).slice(0, k).map(x => x[1]);
const SAMPLE = 400; // rows of a database read to see whether it holds a conversation
function talks(files: string[], root: string): boolean {
  const recs = newest(files, 12).flatMap(f => { try { return parse(f, 'x', root, SAMPLE).flatMap(p => p.recs); } catch { return []; } });
  return recs.some(r => r.k === 'prompt') && recs.some(r => r.k === 'reply' || r.k === 'tool');
}

// An editor's extension keeps its own things in a folder of its own there: the editor being known says nothing about it
const STORE = /^(.*[\\/]globalStorage[\\/])[^\\/]+/i;
// Extensions of listed agents that keep their sessions elsewhere, so neither the name nor the folder says whose they are
const KNOWN_EXT = new Set(['anthropic.claude-code', 'openai.chatgpt', 'github.copilot', 'github.copilot-chat', ...[...PROVIDERS, ...CLAUDE_LIKE, ...PENDING].filter(p => !p.roots(ctxOf('/', 'linux', {})).some(r => STORE.test(r[0]))).flatMap(p => (p as { ext?: string[] }).ext ?? [])]);
const known = (c: Ctx, w: Where) => {
  const all = [...PROVIDERS, ...CLAUDE_LIKE, ...PENDING], spots = [...globalMcp(w).map(s => s.file), ...globalSkills(w).map(s => s.dir)].map(x => STORE.exec(x)?.[0] ?? agentHome(x, w.home));
  const key = (p: string) => c.os === 'win32' ? p.replace(/\//g, '\\').toLowerCase() : p;
  const paths = [w.claude, w.codex, w.copilot, w.gemini, ...spots, ...all.flatMap(p => p.roots(c).map(r => r[0]))].filter(p => key(p) !== key(w.home)).map(key);
  const names = new Set(['claude', 'claude-code', 'claude-desktop', 'claude-cowork', 'codex', 'copilot', 'antigravity', 'gemini', 'agent-server', ...all.flatMap(p => [p.id, p.name, ...(p.cli ?? []), ...(p.apps ?? [])]).map(slugOf), ...VSCODE_BUILDS.map(slugOf)]);
  // a folder of a known agent, one inside it, or (outside the shared parents) one that holds it
  return (dir: string) => { const d = key(dir), s = slugOf(basename(dir)), core = s.split('-').filter(t => !NOISE.test(t)).join('-'), store = STORE.exec(dir)?.[1], near = store ? paths.filter(p => p.startsWith(key(store))) : paths;
    if (store && KNOWN_EXT.has(basename(dir).toLowerCase())) return true;
    return names.has(s) || names.has(core) || near.some(p => p === d || d.startsWith(p + (c.os === 'win32' ? '\\' : '/')) || p.startsWith(d + (c.os === 'win32' ? '\\' : '/'))); };
};

function find(w: Where): Newcomer[] {
  const c = ctxOf(w.home, w.os, w.env), mine = known(c, w), by = new Map<string, Newcomer>();
  const at = (dir: string, only: (n: string) => boolean, deep: number) => ls(dir).filter(x => only(x) && !NOT.has(slugOf(x)) && !isBrowserName(slugOf(x)) && slugOf(x)).map(x => ({ dir: join(dir, x), id: slugOf(x), deep, there: false }));
  const appData = w.os === 'win32' ? [w.env.APPDATA ?? join(w.home, 'AppData', 'Roaming'), w.env.LOCALAPPDATA ?? join(w.home, 'AppData', 'Local')] : w.os === 'darwin' ? [join(w.home, 'Library', 'Application Support')] : [];
  // an editor extension's own storage: there means the extension wrote it, so it is installed or was
  const inEditors = [...new Set([...c.editors, ...(appData.length ? appData : [c.config]).flatMap(d => ls(d).map(x => join(d, x, 'User')))])].map(e => join(e, 'globalStorage')).flatMap(g => ls(g).filter(x => x.includes('.')).map(x => ({ dir: join(g, x), id: slugOf(x.slice(x.indexOf('.') + 1)), deep: 2, there: true })));
  const places = [...at(w.home, x => x.startsWith('.'), 3), ...at(c.config, () => true, 3), ...at(c.data, () => true, 3), ...appData.flatMap(d => at(d, () => true, 2)), ...inEditors];
  const path = (w.env.PATH ?? w.env.Path ?? '').split(delimiter).filter(Boolean); // as this machine writes it
  // apps installed on the machine this runs on; a made-up home has none of its own
  const apps = (w.apps ?? []).flatMap(d => ls(d).map(x => ({ id: slugOf(x.replace(/\.app$/, '')), path: join(d, x) })));
  let bins: Map<string, string> | null = null; // every program on PATH by name, listed once and only when asked for
  const program = (id: string) => { bins ??= new Map(path.flatMap(d => ls(d).filter(f => w.os !== 'win32' || /\.(exe|cmd|bat)$/i.test(f)).map(f => [slugOf(f.replace(/\.(exe|cmd|bat)$/i, '')), join(d, f)] as [string, string])).reverse());
    return bins.get(id) ?? apps.find(a => a.id === id || a.id.endsWith('-' + id))?.path ?? bins.get(id.replace(/-(agent|code|ai)$/, '')); };
  for (const x of places) {
    if (!isDir(x.dir) || mine(x.dir)) continue;
    const s = look(x.dir, x.deep), engines: Engine[] = [];
    for (const f of s.logs) if (!engines.some(e => under(f, e.home))) { const e = engineOf(f); if (e) engines.push(e); }
    const rest = s.logs.filter(f => !engines.some(e => under(f, e.home))), logs = engines.length ? [] : talks(rest, x.dir) ? rest : s.bases.filter(f => talks([f], x.dir)), bin = program(x.id);
    const mcp = s.configs.flatMap(f => { const key = keyOf(f); return key ? [{ agent: x.id, file: f, fmt: fmtOf(f), key } as McpSpot] : []; });
    // settings alone prove nothing: installers of skills and connectors leave those for agents you don't have
    if (!logs.length && !engines.length && !((bin || x.there) && (mcp.length || s.skills.length || s.packs.length || s.told))) continue;
    const a = by.get(x.id) ?? by.set(x.id, { id: x.id, name: who(x.id), dirs: [], logs: [], engines: [], programs: [], dots: [], mcp: [], skills: [], packs: [], configs: [] }).get(x.id)!;
    a.dirs.push(x.dir); a.logs.push(...logs); a.engines.push(...engines); a.mcp.push(...mcp); a.configs.push(...s.configs); a.packs.push(...s.packs); a.skills.push(...s.skills.map(dir => ({ agent: x.id, dir })));
    if (bin && !a.programs.includes(bin)) a.programs.push(bin);
    const dot = basename(x.dir).startsWith('.') ? basename(x.dir) : '.' + x.id; if (!a.dots.includes(dot)) a.dots.push(dot);
  }
  for (const a of by.values()) a.host = hostOf(a);
  return [...by.values()];
}

// Looked for once a minute at most: a scan runs every second or so while an agent works
const kept = new Map<string, { at: number; list: Newcomer[] }>();
export function newcomers(w: Where, maxAge = 60_000): Newcomer[] {
  const k = `${w.home}|${w.os}|${w.claude}`, had = kept.get(k);
  if (had && Date.now() - had.at < maxAge) return had.list;
  const list = find(w); kept.set(k, { at: Date.now(), list }); return list;
}
// What a newcomer keeps inside a project, in the folder named like its own (".nova/mcp.json", ".nova/skills")
export const inProject = (a: Newcomer, dir: string): { mcp: McpSpot[]; skills: SkillSpot[]; packs: Pack[]; configs: string[] } => {
  const out = { mcp: [] as McpSpot[], skills: [] as SkillSpot[], packs: [] as Pack[], configs: [] as string[] };
  for (const d of a.dots) {
    const root = join(dir, d); if (!isDir(root) || a.dirs.some(x => samePath(x, root))) continue; // work done in the home folder: that is the agent's own folder, not the project's
    const s = look(root, 2); out.configs.push(...s.configs); out.packs.push(...s.packs); out.skills.push(...s.skills.map(x => ({ agent: a.id, dir: x })));
    for (const f of s.configs) { const key = keyOf(f); if (key) out.mcp.push({ agent: a.id, file: f, fmt: fmtOf(f), key }); }
  }
  return out;
};

// Agents whose sessions are read but whose connector settings have no place in surfaces.ts: looked for in their own folders,
// the way a new agent's are, and in the folder named like theirs inside a project
const looked = new Map<string, { at: number; list: Newcomer[] }>();
export function unlisted(w: Where, maxAge = 60_000): Newcomer[] {
  const k = `${w.home}|${w.os}|${w.claude}`, had = looked.get(k); if (had && Date.now() - had.at < maxAge) return had.list;
  const c = ctxOf(w.home, w.os, w.env), listed = new Set([...globalMcp(w), ...projectMcp(w.home)].flatMap(s => [s.agent, ...(s.readBy ?? [])])), by = new Map<string, Newcomer>();
  for (const p of [...PROVIDERS, ...CLAUDE_LIKE, ...PENDING]) if (!listed.has(p.id)) {
    const dirs = [...new Set([...p.roots(c).map(r => /[\\/]globalStorage[\\/]/.test(r[0]) ? r[0] : under(r[0], c.data) ? join(c.data, relative(c.data, r[0]).split(/[\\/]/)[0]) : agentHome(r[0], w.home)), join(c.config, p.id), join(w.home, '.' + p.id)])].filter(d => isDir(d) && !samePath(d, w.home) && !samePath(d, c.config) && !samePath(d, c.data));
    const a = by.get(p.id) ?? by.set(p.id, { id: p.id, name: p.name, dirs: [], logs: [], engines: [], programs: [], dots: ['.' + p.id], mcp: [], skills: [], packs: [], configs: [] }).get(p.id)!;
    for (const d of dirs) { a.dirs.push(d); if (basename(d).startsWith('.') && !a.dots.includes(basename(d))) a.dots.push(basename(d));
      for (const f of look(d, 2).configs) { const key = keyOf(f); if (key && !a.mcp.some(m => m.file === f)) a.mcp.push({ agent: p.id, file: f, fmt: fmtOf(f), key }); } }
  }
  const list = [...by.values()]; looked.set(k, { at: Date.now(), list }); return list;
}

// Settings files of every agent whose settings have no reader of their own, listed or new, for hooks and limits
const OWN = new Set(['claude-code', 'claude-desktop', 'codex', 'copilot', 'gemini', 'antigravity', 'shared']);
export function settingsOf(w: Where, projects: string[]): { agent: string; scope: string; file: string }[] {
  const out: { agent: string; scope: string; file: string }[] = [], seen = new Set<string>();
  const add = (agent: string, scope: string, file: string) => { if (!seen.has(file)) { seen.add(file); out.push({ agent, scope, file }); } };
  const list = newcomers(w);
  for (const a of list) { for (const f of a.configs) add(a.id, 'global', f); for (const d of projects) for (const f of inProject(a, d).configs) add(a.id, d, f); }
  const near = (agent: string, scope: string, dir: string) => { for (const f of ls(dir)) if (CONFIG.test(f)) add(agent, scope, join(dir, f)); for (const f of ls(join(dir, 'hooks'))) if (LOG.test(f)) add(agent, scope, join(dir, 'hooks', f)); };
  for (const s of [...globalMcp(w).map(m => ({ agent: m.agent, at: m.file })), ...globalSkills(w).map(k => ({ agent: k.agent, at: k.dir }))]) if (!OWN.has(s.agent)) { near(s.agent, 'global', agentHome(s.at, w.home)); if (isFile(s.at)) add(s.agent, 'global', s.at); }
  for (const d of projects) for (const s of [...projectMcp(d).map(m => ({ agent: m.agent, at: m.file })), ...projectSkills(d).map(k => ({ agent: k.agent, at: k.dir }))]) if (!OWN.has(s.agent)) {
    const top = relative(d, s.at).split(/[\\/]/); if (top.length > 1) near(s.agent, d, join(d, top[0])); else if (isFile(s.at)) add(s.agent, d, s.at); }
  return out;
}

// ---------- Reading a conversation by its shape ----------
const YOU = /^(user|human|prompt)([._-](message|input|prompt))?$/i, MODEL = /^(assistant|model|ai|agent|bot|gemini|response)([._-](message|response))?$/i, CALL = /^(tool_use|tool_call|toolcall|tool-call|function_call|functioncall|custom_tool_call)$/i, RESULT = /^(tool_result|tool-result|toolresult|function_call_output|tool_response|function_response)$/i;
const FOLDER = ['cwd', 'workdir', 'working_directory', 'workingDirectory', 'workspace', 'workspacePath', 'workspace_path', 'workspaceFolder', 'projectPath', 'project_path', 'projectRoot', 'project_root', 'directory', 'project', 'root'];
const SID = ['sessionId', 'session_id', 'sessionID', 'conversationId', 'conversation_id', 'conversationID', 'threadId', 'thread_id', 'chat_id', 'chatId'];
const LISTS = ['messages', 'history', 'conversation', 'turns', 'chat', 'items', 'events', 'entries', 'transcript', 'requests'];
const obj = (v: any) => v && typeof v === 'object' && !Array.isArray(v) ? v : null;
const first = (o: any, keys: string[]) => { for (const k of keys) if (o?.[k] != null && o[k] !== '') return o[k]; return undefined; };
const levels = (o: any) => [o, obj(o?.payload), obj(o?.data), obj(o?.message), obj(o?.metadata), obj(o?.meta), obj(o?.info), obj(o?.session)].filter(Boolean);
const any = (o: any, keys: string[]) => { for (const l of levels(o)) { const v = first(l, keys); if (v !== undefined) return v; } return undefined; };
const when = (o: any) => { const v = any(o, ['timestamp', 'ts', 'time', 'createdAt', 'created_at', 'created', 'date', 'startTime']); return obj(v) ? ms(v.created ?? v.start ?? null) : v === undefined ? null : ms(v); };
const folder = (o: any): string | null => { for (const l of levels(o)) for (const k of FOLDER) { const p = pathOf(l[k]); if (p && (isAbsolute(p) || /^[A-Za-z]:[\\/]|^\//.test(p))) return p; } return null; };
const TOK = { input: ['input_tokens', 'prompt_tokens', 'inputTokens', 'promptTokens', 'promptTokenCount', 'input', 'prompt'], output: ['output_tokens', 'completion_tokens', 'outputTokens', 'completionTokens', 'candidatesTokenCount', 'output', 'completion'],
  cacheRead: ['cache_read_input_tokens', 'cached_input_tokens', 'cacheReadTokens', 'cachedTokens', 'cached', 'cacheRead'], cacheWrite: ['cache_creation_input_tokens', 'cacheWriteTokens', 'cacheWrite'] };
const NOTE = /^\s*<(environment_context|environment_details|system-reminder|user_instructions|permissions)/i; // what the agent adds in your name

// One entry of a log as records. Null when nobody speaks in it.
function entry(o: any, id: string, calls: Map<string, Extract<Rec, { k: 'tool' }>>): Rec[] {
  const out: Rec[] = [], ts = when(o), b = [obj(o.message), obj(o.payload), obj(o.data), o].find(x => x && (x.role || x.content || x.parts)) ?? o;
  const kind = String(first(b, ['role', 'sender', 'author']) ?? (b !== o || typeof o.message === 'string' || o.content || o.text || o.parts ? o.type ?? o.kind ?? '' : '')), said = first(b, ['content', 'parts', 'text']) ?? (typeof o.message === 'string' ? o.message : undefined), parts = Array.isArray(said) ? said : [];
  const call = (x: any, i: number) => {
    const f = obj(x.function) ?? obj(x.functionCall) ?? x, name = first(f, ['name', 'tool', 'toolName', 'tool_name']) ?? first(x, ['toolName', 'tool_name']); if (typeof name !== 'string') return;
    const r = { k: 'tool' as const, id: `${id}:t${i}`, ts, name: connectorTool(name, { ...x, ...f, toolName: name }), args: parseMaybe(first(f, ['input', 'arguments', 'args', 'parameters']) ?? first(x, ['input', 'args'])) }; out.push(r);
    const key = first(x, ['id', 'call_id', 'callId', 'toolCallId', 'tool_call_id']); if (key) calls.set(String(key), r); if (x.result !== undefined || x.output !== undefined) done(x, r);
  };
  const done = (x: any, r = calls.get(String(first(x, ['tool_use_id', 'call_id', 'callId', 'toolCallId', 'tool_call_id', 'id']) ?? ''))) => { if (r) { r.output = x.output ?? x.result ?? x.content ?? x.response ?? x.functionResponse; r.end = ts ?? r.ts; r.failed = !!(x.is_error ?? x.isError ?? x.error ?? (x.success === false || x.status === 'error' || x.status === 'failed')); } };
  let i = 0;
  for (const p of parts) if (obj(p)) { if (CALL.test(p.type ?? '') || p.functionCall) call(p, i++); else if (RESULT.test(p.type ?? '')) done(p); }
  for (const l of [b.tool_calls, b.toolCalls, b.toolRequests, o === b ? null : o.toolCalls]) if (Array.isArray(l)) for (const x of l) if (obj(x)) call(x, i++);
  for (const x of [o, obj(o.payload), obj(o.data)]) if (x && typeof x.type === 'string') { if (CALL.test(x.type)) call(x, i++); else if (RESULT.test(x.type)) done(x); }
  if (/^(tool|function)$/i.test(kind)) { done(b); return out; }
  const text = textOf(said).trim();
  if (text && YOU.test(kind) && !NOTE.test(text)) out.unshift({ k: 'prompt', id, ts, text });
  else if (text && MODEL.test(kind)) out.unshift({ k: 'reply', id, ts, text });
  const u = any(o, ['usage', 'usageMetadata', 'tokenUsage', 'token_usage', 'tokens']);
  if (obj(u)) {
    const t = (k: keyof typeof TOK) => n(first(u, TOK[k])), input = t('input'), output = t('output');
    // counted where the model speaks or an entry is about usage; other entries repeat running totals
    if ((input || output) && (MODEL.test(kind) || /usage/i.test(String(o.type ?? '')))) out.push({ k: 'usage', id: `${id.slice(0, id.indexOf('|'))}|u${b !== o && typeof b.id === 'string' ? b.id : id}`, ts, model: typeof any(o, ['model', 'modelId', 'model_id']) === 'string' ? any(o, ['model', 'modelId', 'model_id']) : null, input, output, cacheRead: t('cacheRead'), cacheWrite: t('cacheWrite') });
  }
  return out;
}

function session(agent: string, sid: string, file: string, head: any, list: any[]): Parsed {
  const id = sidOf(agent, sid), calls = new Map(), recs = list.flatMap((o, i) => obj(o) ? entry(o, `${id}|${file}:${i}`, calls) : []);
  // an agent that records no tokens: estimated from the text, and marked so
  if (!recs.some(r => r.k === 'usage')) { let asked = ''; for (const r of [...recs]) if (r.k === 'prompt') asked += r.text; else if (r.k === 'reply') { recs.push({ k: 'usage', id: `${r.id}:e`, ts: r.ts, input: est(asked), output: est(r.text), estimated: true }); asked = ''; } }
  const all = [head, ...list.slice(0, 50)].filter(obj), title = first(head, ['title', 'name', 'summary']), model = all.map(o => any(o, ['model', 'modelId', 'model_id'])).find(m => typeof m === 'string');
  return { sid: id, cwd: all.map(folder).find(Boolean) ?? null, title: typeof title === 'string' ? title : null, model: model ?? null, started: head ? when(head) : null, recs };
}

export function parse(file: string, agent: string, root: string, rows = 200_000): Parsed[] {
  const rel = relative(root, file).replace(/\\/g, '/'), own = rel.replace(/\.\w+$/, '');
  if (BASE.test(file)) return fromBase(file, agent, rel, rows);
  if (statSync(file).size > 128 << 20) return [];
  const lines = /l$|ndjson$/i.test(extname(file)), doc = lines ? jsonl(file) : json(file);
  if (!doc || typeof doc !== 'object') return [];
  const build = (d: any, name: string): Parsed[] => {
    const key = Array.isArray(d) ? null : LISTS.find(k => Array.isArray(d[k]) && d[k].some(obj)), list: any[] = Array.isArray(d) ? d : key ? d[key] : [d], head = key ? d : lines ? list.find(o => obj(o) && (folder(o) || any(o, SID))) ?? null : null;
    if (Array.isArray(d) && !lines && d.length && d.every(o => obj(o) && LISTS.some(k => Array.isArray(o[k])))) return d.flatMap((o, i) => build(o, `${name}#${o.id ?? i}`)); // one file, every conversation
    const sid = any(head ?? list.find(obj), SID) ?? (key && typeof d.id === 'string' ? d.id : undefined), p = session(agent, String(sid ?? name), rel, head, list);
    // your prompts alone are a list of what you typed, kept again elsewhere; a single message is one of many files
    return list.length > 1 && !p.recs.some(r => r.k === 'reply' || r.k === 'tool') ? [] : [p];
  };
  return build(doc, own);
}

// A database with a table of messages: a column that says who spoke, or a column of JSON that does
function fromBase(file: string, agent: string, rel: string, rows: number): Parsed[] {
  return sqlite(file, db => {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as any[]).map(r => String(r.name)).filter(t => /^\w+$/.test(t)).map(t => ({ t, c: cols(db, t) as Set<string> }));
    const folders = new Map<string, any>();
    for (const { t, c } of tables) if (c.has('id') && FOLDER.some(f => c.has(f)) && !c.has('role')) for (const r of db.prepare(`SELECT * FROM ${t} LIMIT ${Math.min(rows, 20_000)}`).all() as any[]) folders.set(String(r.id), r);
    for (const { t, c } of tables) {
      const link = ['session_id', 'conversation_id', 'thread_id', 'chat_id', 'sessionId', 'conversationId', 'threadId'].find(k => c.has(k)), body = ['content', 'parts', 'text', 'message', 'data', 'payload'].find(k => c.has(k)), who = ['role', 'sender', 'author', 'type'].find(k => c.has(k));
      if (!link || !body || !who && !/data|message|payload/.test(body)) continue;
      const by = new Map<string, any[]>();
      for (const r of db.prepare(`SELECT * FROM ${t} ORDER BY rowid LIMIT ${rows}`).all() as any[]) {
        const o: any = { ...r }; for (const k of ['content', 'parts', 'message', 'data', 'payload', 'tool_calls', 'usage', 'metadata']) if (typeof o[k] === 'string' && /^\s*[[{]/.test(o[k])) o[k] = parseMaybe(o[k]);
        const k = String(r[link]); by.get(k)?.push(o) ?? by.set(k, [o]);
      }
      const out = [...by].map(([sid, l]) => session(agent, sid, rel, folders.get(sid) ?? null, l)).filter(p => p.recs.some(r => r.k === 'reply' || r.k === 'tool'));
      if (out.length) return out;
    }
    return [];
  }, [] as Parsed[], rows === SAMPLE ? 100 : 2000); // only looking: don't wait for a database in use
}

// Read what is new in every newcomer's logs, stored like any other agent's
export function scanNewcomers(db: Db, w: Where): { files: number; lines: number; touched: Set<string> } {
  const list = newcomers(w);
  const providers: Provider[] = list.filter(a => a.logs.length).map(a => ({ id: a.id, name: a.name, roots: () => [], parse: f => parse(f, a.id, a.dirs.find(d => !relative(d, f).startsWith('..')) ?? dirname(f)),
    // the logs seen when it was found, and any written beside them since
    files: () => [...new Set([...a.logs, ...[...new Set(a.logs.map(dirname))].flatMap(d => a.logs.some(f => LOG.test(f)) ? ls(d).filter(f => LOG.test(f) && !CONFIG.test(f)).map(f => join(d, f)) : [])])] }));
  const r = scanGeneric(db, providers, ctxOf(w.home, w.os, w.env));
  for (const a of list) for (const e of a.engines) {
    const x = e.kind === 'claude' ? scanClaude(db, e.home) : e.kind === 'codex' ? scanCodex(db, e.home) : scanCopilot(db, [], e.home), first = e.kind === 'claude' ? 'claude-code' : e.kind;
    r.files += x.files; r.lines += x.lines;
    const name = db.prepare('UPDATE sessions SET agent=? WHERE id=? AND agent=?');
    for (const sid of x.touched) { name.run(a.id, sid, first); r.touched.add(sid); }
    db.prepare('UPDATE sessions SET via=NULL WHERE agent=? AND via IS NOT NULL').run(a.id); // where the engine says it ran is not where this agent did
  }
  return r;
}
