// Where each agent keeps its MCP servers and its skills, as its own docs say, for macOS, Windows and Linux. One table,
// read the same way on every platform: the skill library, the connector list and the discovery check all come from it.
// A path a doc gives only as ~/… is used as ~/… on every platform (these tools keep the same dot-folder on Windows).
// Sources, by agent: the docs pages named beside each entry. Nothing here is guessed: an agent whose docs name no
// location has none. What an agent keeps anywhere else in its folders is found by sweep.ts.
import { dirname, isAbsolute, join, relative } from 'node:path';
import { factoryHome, hermesHome, kimiHome, kiroHome } from './agent-homes.ts';
import { editorUserDir, VSCODE_BUILDS } from './platform.ts';

type Env = Record<string, string | undefined>;
export type Where = { home: string; os: NodeJS.Platform; env: Env; claude: string; codex: string; copilot: string; gemini: string; apps?: string[] };
export type Fmt = 'json' | 'toml' | 'yaml';
// key: where the servers are in the file ('' = the whole file is the servers; a list of { name, … } also works)
export type McpSpot = { agent: string; file: string; fmt: Fmt; key: string; readBy?: string[]; source?: string };
export type SkillSpot = { agent: string; dir: string; readBy?: string[]; source?: string };

// Agents that also load a folder that is another agent's own (from their docs)
export const SHARED_SKILLS = ['codex', 'gemini', 'antigravity', 'qwen', 'opencode', 'amp', 'droid', 'cursor', 'kiro', 'zed', 'hermes', 'openclaw', 'pi',
  'forge', 'command-code', 'crush', 'windsurf', 'kilo-code', 'copilot', 'grok']; // ~/.agents/skills and .agents/skills
const CLAUDE_SKILLS = ['claude-code', 'copilot', 'opencode', 'amp', 'crush', 'forge', 'kilo-code', 'cline', 'omp']; // .claude/skills
const MCP_JSON = ['claude-code', 'copilot', 'command-code', 'grok', 'omp', 'qwen']; // a project's .mcp.json

const cfg = (w: Where) => w.env.XDG_CONFIG_HOME?.trim() || join(w.home, '.config');
const roaming = (w: Where) => w.env.APPDATA ?? join(w.home, 'AppData', 'Roaming');
const local = (w: Where) => w.env.LOCALAPPDATA ?? join(w.home, 'AppData', 'Local');
const j = (agent: string, file: string, key = 'mcpServers', more: Partial<McpSpot> = {}): McpSpot => ({ agent, file, fmt: 'json', key, ...more });

