// Where things live on this machine, and how to run a program, per platform. Everything else is platform-neutral.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

type Env = Record<string, string | undefined>;
type Os = NodeJS.Platform;

// VS Code's user folder: Copilot chats, globalStorage, workspaceStorage.
export function vscodeUserDir(os: Os = process.platform, home = homedir(), env: Env = process.env): string {
  if (os === 'win32') return join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Code', 'User');
  if (os === 'darwin') return join(home, 'Library', 'Application Support', 'Code', 'User');
  return join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'Code', 'User');
}

// Every VS Code build's user folder (stable, Insiders, VSCodium): Copilot writes to whichever ones you use.
export const VSCODE_BUILDS = ['Code', 'Code - Insiders', 'VSCodium'];
export function vscodeUserDirs(os: Os = process.platform, home = homedir(), env: Env = process.env): string[] {
  return VSCODE_BUILDS.map(b => editorUserDir(b, os, home, env));
}

// Where Copilot CLI and the GitHub Copilot app keep sessions. COPILOT_HOME moves it, as it does for the CLI.
export const copilotHome = (home = homedir(), env: Env = process.env) => env.COPILOT_HOME ?? join(home, '.copilot');

// An editor's own settings folder, named like VS Code's ("Cursor" → …/Cursor/User).
export function editorUserDir(name: string, os: Os = process.platform, home = homedir(), env: Env = process.env): string {
  return join(dirname(dirname(vscodeUserDir(os, home, env))), name, 'User');
}

// Folders that installed apps live in, and what an app's entry there is called.
export function appDirs(os: Os = process.platform, env: Env = process.env, home = homedir()): string[] {
  if (os === 'win32') return [join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Programs'), env.ProgramFiles ?? 'C:\\Program Files'];
  if (os === 'darwin') return ['/Applications', join(home, 'Applications')];
  return [];
}
export const appEntry = (name: string, os: Os = process.platform) => os === 'darwin' ? name + '.app' : name;

// How to start a program found on PATH without a shell. On Windows npm installs a .cmd shim, which Node refuses to
// run without a shell, and a shell would have to re-quote our arguments: run what the shim points at instead.
// `also`: where the program is installed when it is not on PATH (claudeInstalls), tried in order.
export function command(name: string, os: Os = process.platform, env: Env = process.env, also: string[] = []): { file: string; pre: string[] } {
  const dirs = (env.PATH ?? env.Path ?? '').split(os === 'win32' ? ';' : ':').filter(Boolean);
  if (os !== 'win32') return { file: dirs.some(d => existsSync(join(d, name))) ? name : also.find(f => existsSync(f)) ?? name, pre: [] };
  for (const d of dirs) {
    const exe = join(d, name + '.exe');
    if (existsSync(exe)) return { file: exe, pre: [] };
    const cmd = join(d, name + '.cmd');
    if (!existsSync(cmd)) continue;
    const target = shimTarget(readFileSync(cmd, 'utf8'), d);
    if (target?.endsWith('.js')) return { file: process.execPath, pre: [target] };
    if (target) return { file: target, pre: [] };
  }
  // not on PATH: an install we know of, else spawn reports ENOENT, which the caller explains
  return { file: also.find(f => existsSync(f)) ?? name + '.exe', pre: [] };
}

// Where Claude Code is when it is not on PATH: the native installer's ~/.local/bin, and the copy the Claude desktop
// app keeps for itself (…/claude-code/<version>/[<build>/]claude.exe), newest first. Nothing is run to find it.
export function claudeInstalls(os: Os = process.platform, home = homedir(), env: Env = process.env): string[] {
  const exe = os === 'win32' ? 'claude.exe' : 'claude', fixed = [join(home, '.local', 'bin', exe), join(home, '.claude', 'local', exe)], roots: string[] = [];
  if (os === 'win32') {
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), roaming = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    roots.push(join(roaming, 'Claude', 'claude-code'));
    for (const d of list(join(local, 'Claude-Data'))) roots.push(join(local, 'Claude-Data', d, 'claude-code')); // the Store (MSIX) app
    for (const d of list(join(local, 'Packages')).filter(d => /^Claude_/i.test(d))) roots.push(join(local, 'Packages', d, 'LocalCache', 'Roaming', 'Claude', 'claude-code'));
  } else if (os === 'darwin') roots.push(join(home, 'Library', 'Application Support', 'Claude', 'claude-code'));
  const bundled: { f: string; t: number }[] = [];
  for (const r of roots) for (const v of list(r)) for (const f of [join(r, v, exe), ...list(join(r, v)).map(b => join(r, v, b, exe))])
    try { if (statSync(f).isFile()) bundled.push({ f, t: statSync(f).mtimeMs }); } catch { /* not this one */ }
  return [...fixed, ...bundled.sort((a, b) => b.t - a.t).map(b => b.f)];
}
const list = (d: string) => { try { return readdirSync(d); } catch { return []; } };

// The program an npm .cmd shim runs: the last quoted "%dp0%\…" path in it.
export function shimTarget(text: string, dir: string): string | null {
  const all = [...text.matchAll(/"%~?dp0%?\\?([^"%]+\.(?:js|cjs|mjs|exe))"/gi)];
  return all.length ? resolve(dir, all.at(-1)![1].replace(/\\/g, '/')) : null;
}
