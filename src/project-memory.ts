// What agents are told before they start work in a project: its instructions (CLAUDE.md and what other agents read in its
// place), the notes they kept themselves (Claude's auto memory), and the hooks that run there. Read from disk when a
// project is opened, never changed. Every version KAUTION has seen is on the project's Instructions tab (context.ts).
// Places: code.claude.com/docs/en/memory, read December 2026.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Db } from './db.ts';
import { redact } from './detect.ts';
import { json } from './guardrails.ts';
import type { Hook } from './hooks.ts';
import type { Places } from './inventory.ts';
import { samePath, under } from './paths.ts';
import { managedDirs } from './surfaces.ts';

// where: this project, a folder above or inside it, or every project. agents: who reads it; null is everyone, less `but`
export type Note = { kind: 'instructions' | 'memory'; title: string; about: string; text: string; cut: boolean; path: string; where: 'project' | 'above' | 'inside' | 'everywhere'; agents: string[] | null; but?: string; index?: boolean; at: number };
export type HookRow = { agent: string; where: 'project' | 'everywhere'; file: string; source: string; event: string; matcher: string; command: string };

const MAX = 40_000, MAX_FILES = 300, MAX_DIRS = 1500;
const CLAUDE = 'claude-code', SKIP = /^(node_modules|vendor|dist|build|out|target|venv|__pycache__)$|^\./;
const ls = (d: string) => { try { return readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return []; } };
const isFile = (f: string) => { try { return statSync(f).isFile(); } catch { return false; } };
const docs = (d: string, depth = 3): string[] => ls(d).flatMap(e => e.isDirectory() ? depth > 0 ? docs(join(d, e.name), depth - 1) : [] : /\.(md|mdc)$/i.test(e.name) ? [join(d, e.name)] : []);
const encoded = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-'); // how Claude names a project's folder in ~/.claude/projects

// The repository a folder belongs to: Claude keeps one memory for all of its folders and worktrees
function repoOf(dir: string): string | null {
  for (let d = dir; ; d = dirname(d)) {
    const git = join(d, '.git');
    if (isFile(git)) { let m: RegExpExecArray | null = null; try { m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(readFileSync(git, 'utf8')); } catch { /* unreadable */ } return m ? resolve(d, m[1]) : d; }
    if (ls(git).length) return d;
    if (dirname(d) === d) return null;
  }
}

// ".nova-agent" is Nova Agent's folder; .agents and .agent are Antigravity's
const agentOf = (folder: string) => { const n = folder.replace(/^\./, '').replace(/rules$/, '').toLowerCase(); return ({ agents: 'antigravity', agent: 'antigravity', claude: CLAUDE, github: 'copilot' } as Record<string, string>)[n] ?? n; };