// Config files that hold MCP servers for every project (plugins and extensions are walked in inventory.ts)
export function globalMcp(w: Where): McpSpot[] {
  const h = w.home, out: McpSpot[] = [
    // Copilot CLI and VS Code's Copilot (docs.github.com …/use-copilot-cli; code.visualstudio.com …/mcp-servers)
    j('copilot', join(w.copilot, 'mcp-config.json')), j('copilot', join(w.copilot, 'mcp.json')),
    ...[...VSCODE_BUILDS, 'Cursor', 'Windsurf'].map(b => j(b === 'Cursor' ? 'cursor' : b === 'Windsurf' ? 'windsurf' : 'copilot', join(editorUserDir(b, w.os, w.home, w.env), 'mcp.json'), 'servers')),
    // Gemini CLI, Qwen Code (geminicli.com; qwenlm.github.io/qwen-code-docs …/mcp)
    j('gemini', join(w.gemini, 'settings.json')), j('qwen', join(h, '.qwen', 'settings.json')),
    // Antigravity (antigravity.google/docs/mcp), and the folder older versions used
    j('antigravity', join(w.gemini, 'config', 'mcp_config.json')), j('antigravity', join(w.gemini, 'antigravity', 'mcp_config.json')),
    // Cursor (IDE and CLI), Windsurf / Devin Local (docs.devin.ai/desktop/cascade/mcp), Grok Build (docs.grok.com …/mcp-servers)
    j('cursor', join(h, '.cursor', 'mcp.json'), 'mcpServers', { readBy: ['cursor', 'cursor-agent'] }),
    j('windsurf', join(h, '.codeium', 'windsurf', 'mcp_config.json')), j('windsurf', join(cfg(w), 'devin', 'mcp_config.json')),
    { agent: 'grok', file: join(w.env.GROK_HOME ?? join(h, '.grok'), 'config.toml'), fmt: 'toml', key: 'mcp_servers' },
    // Kiro (kiro.dev/docs/mcp/configuration), Amazon Q (docs.aws.amazon.com …/mcp-ide.html)
    j('kiro', join(kiroHome(w), 'settings', 'mcp.json')), j('amazon-q', join(h, '.aws', 'amazonq', 'mcp.json')), j('amazon-q', join(h, '.aws', 'amazonq', 'default.json')),
    // OpenCode (opencode.ai/docs/config), Kilo (kilo.ai …/using-mcp-in-kilo-code), Crush (crush.charm.land/configuration), Amp (ampcode.com/docs/cli/settings)
    j('opencode', join(cfg(w), 'opencode', 'opencode.json'), 'mcp'), j('opencode', join(cfg(w), 'opencode', 'opencode.jsonc'), 'mcp'),
    j('kilo-code', join(cfg(w), 'kilo', 'kilo.json'), 'mcp'), j('kilo-code', join(cfg(w), 'kilo', 'kilo.jsonc'), 'mcp'),
    j('crush', join(w.env.CRUSH_GLOBAL_CONFIG ?? join(cfg(w), 'crush'), 'crush.json'), 'mcp'),
    j('amp', join(cfg(w), 'amp', 'settings.json'), 'amp.mcpServers'), j('amp', join(cfg(w), 'amp', 'settings.jsonc'), 'amp.mcpServers'),
    // Droid (docs.factory.com/cli/configuration/mcp), Command Code (commandcode.ai/docs/mcp), Oh My Pi (can1357/oh-my-pi docs/mcp-config.md)
    j('droid', join(factoryHome(w), 'mcp.json')), j('command-code', join(h, '.commandcode', 'mcp.json')),
    j('omp', join(w.env.PI_CODING_AGENT_DIR ?? join(h, '.omp', 'agent'), 'mcp.json')),
    // Kimi CLI and Kimi Code (moonshotai.github.io/kimi-cli, /kimi-code), Warp (docs.warp.dev …/mcp)
    j('kimi', join(kimiHome(w), 'mcp.json')), j('kimicode', join(w.env.KIMI_CODE_HOME ?? join(h, '.kimi-code'), 'mcp.json')),
    j('warp', join(h, '.warp', '.mcp.json')), j('shared', join(h, '.agents', '.mcp.json'), 'mcpServers', { readBy: ['warp'] }),
    // Cline: its CLI (docs.cline.bot) and the VS Code extension's settings file
    j('cline', w.env.CLINE_MCP_SETTINGS_PATH ?? join(h, '.cline', 'data', 'settings', 'cline_mcp_settings.json')),
    // Mistral Vibe (docs.mistral.ai/vibe …/configuration), Hermes (hermesagent.com/docs …/mcp), Goose (goose-docs.ai …/config-files)
    { agent: 'mistral-vibe', file: join(w.env.VIBE_HOME ?? join(h, '.vibe'), 'config.toml'), fmt: 'toml', key: 'mcp_servers' },
    { agent: 'hermes', file: join(hermesHome(w), 'config.yaml'), fmt: 'yaml', key: 'mcp_servers' },
    { agent: 'goose', file: w.os === 'win32' ? join(roaming(w), 'Block', 'goose', 'config', 'config.yaml') : join(cfg(w), 'goose', 'config.yaml'), fmt: 'yaml', key: 'extensions' },
    // Continue (docs.continue.dev …/mcp): config.yaml's mcpServers list
    { agent: 'continue', file: join(h, '.continue', 'config.yaml'), fmt: 'yaml', key: 'mcpServers' },
    // Zed (zed.dev/docs/ai/mcp): context_servers in its settings file
    j('zed', w.os === 'win32' ? join(roaming(w), 'Zed', 'settings.json') : join(cfg(w), 'zed', 'settings.json'), 'context_servers'),
    // OpenClaw (docs.openclaw.ai): mcp.servers in its config
    j('openclaw', join(h, '.openclaw', 'openclaw.json'), 'mcp.servers'),
  ];
  // VS Code-style extensions keep theirs in the editor's globalStorage; older VS Code took "mcp": { servers } in settings.json
  for (const b of VSCODE_BUILDS) {
    const g = join(editorUserDir(b, w.os, w.home, w.env), 'globalStorage');
    out.push(j('copilot', join(editorUserDir(b, w.os, w.home, w.env), 'settings.json'), 'mcp'));
    out.push(j('cline', join(g, 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json')), j('kilo-code', join(g, 'kilocode.kilo-code', 'settings', 'mcp_settings.json')));
  }
  if (w.os === 'win32') out.push(j('crush', join(local(w), 'crush', 'crush.json'), 'mcp'));
  return out;
}

// Config files inside a project folder (relative to it)
export const projectMcp = (dir: string): McpSpot[] => [
  j('claude-code', join(dir, '.mcp.json'), 'mcpServers', { readBy: MCP_JSON }), j('copilot', join(dir, '.github', 'mcp.json')),
  j('copilot', join(dir, '.vscode', 'mcp.json'), 'servers'), j('cursor', join(dir, '.cursor', 'mcp.json'), 'mcpServers', { readBy: ['cursor', 'cursor-agent', 'grok'] }),
  j('gemini', join(dir, '.gemini', 'settings.json')), j('qwen', join(dir, '.qwen', 'settings.json')), j('antigravity', join(dir, '.agents', 'mcp_config.json')),
  j('kiro', join(dir, '.kiro', 'settings', 'mcp.json')), j('amazon-q', join(dir, '.amazonq', 'mcp.json')), j('amazon-q', join(dir, '.amazonq', 'default.json')),
  j('windsurf', join(dir, '.devin', 'mcp_config.json')), { agent: 'grok', file: join(dir, '.grok', 'config.toml'), fmt: 'toml', key: 'mcp_servers' },
  { agent: 'codex', file: join(dir, '.codex', 'config.toml'), fmt: 'toml', key: 'mcp_servers' }, // read by Codex only in a project you trust
  { agent: 'mistral-vibe', file: join(dir, '.vibe', 'config.toml'), fmt: 'toml', key: 'mcp_servers' },
  ...['opencode.json', 'opencode.jsonc', join('.opencode', 'opencode.json'), join('.opencode', 'opencode.jsonc')].map(f => j('opencode', join(dir, f), 'mcp')),
  ...['kilo.json', 'kilo.jsonc', join('.kilo', 'kilo.json'), join('.kilo', 'kilo.jsonc')].map(f => j('kilo-code', join(dir, f), 'mcp')), j('kilo-code', join(dir, '.kilocode', 'mcp.json')),
  j('crush', join(dir, 'crush.json'), 'mcp'), j('crush', join(dir, '.crush.json'), 'mcp'),
  j('amp', join(dir, '.amp', 'settings.json'), 'amp.mcpServers'), j('droid', join(dir, '.factory', 'mcp.json')), j('omp', join(dir, '.omp', 'mcp.json')),
  j('kimicode', join(dir, '.kimi-code', 'mcp.json')), j('warp', join(dir, '.warp', '.mcp.json')), j('zed', join(dir, '.zed', 'settings.json'), 'context_servers'),
];
// Continue reads every file in .continue/mcpServers (YAML or JSON), globally and per project
export const continueMcpDirs = (w: Where, projects: string[]) => [join(w.home, '.continue', 'mcpServers'), ...projects.map(p => join(p, '.continue', 'mcpServers'))];

// Skill folders (each holds <name>/SKILL.md) for every project
export function globalSkills(w: Where): SkillSpot[] {
  const h = w.home, c = cfg(w), s = (agent: string, dir: string, more: Partial<SkillSpot> = {}): SkillSpot => ({ agent, dir, ...more });
  const out = [
    s('claude-code', join(w.claude, 'skills'), { readBy: CLAUDE_SKILLS }), s('claude-code', join(w.claude, 'skills', 'synced'), { source: 'synced from claude.ai' }),
    s('shared', join(h, '.agents', 'skills'), { readBy: SHARED_SKILLS }), s('shared', join(c, 'agents', 'skills'), { readBy: ['amp', 'crush'] }),
    s('codex', join(w.codex, 'skills'), { readBy: ['codex', 'forge'] }), s('codex', join(w.codex, 'skills', '.system'), { source: 'built in' }),
    s('copilot', join(w.copilot, 'skills')),
    s('gemini', join(w.gemini, 'skills'), { readBy: ['gemini', 'antigravity'] }), s('antigravity', join(w.gemini, 'config', 'skills')),
    s('antigravity', join(w.gemini, 'antigravity', 'skills')), s('antigravity', join(w.gemini, 'antigravity-cli', 'skills')),
    s('qwen', join(h, '.qwen', 'skills')), s('opencode', join(c, 'opencode', 'skills')), s('amp', join(c, 'amp', 'skills')),
    s('crush', join(w.env.CRUSH_SKILLS_DIR ?? join(c, 'crush', 'skills'))), s('droid', join(factoryHome(w), 'skills')), s('droid', join(h, '.agent', 'skills')),
    s('cursor', join(h, '.cursor', 'skills'), { readBy: ['cursor', 'forge'] }), s('cursor', join(h, '.cursor', 'skills-cursor'), { source: 'built in' }), s('windsurf', join(c, 'devin', 'skills')), s('windsurf', join(h, '.codeium', 'windsurf', 'skills')),
    s('grok', join(w.env.GROK_HOME ?? join(h, '.grok'), 'skills')), s('kiro', join(kiroHome(w), 'skills')), s('cline', join(h, '.cline', 'skills')),
    s('kilo-code', join(h, '.kilo', 'skills')), s('hermes', join(hermesHome(w), 'skills')), s('openclaw', join(h, '.openclaw', 'skills')),
    s('mistral-vibe', join(w.env.VIBE_HOME ?? join(h, '.vibe'), 'skills')), s('command-code', join(h, '.commandcode', 'skills')), s('forge', join(h, '.forge', 'skills')),
    s('omp', join(h, '.omp', 'agent', 'managed-skills')), s('kimicode', join(w.env.KIMI_CODE_HOME ?? join(h, '.kimi-code'), 'skills')),
  ];
  if (w.os === 'win32') out.push(s('crush', join(local(w), 'crush', 'skills')), s('shared', join(local(w), 'agents', 'skills'), { readBy: ['crush'] }));
  return out;
}
export const projectSkills = (dir: string): SkillSpot[] => [
  { agent: 'claude-code', dir: join(dir, '.claude', 'skills'), readBy: CLAUDE_SKILLS }, { agent: 'copilot', dir: join(dir, '.github', 'skills') },
  { agent: 'shared', dir: join(dir, '.agents', 'skills'), readBy: SHARED_SKILLS },
  ...([['cursor', '.cursor'], ['gemini', '.gemini'], ['qwen', '.qwen'], ['opencode', '.opencode'], ['crush', '.crush'], ['droid', '.factory'], ['droid', '.agent'],
    ['kiro', '.kiro'], ['cline', '.cline'], ['cline', '.clinerules'], ['kilo-code', '.kilo'], ['windsurf', '.devin'], ['windsurf', '.windsurf'], ['grok', '.grok'],
    ['hermes', '.hermes'], ['command-code', '.commandcode'], ['forge', '.forge'], ['codex', '.codex'], ['omp', '.omp']] as const)
    .map(([agent, d]) => ({ agent, dir: join(dir, d, 'skills') })),
];

// Where an admin puts connectors and skills for everyone on the machine (Claude Code: code.claude.com/docs/en/managed-mcp)
// The folder an agent keeps its things in, for a file or folder the table names: ~/.kiro, ~/.config/opencode,
// %APPDATA%\Zed, ~/Library/Application Support/Claude. The discovery check walks these.
export function agentHome(path: string, home: string): string {
  const rel = relative(home, path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return dirname(path);
  const s = rel.split(/[\\/]/), n = s[0] === '.config' ? 2 : s[0] === 'AppData' || s[0] === 'Library' ? 3 : 1;
  return join(home, ...s.slice(0, Math.min(n, s.length - 1) || 1));
}
// The folders and files inside a project that the table names, relative to the project
export const projectNames = (): { dirs: string[]; files: string[] } => {
  const all = [...projectMcp('').map(s => s.file), ...projectSkills('').map(s => s.dir), join('.continue', 'mcpServers')];
  return { dirs: [...new Set(all.filter(x => /[\\/]/.test(x)).map(x => x.split(/[\\/]/)[0]))], files: [...new Set(all.filter(x => !/[\\/]/.test(x)))] };
};

export function managedDirs(w: Where): { claude: string; codex: string | null } {
  const claude = w.os === 'darwin' ? '/Library/Application Support/ClaudeCode' : w.os === 'win32' ? join(w.env.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode') : '/etc/claude-code';
  return { claude, codex: w.os === 'win32' ? null : '/etc/codex' };
}
