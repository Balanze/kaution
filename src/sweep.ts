// Finds skills and connector files by what they are, wherever an agent put them, so nothing depends on this program
// already knowing the folder. surfaces.ts names the places agents document; agents also move them, add new ones and ship
// their own (Cursor's skills are in ~/.cursor/skills-cursor). This walks every agent's own folders, on any platform, for
// any agent listed or new, and the skill library and connector list take in whatever their own readers did not.
import { entries, statOf } from './disk.ts';
import { basename, dirname, join, relative } from 'node:path';
import type { Db } from './db.ts';
import { type Places, agentHostPlugins, claudeAppDirs } from './inventory.ts';
import { agentHome, globalMcp, globalSkills, projectMcp, projectNames, projectSkills } from './surfaces.ts';
import { newcomers, unlisted } from './newcomers.ts';
import { editorUserDir, VSCODE_BUILDS } from './platform.ts';
import { isDir } from './sources/generic.ts';

// idle: in a folder whose name says its contents are not in use (optional-skills, templates); reported, not listed
export type Swept = { kind: 'skill' | 'config'; path: string; root: string; agent: string; scope: string; source: string; readBy?: string[]; idle: boolean };
type Spot = { agent: string; at: string; source?: string; readBy?: string[] };

// Folders that hold logs, caches or copies, never skills or settings: not walked
const SKIP = new Set(['projects', 'file-history', 'shell-snapshots', 'session-env', 'sessions', 'archived_sessions', 'session-state', 'chats', 'logs', 'log',
  'backups', 'node_modules', '.git', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache', 'IndexedDB',
  '.trash', '.staging', 'Local Storage', 'Session Storage', 'Service Worker', 'blob_storage', 'Partitions', 'WebStorage', 'Crashpad', 'sentry', 'claude-code', 'claude-code-vm',
  'claude-code-sessions', 'vm_bundles', 'git-shadow', 'git-worktrees', 'scratch-workspaces', 'workspaceStorage', 'History', 'tmp', 'temp',
  'worktrees', // whole checkouts of your projects, each with a copy of the project's own skills
  'marketplaces', // catalogs of plugins you could install, not installed ones
  'pkg']); // the Copilot CLI's older versions; the newest is read
const IDLE = /^(optional|available|disabled|inactive|deprecated|archived?|examples?|samples?|templates?|fixtures?)([-_. ]|$)/i;
// Files that can hold MCP servers: any *mcp*.json, the config and settings files agents use, extension manifests
const MCP_FILE = /mcp.*\.jsonc?$|^claude_desktop_config\.json$|-extension\.json$/i;
const CONFIG_FILE = /^(settings|config|opencode|\.?crush|kilo|openclaw)\.(jsonc?|toml|ya?ml)$/i;
const isConfig = (n: string, path: string) => MCP_FILE.test(n) || CONFIG_FILE.test(n)
  || n === 'manifest.json' && /Claude Extensions/i.test(path) || /\.ya?ml$/i.test(n) && /[\\/]mcpServers[\\/]/.test(path);

// A library can hold thousands of skills, each a folder of its own. What is in one is remembered until the folder changes, or
// for half an hour (a change deeper down), so walking again asks once for each. A new one beside it is always seen.
const skillsRead = new Map<string, { at: number; read: number; files: string[] }>(), AGAIN = 30 * 60_000;
// seen: folders already walked, as one agent folder can be inside another
function filesIn(root: string, seen: Set<string>, depth = 10): string[] {
  const all: string[] = []; let met = 0; // met: folders left out because another walk had them
  const go = (d: string, n: number, out: string[]) => {
    if (seen.has(d.toLowerCase())) { met++; return; } seen.add(d.toLowerCase());
    const inSkills = /^skills$/i.test(basename(d));
    const es = entries(d); if (!es) return;
    for (const e of es) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (n > 0 && !SKIP.has(e.name)) { if (inSkills) kept(p, n - 1, out); else go(p, n - 1, out); } }
      else if (e.isSymbolicLink()) { const f = join(p, 'SKILL.md'); if (statOf(f)) out.push(f); } // a linked skill; links are not followed further, as they can loop
      else if (e.isFile() && (e.name === 'SKILL.md' || isConfig(e.name, p))) out.push(p);
    }
  };
  const kept = (d: string, n: number, out: string[]) => {
    const at = statOf(d)?.mtimeMs ?? 0, k = `${n}|${d}`, had = skillsRead.get(k);
    if (had && had.at === at && Date.now() - had.read < AGAIN) { out.push(...had.files); return; }
    const mine: string[] = [], was = met; go(d, n, mine); out.push(...mine);
    if (met === was) skillsRead.set(k, { at, read: Date.now(), files: mine }); else skillsRead.delete(k);
  };
  go(root, depth, all); return all;
}

const parts = (f: string) => f.split(/[\\/]/).filter(Boolean);
const alike = (a: string[], b: string[]) => { let i = 0; while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase()) i++; return i; };
const inExtension = (f: string) => /[\\/]extensions[\\/]/i.test(f) && /[\\/]\.(vscode|cursor|windsurf)[^\\/]*[\\/]extensions[\\/]/i.test(f);
const inPlugin = (f: string, root: string) => { for (let d = dirname(f); d.length > root.length && dirname(d) !== d; d = dirname(d)) if (statOf(join(d, '.claude-plugin'))) return true; return false; };
const OURS = /[/.-](bundled|built-?in)\b/i;