export function projectMemory(db: Db, project: string, p: Places, hooks: Hook[]): { notes: Note[]; hooks: HookRow[] } | null {
  const row = db.prepare('SELECT dir FROM projects WHERE path=?').get(project) as any; if (!row) return null;
  const used = new Set((db.prepare('SELECT DISTINCT agent FROM sessions WHERE project_path=?').all(project) as any[]).map(r => String(r.agent)));
  const here = (a: string) => !used.size || used.has(a) || a === 'gemini' && used.has('antigravity'); // what is set for every project is listed for the agents that worked in this one
  const notes: Note[] = [], seen = new Set<string>();
  const add = (path: string, kind: Note['kind'], where: Note['where'], agents: string[] | null, more: Partial<Note> = {}) => {
    const key = p.os === 'linux' ? path : path.toLowerCase(); if (seen.has(key) || notes.length >= MAX_FILES) return;
    let raw: string, at: number; try { const s = statSync(path); if (!s.isFile()) return; at = Math.round(s.mtimeMs); raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, ''); } catch { return; }
    seen.add(key);
    const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw), of = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(front?.[1] ?? '')?.[1].trim().replace(/^(["'])(.*)\1$/, '$2') ?? '';
    const text = redact((front ? raw.slice(front[0].length) : raw).trim()), index = kind === 'memory' && basename(path) === 'MEMORY.md'; if (!text) return;
    const name = of('name'), plain = text.split('\n').map(l => l.trim()).find(l => l && !/^(#|```|<!--|---)/.test(l)) ?? '';
    notes.push({ kind, title: index ? 'Index' : name && kind === 'memory' ? redact(name.charAt(0).toUpperCase() + name.slice(1).replace(/[-_]+/g, ' ')) : basename(path),
      about: index ? 'The list of notes, read when a session starts' : redact(of('description')) || plain.replace(/^[-*>\s]+|[*`]/g, '').slice(0, 200), text: text.slice(0, MAX), cut: text.length > MAX, path, where, agents, index, at, ...more });
  };

  const inside = isAbsolute(project), home = inside && under(p.home, project); // the home folder, or one above it: too wide to look through
  // --- instructions: this project's, then folders above, then every project's
  const claudeIn = (d: string, where: Note['where']) => { for (const f of [join(d, 'CLAUDE.md'), join(d, '.claude', 'CLAUDE.md'), join(d, 'CLAUDE.local.md')]) if (!samePath(dirname(f), p.claude)) add(f, 'instructions', where, [CLAUDE]); }; // ~/.claude is the one for every project
  const above: string[] = []; if (inside) for (let d = dirname(project); dirname(d) !== d; d = dirname(d)) above.push(d);
  const everywhere = () => {
    if (!here(CLAUDE)) return;
    add(join(p.claude, 'CLAUDE.md'), 'instructions', 'everywhere', [CLAUDE]); for (const f of docs(join(p.claude, 'rules'))) add(f, 'instructions', 'everywhere', [CLAUDE]);
    const admin = p.apps ? managedDirs(p).claude : null; if (admin) add(join(admin, 'CLAUDE.md'), 'instructions', 'everywhere', [CLAUDE]);
  };
  everywhere();
  if (inside) {
    claudeIn(project, 'project'); for (const f of docs(join(project, '.claude', 'rules'))) add(f, 'instructions', 'project', [CLAUDE]);
    for (const d of above) claudeIn(d, 'above');
    const own = notes.some(n => /^CLAUDE(\.local)?\.md$/i.test(basename(n.path)) && n.where !== 'everywhere'); // Claude reads AGENTS.md only where there is no CLAUDE.md
    for (const [d, where] of [[project, 'project'], ...above.map(d => [d, 'above'])] as [string, Note['where']][]) for (const f of ['AGENTS.md', 'AGENTS.override.md']) add(join(d, f), 'instructions', where, f === 'AGENTS.md' ? null : ['codex'], f === 'AGENTS.md' && own ? { but: CLAUDE } : {});
    add(join(project, 'GEMINI.md'), 'instructions', 'project', ['gemini', 'antigravity']);
    add(join(project, '.github', 'copilot-instructions.md'), 'instructions', 'project', ['copilot']); for (const f of docs(join(project, '.github', 'instructions'))) add(f, 'instructions', 'project', ['copilot']);
    // any other agent, listed or new: .cursorrules, .windsurfrules, .<agent>/rules, .<agent>/memory
    if (!home) for (const e of ls(project)) {
      const at = join(project, e.name);
      if (/^\.[\w-]+rules$/i.test(e.name)) { for (const f of e.isDirectory() ? docs(at) : [at]) add(f, 'instructions', 'project', [agentOf(e.name)]); }
      else if (e.isDirectory() && /^\.[a-z]/i.test(e.name) && !/^\.(git|vscode|idea|claude|github)$/i.test(e.name)) places(at, 'project', agentOf(e.name));
    }
    // folders inside: read when an agent works in them
    if (!home) { let left = MAX_DIRS; const go = (d: string, depth: number) => { for (const e of ls(d)) if (e.isDirectory() && !SKIP.test(e.name) && left-- > 0) { const at = join(d, e.name); claudeIn(at, 'inside'); add(join(at, 'AGENTS.md'), 'instructions', 'inside', null, own ? { but: CLAUDE } : {}); if (depth > 1) go(at, depth - 1); } }; go(project, 4); }
  }
  function places(dir: string, where: Note['where'], agent: string) {
    for (const d of ['rules', 'steering', 'instructions']) for (const f of docs(join(dir, d))) add(f, 'instructions', where, [agent]);
    for (const d of ['memory', 'memories']) for (const f of docs(join(dir, d))) add(f, 'memory', where, [agent]);
  }

  // --- Claude's auto memory: one folder for a repository, or where its settings say
  const said = [join(p.claude, 'settings.json'), ...(inside ? [join(project, '.claude', 'settings.json'), join(project, '.claude', 'settings.local.json')] : [])].reduce((v, f) => json(f)?.autoMemoryDirectory ?? v, null as any);
  const repo = inside ? repoOf(project) : null, set = typeof said === 'string' ? said.replace(/^~(?=[\\/]|$)/, () => p.home) : '';
  for (const d of new Set([...(isAbsolute(set) ? [set] : []), ...[row.dir, inside ? encoded(project) : null, repo && encoded(repo)].filter(Boolean).map(x => join(p.claude, 'projects', x, 'memory'))])) for (const f of docs(d, 1)) add(f, 'memory', 'project', [CLAUDE]);

  // --- what the other agents that worked here keep for every project
  if (here('codex')) for (const f of ['AGENTS.md', 'AGENTS.override.md']) add(join(p.codex, f), 'instructions', 'everywhere', ['codex']);
  if (here('codex')) places(p.codex, 'everywhere', 'codex');
  if (here('gemini')) add(join(p.gemini, 'GEMINI.md'), 'instructions', 'everywhere', ['gemini', 'antigravity']);
  if (used.has('copilot')) add(join(p.copilot, 'copilot-instructions.md'), 'instructions', 'everywhere', ['copilot']);
  for (const e of ls(p.home)) if (e.isDirectory() && /^\.[a-z]/i.test(e.name)) {
    const a = agentOf(e.name), dir = join(p.home, e.name); if (!used.has(a) || [CLAUDE, 'codex'].includes(a)) continue;
    for (const f of ['AGENTS.md', `${a.toUpperCase()}.md`]) add(join(dir, f), 'instructions', 'everywhere', [a]); places(dir, 'everywhere', a);
  }

  const rank = { project: 0, inside: 1, above: 2, everywhere: 3 };
  notes.sort((a, b) => a.kind.localeCompare(b.kind) || +!!a.index - +!!b.index || rank[a.where] - rank[b.where] || (a.kind === 'memory' ? b.at - a.at : 0));
  const rows = hooks.filter(h => h.scope === 'global' ? here(h.agent) : samePath(h.scope, project))
    .flatMap(h => (h.all ?? []).map(x => ({ agent: h.agent, where: h.scope === 'global' ? 'everywhere' as const : 'project' as const, file: h.file, source: h.source, ...x })));
  return { notes, hooks: rows.sort((a, b) => rank[a.where] - rank[b.where]) };
}
