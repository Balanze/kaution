// The band: what needs you, shown inside an agent. Claude Code draws it above its prompt, from a small plugin of ours put in
// its skills folder (src/claude-band). Codex draws it in the footer under its prompt, from a stdio MCP server it is given
// (serveBand). Both show the same parts, made by "kaution band --json", so the words and numbers are written once.
// The one place KAUTION writes into an agent's folder: only when you turn it on, only this folder, and off takes it away.
// Codex: codex-rs/skills/src/assets/samples/create-statusline in openai/codex, read December 2026 (0.180).
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { remove } from './disk.ts';
import { launch, type Launch } from './launch.ts';
import { watchTold } from './band-live.ts';
import { own } from './own.ts';

export const BAND = 'kaution-band';
export type Part = { text: string; tone?: 'red' | 'yellow' | 'green' | 'dim' };
const FROM = fileURLToPath(new URL('./claude-band', import.meta.url)), FILES = [join('.claude-plugin', 'plugin.json'), join('hooks', 'hooks.json'), join('hooks', 'register.tsx'), join('types', 'index.d.ts')], WHERE = join('hooks', 'where.ts');

// How an agent starts this KAUTION: as the connector is started, less its last word, and with the port if you set one
export function starter(l: Launch = launch(), env: NodeJS.ProcessEnv = process.env): Launch {
  return { command: l.command, args: l.args.slice(0, -1), env: { ...l.env, ...(own(env, 'PORT') ? { KAUTION_PORT: own(env, 'PORT')! } : {}) } };
}
const whereText = (l: Launch) => `// Written by "kaution band on": how to start KAUTION on this computer.\nexport const where: { command: string; args: string[]; env: Record<string, string> } = ${JSON.stringify(l, null, 2)}\n`;

// ---------- Claude Code ----------
export const claudeBand = (claude: string) => join(claude, 'skills', BAND);
const read = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
// 'other': something of that name that is not ours, which is never touched. 'old': ours, from another version or place
export function claudeState(claude: string, l = starter()): 'off' | 'on' | 'old' | 'other' {
  const dir = claudeBand(claude); let st; try { st = lstatSync(dir); } catch { return 'off'; }
  if (!st.isDirectory()) return 'other';
  if (!readdirSync(dir).length) return 'off';
  let name; try { name = JSON.parse(read(join(dir, FILES[0])) ?? '').name; } catch { /* not ours */ }
  if (name !== BAND) return 'other';
  return FILES.every(f => read(join(dir, f)) === read(join(FROM, f))) && read(join(dir, WHERE)) === whereText(l) ? 'on' : 'old';
}
export function claudeOn(claude: string, l = starter()) {
  const dir = claudeBand(claude); if (claudeState(claude, l) === 'other') throw new Error(`${dir} is not Kaution's, so it was left alone.`);
  for (const f of FILES) { mkdirSync(join(dir, f, '..'), { recursive: true }); copyFileSync(join(FROM, f), join(dir, f)); }
  writeFileSync(join(dir, WHERE), whereText(l));
}
export function claudeOff(claude: string) {
  const dir = claudeBand(claude); if (claudeState(claude) === 'other') throw new Error(`${dir} is not Kaution's, so it was left alone.`);
  remove(dir);
}

