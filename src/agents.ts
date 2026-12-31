// Which coding agents are on this computer, judged only by whether their folders, apps, editor extensions or programs
// exist. Nothing inside is opened. One agent can be in several places (Copilot: VS Code chat, Copilot CLI, the GitHub
// Copilot app; Claude: Claude Code and Cowork), so each agent lists every place that was found.
import { existsSync } from 'node:fs';
import { entries, statOf } from './disk.ts';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Dirs } from './sensitive.ts';
import { appDirs, appEntry, claudeInstalls, editorUserDir, VSCODE_BUILDS } from './platform.ts';
import { ctxOf } from './sources/generic.ts';
import { PROVIDERS, CLAUDE_LIKE, PENDING } from './sources/others.ts';
import { newcomers } from './newcomers.ts';

type Env = Record<string, string | undefined>;
export type Kind = 'history' | 'app' | 'extension' | 'program';
export type Place = { kind: Kind; path: string; label: string };
export type Found = { id: string; name: string; read: boolean; where: string; changed: number | null; places: Place[]; isNew?: true; host?: string }; // isNew: no entry here, so read by shape (newcomers.ts). host: the agent whose engine it runs on

// What to look for. history: folders the agent writes its sessions to. apps: names of installed apps. ext: VS Code
// extension ids (publisher.name). cli: program names on PATH. Settings alone don't count: plugins leave those behind
// for agents you never installed.
type Spec = { id: string; name: string; read: boolean; history?: [string, string][]; apps?: string[]; ext?: string[]; cli?: string[] };

function catalog(dirs: Dirs, home: string, os: NodeJS.Platform, env: Env): Spec[] {
  // every VS Code build's user folder, and the one we were told about (tests, or VS Code moved)
  const editors = [...new Set([dirs.vscode, ...VSCODE_BUILDS.map(b => editorUserDir(b, os, home, env))])];
  const inEditors = (folder: string, label: string): [string, string][] => editors.map(e => [join(e, 'globalStorage', folder), label]);
  const copilot = dirs.copilot ?? join(home, '.copilot');
  return [
    { id: 'claude-code', name: 'Claude', read: true, history: [[join(dirs.claude, 'projects'), 'sessions'], ...CLAUDE_LIKE.filter(a => a.via).flatMap(a => a.roots(ctxOf(home, os, env)))], cli: ['claude'], ext: ['anthropic.claude-code'] },
    { id: 'codex', name: 'Codex', read: true, history: [[join(dirs.codex, 'sessions'), 'sessions'], [join(dirs.codex, 'archived_sessions'), 'archived sessions']], cli: ['codex'], ext: ['openai.chatgpt'] },
    { id: 'antigravity', name: 'Antigravity', read: true, history: [[join(dirs.gemini, 'antigravity', 'conversations'), 'conversations']], apps: ['Antigravity'] },
    { id: 'copilot', name: 'Copilot', read: true,
      history: [...inEditors('github.copilot-chat', 'VS Code chat'), ...inEditors('emptyWindowChatSessions', 'VS Code chat'), [join(copilot, 'session-state'), 'Copilot CLI and app sessions']],
      apps: ['GitHub Copilot'], ext: ['github.copilot-chat', 'github.copilot'], cli: ['copilot'] },
    ...others(home, os, env),
  ];
}

// The agents with their own reader (one entry per agent, however many places it keeps things), then the ones found only.
function others(home: string, os: NodeJS.Platform, env: Env): Spec[] {
  const c = ctxOf(home, os, env), by = new Map<string, Spec>();
  for (const p of [...PROVIDERS, ...CLAUDE_LIKE.filter(a => !a.via)]) {
    const s = by.get(p.id) ?? by.set(p.id, { id: p.id, name: p.name, read: true, history: [], apps: [], ext: [], cli: [] }).get(p.id)!;
    s.history!.push(...p.roots(c)); s.apps!.push(...(p.apps ?? [])); s.ext!.push(...((p as any).ext ?? [])); s.cli!.push(...(p.cli ?? []));
  }
  for (const p of PENDING) by.set(p.id, { id: p.id, name: p.name, read: false, history: p.roots(c), apps: p.apps, ext: p.ext, cli: p.cli });
  return [...by.values()];
}

