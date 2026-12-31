// How any agent starts KAUTION's MCP connector, and what to paste to add it. Written per settings format, not per agent:
// an agent nobody has heard of yet reads one of these too. KAUTION never edits an agent's settings.
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { own } from './own.ts';

export const NAME = 'kaution';
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url)), BIN = fileURLToPath(new URL('../bin/kaution.js', import.meta.url));
export type Launch = { command: string; args: string[]; env: Record<string, string> };
// The node running now, by its full path: an app opened from the Mac's Dock or Finder does not get the terminal's PATH, so a
// bare "node" may not be found. Homebrew's own path has the version in it and goes at the next upgrade; its link stays.
// fnm gives each terminal a link of its own, gone with it: the node behind the link stays. Snap (Linux) and Scoop (Windows) keep
// a folder per version too, and a "current" beside it that moves on with each update.
export function nodePath(exec = process.execPath, there: (f: string) => boolean = existsSync, real: (f: string) => string = realpathSync): string {
  if (/[\\/]fnm_multishells[\\/]/.test(exec)) try { return real(exec); } catch { return exec; }
  const m = /^(.*)\/Cellar\/node(@\d+)?\/[^/]+\/bin\/node$/.exec(exec), link = m && (m[2] ? `${m[1]}/opt/node${m[2]}/bin/node` : `${m[1]}/bin/node`);
  const now = exec.replace(/^(\/snap\/node\/)\d+(?=\/)/, '$1current').replace(/([\\/]scoop[\\/]apps[\\/]nodejs[^\\/]*[\\/])\d[^\\/]*(?=[\\/])/i, '$1current');
  return link && there(link) ? link : now !== exec && there(now) ? now : exec;
}
// Folders set by hand go along: many agents start a connector with only a few of the user's variables, and then what is in those
// folders would be missed. Every variable the code finds an agent's files by has to be here.
export const FOLDERS = ['AMP_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'CLINE_DATA_DIR', 'CLINE_DIR', 'CLINE_MCP_SETTINGS_PATH', 'CLINE_SESSION_DATA_DIR', 'CODEBUFF_DATA_DIR',
  'CODEWHALE_HOME', 'CODEX_HOME', 'COPILOT_HOME', 'CRUSH_GLOBAL_CONFIG', 'CRUSH_GLOBAL_DATA', 'CRUSH_SKILLS_DIR', 'DSH_HOME', 'FACTORY_DIR', 'GOOSE_PATH_ROOT', 'GROK_HOME', 'HERMES_HOME', 'KIMI_CODE_HOME', 'KIMI_SHARE_DIR', 'KIRO_HOME', 'MUX_ROOT',
  'OPENCODE_DATA_DIR', 'OPENCODE_DB_PREFIX', 'PI_CODING_AGENT_DIR', 'QUICKWORK_HOME', 'QWEN_DATA_DIR', 'VIBE_HOME', 'ZS_DATA_DIR'];
// The system's own folders, for any agent, listed or not: only when they are not where they usually are
export const systemFolders = (os: NodeJS.Platform, home: string): Record<string, string> => os === 'win32'
  ? { APPDATA: win32.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: win32.join(home, 'AppData', 'Local'), ProgramData: 'C:\\ProgramData', ProgramFiles: 'C:\\Program Files' }
  : { XDG_CACHE_HOME: posix.join(home, '.cache'), XDG_CONFIG_HOME: posix.join(home, '.config'), XDG_DATA_HOME: posix.join(home, '.local', 'share'), XDG_STATE_HOME: posix.join(home, '.local', 'state') };
export function launch(env: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = process.platform, home = homedir()): Launch {
  const usual = systemFolders(os, home), out: Record<string, string> = {}, bare = (p: string) => p.replace(/[\\/]+$/, '');
  const db = own(env, 'DB'); if (db) out.KAUTION_DB = resolve(db); // the agent starts it in another folder
  for (const k of [...FOLDERS, ...Object.keys(usual)]) { const v = env[k]?.trim(); if (v && !(usual[k] && same(bare(v), usual[k]))) out[k] = v; }
  return { command: nodePath(), args: ['--disable-warning=ExperimentalWarning', CLI, 'mcp'], env: out };
}

const same = (a: string, b: string) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
// This very connector, by what it runs: the one program here that needs no look
export const runsThis = (s: { command: string | null; args: string[] }) => !!s.command && (same(s.command, BIN) || s.args.some(a => same(a, CLI) || same(a, BIN)));
// ...or by its name
export const isOwn = (s: { name: string; command: string | null; args: string[] }) => runsThis(s) && !s.args.includes('band') || /^kaution$/i.test(s.name); // the band is no connector: nothing is read through it

