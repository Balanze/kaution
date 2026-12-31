// Asking first in Claude Code: a folder of ours in its skills folder, as the band's is, holding one hook. No settings file is
// written, and it is on its own so the band can be turned off without it. Off until you turn it on.
// Every other agent is in ask-agents.ts.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remove } from './disk.ts';
import { launch } from './launch.ts';

export const ASK = 'kaution-ask', PROGRAM = fileURLToPath(new URL('./ask-first.ts', import.meta.url));
// Edits are looked at only where they could loosen an agent, steer it or run by themselves, and connectors only where they post,
// delete or install. Claude Code checks these before it starts anything, so no other edit waits for KAUTION.
const EDITS = ['**/.claude/**', '~/.claude/**', '**/.codex/**', '~/.codex/**', '**/.cursor/**', '~/.cursor/**', '**/.gemini/**', '**/.vscode/**', '**/.git/**', '**/.github/**', '**/.husky/**', '**/.mcp.json', '**/CLAUDE.md', '**/AGENTS.md', '**/GEMINI.md', '**/package.json'];
export const CONNECTORS = 'mcp__.*__.*(create|add|send|post|publish|reply|comment|submit|merge|push|upload|share|forward|delete|destroy|drop|install|sql|query)';
export const askDir = (claude: string) => join(claude, 'skills', ASK);
const files = () => { const l = launch(), hook = { type: 'command', command: l.command, args: ['--disable-warning=ExperimentalWarning', PROGRAM, ...(l.env.KAUTION_DB ? [l.env.KAUTION_DB] : [])], timeout: 10 }; return {
  [join('.claude-plugin', 'plugin.json')]: JSON.stringify({ name: ASK, version: '0.2.0', description: 'KAUTION asks you before a dangerous step runs. Remove it with: kaution ask-first off' }, null, 2) + '\n',
  [join('hooks', 'hooks.json')]: JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [hook] }, ...['Edit', 'Write'].map(t => ({ matcher: t, hooks: EDITS.map(p => ({ ...hook, if: `${t}(${p})` })) })), { matcher: CONNECTORS, hooks: [hook] }] } }, null, 2) + '\n',
}; };
const read = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
export function askState(claude: string): 'off' | 'on' | 'old' | 'other' {
  const dir = askDir(claude); if (!existsSync(dir)) return 'off';
  let name; try { name = lstatSync(dir).isDirectory() && JSON.parse(read(join(dir, '.claude-plugin', 'plugin.json')) ?? '').name; } catch { /* not ours */ }
  if (name !== ASK) return 'other';
  return Object.entries(files()).every(([f, t]) => read(join(dir, f)) === t) ? 'on' : 'old';
}
const mine = (claude: string) => { if (askState(claude) === 'other') throw new Error(`${askDir(claude)} is not Kaution's, so it was left alone.`); };
export function askOn(claude: string) { mine(claude); for (const [f, t] of Object.entries(files())) { const at = join(askDir(claude), f); mkdirSync(join(at, '..'), { recursive: true }); writeFileSync(at, t); } }
export function askOff(claude: string) { mine(claude); remove(askDir(claude)); }
