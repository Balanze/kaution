// Homes of Copilot, Codex and Claude Code in places of their own. A tool that starts one of them can give it another home
// (COPILOT_HOME, CODEX_HOME, CLAUDE_CONFIG_DIR), often one for each piece of work, and its sessions are then in none of the
// usual folders. Found by their layout, anywhere in the home folder, and in and beside the projects that are elsewhere (another
// drive, or on a Mac a folder like Documents); the hidden folders at its top and the apps' own data are newcomers.ts's. Folder names only, nothing is opened.
import { existsSync, statSync } from 'node:fs';
import { entries } from './disk.ts';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { under } from './paths.ts';
import { newcomers } from './newcomers.ts';
import type { Where } from './surfaces.ts';

export type Home = { agent: 'copilot' | 'codex' | 'claude-code'; dir: string };
const dirsIn = (d: string) => (entries(d) ?? []).filter(e => e.isDirectory()).map(e => e.name);
const filesIn = (d: string) => (entries(d) ?? []).map(e => e.name);

// Which agent's home is this, if any? Only once it holds a session.
function homeAt(dir: string, kids = dirsIn(dir)): Home | null {
  const has = (...f: string[]) => f.some(x => existsSync(join(dir, x)));
  if (kids.includes('session-state') && dirsIn(join(dir, 'session-state')).some(s => existsSync(join(dir, 'session-state', s, 'events.jsonl')))) return { agent: 'copilot', dir };
  if (kids.includes('sessions') && has('config.toml', 'auth.json', 'history.jsonl') && dirsIn(join(dir, 'sessions')).some(y => /^\d{4}$/.test(y))) return { agent: 'codex', dir };
  if (kids.includes('projects') && has('.claude.json', 'settings.json', 'history.jsonl', '.credentials.json') && dirsIn(join(dir, 'projects')).some(p => filesIn(join(dir, 'projects', p)).some(f => f.endsWith('.jsonl')))) return { agent: 'claude-code', dir };
  return null;
}

// Not walked: what holds no home, what is not on this disk, and on a Mac the folders macOS asks you about
const SKIP = new Set(['node_modules', '.git', 'venv', '.venv', '__pycache__', 'site-packages', 'dist', 'build', 'target', 'cache', '.cache', 'appdata', 'library', 'application data']);
const ASKS = new Set(['desktop', 'documents', 'downloads', 'pictures', 'music', 'movies']);
const DEEP = 5, MOST = 20_000, LONGEST = 5000; // folders below home, how many in all, and for how long
function walk(w: Where, projects: string[]): Home[] {
  const asks = (p: string) => w.os === 'darwin' && under(p, w.home) && ASKS.has(relative(w.home, p).split(/[\\/]/)[0].toLowerCase());
  const away = projects.filter(p => isAbsolute(p) && (!under(p, w.home) || asks(p))).flatMap(p => { const up = dirname(p); return [p, ...(dirname(up) !== up && up !== dirname(w.home) && !asks(join(up)) ? [up] : [])]; });
  const seen = new Set<string>(), out: Home[] = [], queue: [string, number][] = [[w.home, 0], ...[...new Set(away)].map(p => [p, 2] as [string, number])], from = Date.now(); let n = 0;
  for (let i = 0; i < queue.length && n < MOST && Date.now() - from < LONGEST; i++) {
    const [d, depth] = queue[i]; if (seen.has(d)) continue; seen.add(d); const kids = dirsIn(d); n++;
    const found = depth ? homeAt(d, kids) : null; if (found) { out.push(found); continue; }
    if (depth < DEEP) for (const k of kids) { const s = k.toLowerCase(); if (!SKIP.has(s) && !/^onedrive/.test(s) && !(depth === 0 && (k.startsWith('.') || w.os === 'darwin' && ASKS.has(s)))) queue.push([join(d, k), depth + 1]); }
  }
  return out;
}

// The whole walk every ten minutes; in between only the folders beside the homes already found, where the next one appears
const kept = new Map<string, { walked: number; at: number; list: Home[] }>();
export function extraHomes(w: Where, projects: string[] = [], maxAge = 600_000): Home[] {
  const k = `${w.home}|${w.os}`, had = kept.get(k), now = Date.now();
  if (had && now - had.walked < maxAge && now - had.at < 5000) return had.list;
  const whole = !had || now - had.walked >= maxAge, by = new Map((whole ? walk(w, projects) : had!.list).map(h => [h.dir, h]));
  if (!whole) for (const p of new Set(had!.list.map(h => dirname(h.dir)))) if (p !== w.home) for (const x of dirsIn(p)) { const d = join(p, x); if (!by.has(d)) { const h = homeAt(d); if (h) by.set(d, h); } }
  const mine = [w.claude, w.codex, w.copilot, w.gemini, ...newcomers(w).flatMap(a => a.engines.map(e => e.home))];
  const list = [...by.values()].filter(h => !mine.some(m => m === h.dir || under(h.dir, m)));
  kept.set(k, { walked: whole ? now : had!.walked, at: now, list }); return list;
}

// Where each kind of home keeps its connectors: only the newest of the homes that sit side by side, as each is set up alike
export function homeConfigs(w: Where, projects: string[] = []): { agent: Home['agent']; file: string; fmt: 'json' | 'toml'; key: string }[] {
  const newest = new Map<string, { at: number; home: Home }>();
  for (const home of extraHomes(w, projects)) { let at = 0; try { at = statSync(home.dir).mtimeMs; } catch { continue; } const k = `${home.agent}|${dirname(home.dir)}`, had = newest.get(k); if (!had || at > had.at) newest.set(k, { at, home }); }
  return [...newest.values()].flatMap(({ home: { agent, dir } }) => (agent === 'codex' ? ['config.toml'] : agent === 'copilot' ? ['mcp-config.json', 'mcp.json'] : ['.claude.json']).map(f => join(dir, f)).filter(f => existsSync(f))
    .map(file => ({ agent, file, fmt: basename(file).endsWith('.toml') ? 'toml' as const : 'json' as const, key: agent === 'codex' ? 'mcp_servers' : 'mcpServers' })));
}