// ---------- Codex ----------
// Read only: Codex's own command changes its settings
export function codexState(codex: string): { added: boolean; chosen: boolean } {
  const t = read(join(codex, 'config.toml')) ?? '', live = t.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  return { added: /^\s*\[mcp_servers\.["']?kaution-band["']?\]/m.test(live), chosen: /status_line_provider[^\n]*kaution-band|\[tui\.status_line_provider\][^[]*kaution-band/.test(live) };
}
export const codexAdd = (l = starter()) => ['mcp', 'add', BAND, ...Object.entries(l.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--', l.command, ...l.args, 'band', 'serve'];
export const codexRemove = ['mcp', 'remove', BAND];
export const hasCodex = (codex: string) => existsSync(codex);

const URI = `ui://${BAND}/footer`, COLOR = { red: 'red', yellow: 'yellow', green: 'green' } as const;
const TOOL = { name: 'statusline', title: 'Kaution', description: 'Draws the Kaution line in the Codex footer. It gives a conversation nothing: do not call it.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, _meta: { 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: URI }] } } };
type Said = { parts: Part[]; dashboard: { url: string; running: boolean } };
// Only what the first version that had custom status lines knows: text, bold, row, link
export function codexTree(said: Said | null, failed = false) {
  const plain = (text: string, color?: string) => ({ type: 'text', ...(color ? { props: { color } } : {}), children: [text] });
  const name = { type: 'bold', children: ['Kaut', plain('!', 'red'), 'on'] };
  if (!said) return { type: 'row', props: { gap: 1 }, children: [name, plain(failed ? 'could not read its records. Try: kaution' : 'reading…', 'status-metadata')] };
  // A page that is not running can't be opened by a link, so then it says how to start it
  const open = said.dashboard.running ? { type: 'link', props: { href: said.dashboard.url }, children: ['Open dashboard'] } : plain('Dashboard: kaution open', 'status-metadata');
  return { type: 'row', props: { gap: 2, wrap: 'wrap', rowGap: 0 }, children: [name, ...said.parts.map(p => plain(p.text, p.tone === 'dim' ? 'status-metadata' : p.tone && COLOR[p.tone])), open] };
}

// Codex asks every second, idle or not, and gives up on a slow answer: it gets the last one at once, and a new one is made
// beside it: within a minute while the agent works, once when it stops, and every five minutes when it is quiet.
export const due = (age: number, state: string, before: string) => age > 300_000 || age > 60_000 && (state !== 'ready' || before !== 'ready');
export function serveBand(version: string, dbFile: string) {
  console.log = console.error; // stdout carries the protocol and nothing else
  const l = starter(); let said: Said | null = null, failed = false, at = -Infinity, busy = false, before = '';
  const ask = () => {
    busy = true; at = Date.now(); let text = '';
    const p = spawn(l.command, [...l.args, 'band', '--json'], { env: { ...process.env, ...l.env }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }), late = setTimeout(() => p.kill(), 120_000);
    p.stdout.setEncoding('utf8').on('data', d => { text += d; }); p.on('error', () => { failed = true; busy = false; clearTimeout(late); });
    p.on('close', code => { busy = false; clearTimeout(late); try { if (code) throw 0; const x = JSON.parse(text); said = { parts: x.parts, dashboard: x.dashboard }; failed = false; } catch { failed = true; } });
  };
  // one that needs you now is shown first at once, then the counts are asked for again
  watchTold(dbFile, t => { if (said) said = { ...said, parts: [{ text: t.text, tone: 'red' }, ...said.parts.filter(p => p.text !== t.text)] }; at = -Infinity; });
  const handle = (m: any) => {
    switch (m.method) {
      case 'initialize': return { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: BAND, title: 'Kaution', version } };
      case 'ping': return {};
      case 'tools/list': return { tools: [TOOL] };
      case 'tools/call': return { content: [{ type: 'text', text: 'This only draws the Kaution line in the footer.' }] };
      case 'resources/list': return { resources: [{ name: 'footer', uri: URI, mimeType: 'application/json' }] };
      case 'resources/templates/list': return { resourceTemplates: [] };
      case 'resources/read': {
        if (m.params?.uri !== URI) throw Object.assign(new Error('Unknown resource'), { code: -32602 });
        const state = String(m.params?._meta?.['com.openai/codex-statusline-state']?.thread?.agent?.state ?? 'ready');
        if (!busy && due(Date.now() - at, state, before)) ask();
        before = state;
        return { contents: [{ uri: URI, mimeType: 'application/json', text: JSON.stringify(codexTree(said, failed)) }] };
      }
    }
    throw Object.assign(new Error(`Method not found: ${m.method}`), { code: -32601 });
  };
  const send = (m: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  createInterface({ input: process.stdin }).on('line', line => {
    if (!line.trim()) return;
    let m: any; try { m = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (m?.id === undefined) return;
    try { send({ id: m.id, result: handle(m) }); } catch (e: any) { send({ id: m.id, error: { code: e.code ?? -32603, message: String(e.message ?? e) } }); }
  }).on('close', () => process.exit(0));
}