// apps: folders installed apps live in. env: its PATH is searched for agent programs; leave it out to skip that.
export function detectAgents(dirs: Dirs, home = homedir(), apps: string | string[] = appDirs(), os: NodeJS.Platform = process.platform, env: Env = {}): Found[] {
  const roots = typeof apps === 'string' ? [apps] : apps, exts = extensions(home), path = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const ends = os === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  // the ones with no entry above, recognised by what they leave behind; read only if their logs could be
  const fresh: Found[] = newcomers({ home, os, env, apps: roots, claude: dirs.claude, codex: dirs.codex, copilot: dirs.copilot ?? join(home, '.copilot'), gemini: dirs.gemini }).map(a => {
    const places: Place[] = [...a.dirs.map(d => ({ kind: 'history' as const, path: d, label: a.logs.some(f => f.startsWith(d)) || a.engines.some(e => e.home.startsWith(d)) ? 'sessions' : 'settings' })), ...a.programs.map(p => ({ kind: 'program' as const, path: p, label: 'program' }))];
    return { id: a.id, name: a.name, read: a.logs.length + a.engines.length > 0, where: a.dirs[0], changed: Math.max(...a.dirs.map(d => newest(d) ?? 0)) || null, places, isNew: true, host: a.host };
  });
  return [...catalog(dirs, home, os, env).flatMap(a => {
    const places: Place[] = [];
    for (const [p, label] of a.history ?? []) if (existsSync(p)) places.push({ kind: 'history', path: p, label });
    for (const app of a.apps ?? []) for (const r of roots) { const p = join(r, appEntry(app, os)); if (existsSync(p)) places.push({ kind: 'app', path: p, label: 'app' }); }
    for (const id of a.ext ?? []) for (const e of exts.filter(e => e.id === id)) places.push({ kind: 'extension', path: e.path, label: `${e.editor} extension` });
    for (const c of a.cli ?? []) for (const d of path) for (const end of ends) { const p = join(d, c + end); if (existsSync(p) && !places.some(x => x.path === p)) places.push({ kind: 'program', path: p, label: 'program' }); }
    if (a.id === 'claude-code') for (const p of claudeInstalls(os, home, env)) if (existsSync(p)) places.push({ kind: 'program', path: p, label: /claude-code/.test(p) ? 'copy inside the Claude app' : 'program' });
    if (!places.length) return [];
    const kept = places.filter(p => p.kind === 'history'), changed = kept.length ? Math.max(...kept.map(p => newest(p.path) ?? 0)) || null : null;
    return [{ id: a.id, name: a.name, read: a.read, where: places[0].path, changed, places: dedupe(places) }];
  }), ...fresh];
}

const dedupe = (l: Place[]) => l.filter((p, i) => l.findIndex(q => q.path.toLowerCase() === p.path.toLowerCase()) === i);

// Installed editor extensions, from each editor's extensions folder: "<publisher>.<name>-<version>[-<platform>]".
function extensions(home: string): { id: string; editor: string; path: string }[] {
  const out: { id: string; editor: string; path: string }[] = [];
  for (const [dir, editor] of [['.vscode', 'VS Code'], ['.vscode-insiders', 'VS Code Insiders'], ['.vscode-oss', 'VSCodium'], ['.cursor', 'Cursor'], ['.windsurf', 'Windsurf']]) {
    const root = join(home, dir, 'extensions');
    const names = (entries(root) ?? []).map(e => e.name);
    for (const n of names) { const m = /^([a-z0-9-]+\.[a-z0-9-]+?)-\d+\.\d+/i.exec(n); if (m && !out.some(e => e.id === m[1].toLowerCase() && e.editor === editor)) out.push({ id: m[1].toLowerCase(), editor, path: join(root, n) }); }
  }
  return out;
}

// When the folder or anything directly in it last changed. Not the same as last used: an editor touches these when it opens.
function newest(dir: string): number | null {
  const at = statOf(dir), kids = entries(dir); return at && kids ? kids.reduce((n, e) => Math.max(n, statOf(join(dir, e.name))?.mtimeMs ?? 0), at.mtimeMs) : null;
}