// fields: a form to fill in, one value at a time; pick is an option to choose there, not text to paste
export type Way = { id: string; name: string; note: string; text: string; fields?: { name: string; text: string; pick?: true }[]; examples?: { name: string; note: string; text: string }[] };
export function connectWays({ command, args, env }: Launch): Way[] {
  const dash = /^[A-Za-z]:\\/.test(command) ? '"--"' : '--'; // quoted on Windows: PowerShell drops a bare one when the agent's command is a script, as npm installs it
  const some = Object.keys(env).length > 0, win = /^[A-Za-z]:\\/.test(command);
  // a word with a space is quoted the way the terminal there expects: "…" on Windows, '…' elsewhere
  const q = (w: string) => !/\s/.test(w) ? w : win ? `"${w}"` : `'${w}'`, s = JSON.stringify;
  const entry = { command, args, ...(some ? { env } : {}) }, run = [command, ...args].map(q).join(' ');
  // Copilot's form splits its Command as bash does, but on Windows a backslash there is only a backslash
  const f = (w: string) => /^[\w@%+=:,./-]+$/.test(win ? w.replace(/\\/g, '/') : w) ? w : win ? `"${w}"` : `'${w.replace(/'/g, `'\\''`)}'`, line = [command, ...args].map(f).join(' ');
  const flags = Object.entries(env).map(([k, v]) => ` --env ${q(`${k}=${v}`)}`).join('');
  return [
    { id: 'ask', name: 'Ask your agent', note: 'Works with any agent that can use MCP. Paste this into its chat and it adds the connector to its own settings. It is written for this computer: on another one, install KAUTION there and copy it from its own page.',
      text: `Add an MCP server to your own settings, for every project (user level), not only this one.\n\nName: ${NAME}\nType: stdio (a local program)\nCommand: ${command}\nArguments, as a list: ${s(args)}${some ? `\nEnvironment: ${s(env)}` : ''}\n\nThe same as JSON, with every character already escaped: ${s(entry)}\n\nThese paths are for this computer only. Before you change anything, check that the command and the file in the arguments exist where you run. If one is missing, stop and tell me: you may be in WSL, a container, a remote session or on another computer, and this connector can't start there. Keep both paths in full. Don't shorten the command to "node", even if node is on your PATH, and don't install anything.\n\nUse the settings file and format your own documentation gives for MCP servers. Keep every server that is already there. Show me the change before you save it, then tell me whether I need to restart you. Once it is connected, call its list_projects tool to check that it works.` },
    { id: 'json', name: 'JSON', note: 'For most agents: add it to the “mcpServers” part of the agent’s MCP settings file, next to any server already there.', text: s({ mcpServers: { [NAME]: entry } }, null, 2) },
    { id: 'toml', name: 'TOML', note: 'For agents with a config.toml, such as Codex: add it at the end of the file.', text: `[mcp_servers.${NAME}]\ncommand = ${s(command)}\nargs = ${s(args)}${some ? `\nenv = { ${Object.entries(env).map(([k, v]) => `${k} = ${s(v)}`).join(', ')} }` : ''}` },
    { id: 'vscode', name: 'VS Code', note: 'For VS Code’s mcp.json. Open it from the Command Palette with “MCP: Open User Configuration”.', text: s({ servers: { [NAME]: { type: 'stdio', ...entry } } }, null, 2) },
    { id: 'copilot', name: 'GitHub Copilot', note: 'For the “Add MCP Server” form in GitHub Copilot’s terminal. Type /mcp add to open it, fill in each field (Tab goes to the next), then press Ctrl+S to save.', text: line,
      fields: [{ name: 'Name', text: NAME }, { name: 'Type', text: 'STDIO', pick: true }, { name: 'Command', text: line }, { name: 'Environment Variables', text: some ? s(env) : '' }, { name: 'Tools', text: '*' }, { name: 'Defer Tools', text: 'Auto', pick: true }] },
    { id: 'terminal', name: 'Command', note: 'The command that starts the connector, for any agent that asks for one. The agent runs it: you don’t need to.', text: run + (some ? `\n\nEnvironment:\n${Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')}` : ''),
      examples: [ // agents that add one from a terminal, with a command of their own
        { name: 'Claude Code', note: 'If your terminal can’t find “claude”, as when it came with the Claude app, use “Ask your agent” instead.', text: `claude mcp add ${NAME} --scope user${flags} ${dash} ${run}` },
        { name: 'Codex', note: '', text: `codex mcp add ${NAME}${flags} ${dash} ${run}` }] },
  ];
}