export type Sweep = { roots: string[]; files: Swept[]; count: number };
// One walk serves the skills, the connectors and the check: pass its result to each when they are asked for together
// maxAge: how old a result may be, for callers that ask often (the documented places are read every time all the same)
export const SWEEP_AGE = 120_000;
const last = new Map<string, { at: number; found: Sweep }>();
export function sweepAll(db: Db, p: Places, maxAge = 0): Sweep {
  const projects = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path as string);
  const key = JSON.stringify([p.home, p.os, p.claude, p.codex, p.copilot, p.gemini]), had = last.get(key);
  if (maxAge && had && Date.now() - had.at < maxAge) return had.found;
  const found = sweep(p, projects); last.set(key, { at: Date.now(), found }); return found;
}
export function sweep(p: Places, projects: string[]): Sweep {
  const local = p.env.LOCALAPPDATA ?? join(p.home, 'AppData', 'Local'), fresh = [...newcomers(p), ...unlisted(p)];
  const own: Spot[] = [{ agent: 'claude-code', at: p.claude }, { agent: 'codex', at: p.codex }, { agent: 'copilot', at: p.copilot }, { agent: 'gemini', at: p.gemini },
    { agent: 'windsurf', at: join(p.home, '.codeium') }, { agent: 'pi', at: join(p.home, '.pi') }, ...fresh.flatMap(a => a.dirs.map(at => ({ agent: a.id, at }))), ...claudeAppDirs(p).map(at => ({ agent: 'claude-code', at })),
    ...(p.os === 'win32' ? [{ agent: 'copilot', at: join(local, 'copilot') }] : []),
    ...[...VSCODE_BUILDS, 'Cursor', 'Windsurf'].map(b => ({ agent: b === 'Cursor' ? 'cursor' : b === 'Windsurf' ? 'windsurf' : 'copilot', at: editorUserDir(b, p.os, p.home, p.env) }))];
  const named: Spot[] = [...globalSkills(p).map(s => ({ ...s, at: s.dir })), ...globalMcp(p).map(s => ({ agent: s.agent, at: s.file }))];
  const roots = [...new Set([...own.map(s => s.at), ...named.map(s => agentHome(s.at, p.home))])].filter(r => r !== p.home && isDir(r));

  // VS Code keeps older versions of its agent plugins beside the newest, which is the one it loads
  const hosts = agentHostPlugins(p).map(d => d.dir.toLowerCase());
  const looked = new Set<string>(), walked = new Set<string>(), files: Swept[] = [], all: string[] = [...roots];
  const take = (root: string, found: string[], spots: Spot[], scope: string) => {
    const known = spots.map(s => ({ s, at: parts(s.at) })), base = scope === 'global' ? p.home : scope;
    for (const f of found) {
      if (looked.has(f.toLowerCase())) continue; looked.add(f.toLowerCase());
      const skill = basename(f) === 'SKILL.md';
      if (/[\\/]agent-host[\\/]/i.test(f) && !hosts.some(d => f.toLowerCase().startsWith(d))) continue;
      if (inExtension(f)) continue; // an extension loads only the skills its package.json lists, which are read; its other files are its source
      if (!skill && basename(f) !== '.mcp.json' && inPlugin(f, root || scope)) continue; // a plugin loads only its .mcp.json
      // whose it is: the agent whose known place shares most of its path (~/.gemini/antigravity/… is Antigravity's)
      const at = parts(f); let best = known[0], most = -1;
      for (const k of known) { const n = alike(k.at, at); if (n > most) { best = k; most = n; } }
      const s = best.s, inside = most === best.at.length, where = dirname(skill ? dirname(f) : f), rel = relative(base, where).replace(/\\/g, '/');
      files.push({ kind: skill ? 'skill' : 'config', path: f, root: root || dirname(f), agent: s.agent, scope, ...(s.readBy && s.agent === 'shared' ? { readBy: s.readBy } : {}),
        source: inside && s.source ? s.source : OURS.test('/' + rel) ? 'built in' : `found in ${rel && !rel.startsWith('..') ? rel : where}`.slice(0, 120),
        idle: parts(relative(root || base, f)).slice(0, -1).some(x => IDLE.test(x)) });
    }
  };
  const everywhere = [...named, ...own]; // a folder two agents use is the one's whose docs name it
  for (const r of roots) take(r, filesIn(r, walked), everywhere, 'global');

  const { dirs, files: loose } = projectNames();
  for (const path of projects) {
    const dots = fresh.flatMap(a => a.dots.map(d => ({ agent: a.id, at: join(path, d) })));
    const spots: Spot[] = [...projectSkills(path).map(s => ({ ...s, at: s.dir })), ...projectMcp(path).map(s => ({ agent: s.agent, at: s.file })), ...dots];
    for (const d of new Set([...dirs.map(d => join(path, d)), ...dots.map(d => d.at)])) if (isDir(d)) { if (!all.includes(d)) all.push(d); take(d, filesIn(d, walked), spots, path); }
    take('', loose.map(n => join(path, n)).filter(f => statOf(f)), spots, path); // opencode.json, .mcp.json …
  }
  return { roots: all, files, count: looked.size };
}
