// Every agent beyond Claude Code, Codex, Antigravity and Copilot: where to look for each, and reading them all.
import { join } from 'node:path';
import type { Db } from '../db.ts';
import { scanClaude } from './claude-code.ts';
import { type Ctx, type Provider, ctxOf, scanGeneric, ls, isDir } from './generic.ts';
import { FILE_AGENTS } from './agents-files.ts';
import { SQLITE_AGENTS } from './agents-sqlite.ts';

export const PROVIDERS: Provider[] = [...FILE_AGENTS, ...SQLITE_AGENTS];

// Agents that write Claude Code's own logs somewhere else: read by the Claude Code reader, then named for themselves.
// Claude Desktop's Cowork keeps a .claude folder per session: <base>/<app>/<workspace>/local_<id>/.claude
export function desktopBases(c: Ctx): string[] {
  const roaming = c.env.APPDATA ?? join(c.home, 'AppData', 'Roaming'), local = c.env.LOCALAPPDATA ?? join(c.home, 'AppData', 'Local');
  const tail = 'local-agent-mode-sessions';
  if (c.os === 'darwin') return ['Claude', 'Claude-3p'].map(a => join(c.home, 'Library', 'Application Support', a, tail));
  if (c.os === 'win32') return [join(roaming, 'Claude', tail), join(roaming, 'Claude-3p', tail), join(local, 'Claude-3p', tail),
    ...ls(join(local, 'Packages')).filter(d => /(^|\.)Claude_/i.test(d)).map(d => join(local, 'Packages', d, 'LocalCache', 'Roaming', 'Claude', tail)),
    ...ls(join(local, 'Claude-Data')).filter(d => /^claude_/i.test(d)).map(d => join(local, 'Claude-Data', d, tail))];
  return [join(c.config, 'Claude', tail)];
}
const desktopDirs = (c: Ctx) => desktopBases(c).flatMap(b => ls(b).flatMap(a => ls(join(b, a)).flatMap(w => ls(join(b, a, w)).filter(s => s.startsWith('local_')).map(s => join(b, a, w, s, '.claude'))))).filter(isDir);
export const COWORK = 'Cowork';
const openclaudeDir = (c: Ctx) => join(c.home, '.openclaude');
// via: it is one more place its maker's agent runs in, as VS Code is for Copilot, so its sessions count under that agent.
export const CLAUDE_LIKE: { id: string; name: string; via?: string; roots: (c: Ctx) => [string, string][]; dirs: (c: Ctx) => string[]; apps?: string[]; cli?: string[] }[] = [
  { id: 'claude-code', name: 'Claude', via: COWORK, apps: [], roots: c => desktopBases(c).map(b => [b, 'Cowork sessions'] as [string, string]), dirs: desktopDirs },
  { id: 'openclaude', name: 'OpenClaude', cli: ['openclaude'], roots: c => [[join(openclaudeDir(c), 'projects'), 'sessions']], dirs: c => isDir(join(openclaudeDir(c), 'projects')) ? [openclaudeDir(c)] : [] },
];

// Found on this computer but not read: what they keep is not documented or not plain (Windsurf's chats are
// encrypted protobuf). Listed so they show up, never guessed at.
export const PENDING: { id: string; name: string; roots: (c: Ctx) => [string, string][]; apps?: string[]; ext?: string[]; cli?: string[] }[] = [
  { id: 'windsurf', name: 'Windsurf', roots: c => [[join(c.home, '.codeium', 'windsurf'), 'sessions']], apps: ['Windsurf'] },
  { id: 'amazon-q', name: 'Amazon Q', roots: c => [[join(c.home, '.aws', 'amazonq'), 'history']], ext: ['amazonwebservices.amazon-q-vscode'], cli: ['q'] },
  { id: 'aider', name: 'Aider', roots: () => [], cli: ['aider'] },
  { id: 'warp', name: 'Warp', roots: c => [[c.os === 'darwin' ? join(c.home, 'Library', 'Group Containers', '2BBY89MBSN.dev.warp') : c.os === 'win32' ? join(c.env.LOCALAPPDATA ?? join(c.home, 'AppData', 'Local'), 'warp', 'Warp', 'data') : join(c.env.XDG_STATE_HOME ?? join(c.home, '.local', 'state'), 'warp-terminal'), 'agent conversations']], apps: ['Warp'] },
];

// Read every agent here that has a reader. Its sessions are found and stored the same way as the first four's.
export function scanOthers(db: Db, c: Ctx = ctxOf()): { files: number; lines: number; touched: Set<string> } {
  const r = scanGeneric(db, PROVIDERS, c);
  for (const a of CLAUDE_LIKE) for (const dir of a.dirs(c)) {
    const x = scanClaude(db, dir);
    r.files += x.files; r.lines += x.lines;
    const name = a.via ? db.prepare('UPDATE sessions SET via=? WHERE id=?') : db.prepare("UPDATE sessions SET agent=? WHERE id=? AND agent='claude-code'");
    for (const sid of x.touched) { name.run(a.via ?? a.id, sid); r.touched.add(sid); }
  }
  return r;
}
