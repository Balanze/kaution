// What each MCP connector can do: its tools, what it says it is for, and the files on this computer that describe it. KAUTION
// never starts a connector to ask. It reads what agents already wrote down: Cursor saves every connector's tools as files,
// Claude Code notes them in its session logs, a Desktop Extension lists them in its manifest, and every agent's log names the
// ones it called. All of it was written by the connector's maker, so it is shown as text, masked and cut to a size.
import { closeSync, existsSync, openSync, readSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { Db } from './db.ts';
import type { Connector, Places } from './inventory.ts';
import { redact } from './detect.ts';
import { isCallTo, isServer, squash } from './names.ts';
import { samePath } from './paths.ts';
import { isFile, ls } from './sources/generic.ts';

export type Arg = { name: string; about: string; required: boolean };
export type Known = { name: string; about: string; args: Arg[] };
// One connector as one agent described it. said: the name that agent uses for it; file: where it was read
export type Book = { agent: string; said: string; about: string; tools: Known[]; file: string | null };
export type Tool = Known & { calls: number; last: number | null };

const line = (s: unknown, max: number) => redact(typeof s === 'string' ? s.trim() : '').slice(0, max);
export function known(t: any): Known | null {
  if (!t || typeof t.name !== 'string' || !t.name) return null;
  const s = t.inputSchema ?? t.input_schema ?? t.arguments ?? t.parameters ?? {}, need: unknown[] = Array.isArray(s.required) ? s.required : [];
  const props = s.properties && typeof s.properties === 'object' ? Object.entries<any>(s.properties) : [];
  return { name: line(t.name, 120), about: line(t.description, 1500), args: props.slice(0, 40).map(([n, v]) => ({ name: line(n, 80), about: line(v?.description, 300), required: need.includes(n) })) };
}
const json = (f: string) => { try { return statSync(f).size > 4 << 20 ? null : JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
const text = (f: string, max: number) => { try { return statSync(f).size > 4 << 20 ? '' : readFileSync(f, 'utf8').slice(0, max); } catch { return ''; } };
const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };

// ---------- What agents wrote down ----------
// <agent folder>/mcps/<connector>/{SERVER_METADATA.json, INSTRUCTIONS.md, tools/<tool>.json}, there or one project folder down, as
// Cursor keeps it. Any agent's folder is looked in, so another one that saves them this way is read too.
const saved = new Map<string, { at: number; book: Book }>();
function savedBooks(p: Places): Book[] {
  const out = new Map<string, { at: number; book: Book }>();
  for (const dot of ls(p.home).filter(n => n.startsWith('.'))) {
    const root = join(p.home, dot), folders = [join(root, 'mcps'), ...ls(join(root, 'projects')).map(d => join(root, 'projects', d, 'mcps'))];
    for (const dir of folders) for (const id of ls(dir)) {
      const at = join(dir, id), tools = join(at, 'tools'), when = Math.max(mtime(at), mtime(tools)); if (!mtime(tools)) continue;
      let had = saved.get(at);
      if (had?.at !== when) {
        const meta = json(join(at, 'SERVER_METADATA.json')), notes = join(at, 'INSTRUCTIONS.md');
        had = { at: when, book: { agent: dot.slice(1), said: line(meta?.serverIdentifier ?? meta?.serverName ?? id, 120), about: line(text(notes, 8000), 8000), file: isFile(notes) ? notes : tools,
          tools: ls(tools).filter(n => n.endsWith('.json')).slice(0, 500).flatMap(n => known(json(join(tools, n))) ?? []) } };
        saved.set(at, had);
      }
      const k = `${had.book.agent}|${squash(had.book.said)}`; if (!out.has(k) || out.get(k)!.at < had.at) out.set(k, had);
    }
  }
  return [...out.values()].map(x => x.book);
}

// Claude Code's logs carry the names of the tools a session was given, the ones it looked up in full, and what each connector
// says about itself. Only what was added since the last look is read, and only those lines are parsed.
const MARKS = ['"type":"deferred_tools_delta"', '"type":"deferred_tools_record"', '"type":"mcp_instructions_delta"'].map(m => Buffer.from(m));
const NEWEST = 40, CHUNK = 16 << 20;
type Log = { read: number; tools: Map<string, Map<string, Known>>; about: Map<string, string> };
const logs = new Map<string, Log>();
const strip = (s: string) => s.replace(/^This connector is named "[^"]*", whatever its own instructions below say\.\s*/, '');
function take(l: Log, row: Buffer) {
  let a: any; try { a = JSON.parse(row.toString('utf8')).attachment; } catch { return; }
  const add = (full: unknown, t: any) => { const m = typeof full === 'string' ? /^mcp__(.+?)__(.+)$/.exec(full) : null, k = m && known({ ...t, name: m[2] }); if (!m || !k) return;
    const of = l.tools.get(m[1]) ?? l.tools.set(m[1], new Map()).get(m[1])!, had = of.get(k.name); if (!had || k.about || !had.about) of.set(k.name, k); };
  if (a?.type === 'deferred_tools_delta') for (const n of a.addedNames ?? []) add(n, {});
  if (a?.type === 'deferred_tools_record') for (const t of a.entries ?? []) add(t?.name, t);
  if (a?.type === 'mcp_instructions_delta') (a.addedNames ?? []).forEach((n: unknown, i: number) => { const s = a.addedServerInstructions?.[i] ?? String(a.addedBlocks?.[i] ?? '').replace(/^## .*\n/, ''); if (typeof n === 'string' && s) l.about.set(n, line(strip(String(s)), 8000)); });
}
function readLog(f: string, size: number): Log {
  let l = logs.get(f); if (!l || size < l.read) logs.set(f, l = { read: 0, tools: new Map(), about: new Map() });
  if (size === l.read) return l;
  let fd: number; try { fd = openSync(f, 'r'); } catch { return l; }
  try {
    for (let rest = Buffer.alloc(0), at = l.read; at < size;) {
      const b = Buffer.alloc(Math.min(CHUNK, size - at)), n = readSync(fd, b, 0, b.length, at); if (!n) break; at += n;
      const all = rest.length ? Buffer.concat([rest, b.subarray(0, n)]) : b.subarray(0, n), end = all.lastIndexOf(10) + 1;
      const seen = new Set<number>();
      for (const m of MARKS) for (let i = all.indexOf(m); i >= 0 && i < end; ) { const from = all.lastIndexOf(10, i) + 1, to = all.indexOf(10, i); if (!seen.has(from)) { seen.add(from); take(l, all.subarray(from, to)); } i = all.indexOf(m, to); }
      rest = Buffer.from(all.subarray(end)); l.read = at - rest.length; // a line still being written is read next time
      if (rest.length > 64 << 20) break;
    }
  } finally { closeSync(fd); }
  return l;
}
function loggedBooks(p: Places): Book[] {
  const root = join(p.claude, 'projects'), files = ls(root).flatMap(d => ls(join(root, d)).filter(n => n.endsWith('.jsonl')).map(n => join(root, d, n)))
    .flatMap(f => { try { const s = statSync(f); return [{ f, at: s.mtimeMs, size: s.size }]; } catch { return []; } }).sort((a, b) => b.at - a.at).slice(0, NEWEST);
  const out = new Map<string, Book>(), book = (said: string, f: string) => { const k = squash(said); return out.get(k) ?? out.set(k, { agent: 'claude-code', said, about: '', tools: [], file: f }).get(k)!; };
  for (const { f, size } of files) { // newest first, so what is there already is the later word
    const l = readLog(f, size);
    for (const [said, tools] of l.tools) { const b = book(said, f); for (const t of tools.values()) { const i = b.tools.findIndex(x => x.name === t.name); if (i < 0) b.tools.push(t); else if (!b.tools[i].about && t.about) b.tools[i] = t; } }
    for (const [said, about] of l.about) { const b = book(said, f); b.about ||= about; }
  }
  return [...out.values()];
}
export const books = (p: Places): Book[] => [...savedBooks(p), ...loggedBooks(p)];

// ---------- One connector ----------
const readers = (c: Connector) => [c.agent, ...(c.readBy ?? [])];
const manifestOf = (c: Connector) => { const f = c.places.map(p => p.file).find(f => basename(f) === 'manifest.json'); return f ? json(f) : null; };
// Is this the connector an agent means by that name? A plugin's is plugin_<plugin>_<name>; one from your account has an id, or claude_ai_<name>
export function serves(c: Connector, said: string): boolean {
  const s = squash(said), n = squash(c.name);
  if (c.account) return s === squash(c.account) || s === n || s === `claude_ai_${n}`;
  const from = c.places.flatMap(p => /^plugin (.+?)(?: \(|,|$)/.exec(p.source)?.[1] ?? []);
  if (/^plugin[_:]/.test(said) && (from.length || !s.endsWith(`_${n}`))) return from.some(x => s === squash(`plugin_${x}_${c.name}`));
  return !/^plugin[_:]/.test(said) && isServer(said, c.name);
}
// A tool's own name, without the connector's in front of it
function bare(tool: string, name: string) {
  const m = /^mcp__.+?__(.+)$/.exec(tool); if (m) return m[1];
  const start = new RegExp(`^(?:mcp[^a-z0-9]+)?(?:user[^a-z0-9]+)?${squash(name).split('_').join('[^a-z0-9]+')}[^a-z0-9]+`, 'i');
  return tool.replace(start, '') || tool;
}
export type Called = { agent: string; tool: string; n: number; last: number | null };
export const called = (db: Db): Called[] => db.prepare("SELECT s.agent, e.tool, count(*) n, max(e.ts) last FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' AND e.tool IS NOT NULL GROUP BY 1, 2").all() as any[];

// Its books: only from agents that load it, as another agent can have a different program under the same name
const booksOf = (c: Connector, all: Book[]) => all.filter(b => readers(c).includes(b.agent) && serves(c, b.said));
// What Claude Code offers in place of a connector's own tools until you sign in to it
const SIGN_IN = /^(complete_)?authenticat(e|ion)$/;
// Every tool known, the most used first. listed: the list came from the connector, not only from the calls in the logs
export function toolsOf(c: Connector, all: Book[], calls: Called[], own: Known[] = []): { tools: Tool[]; listed: boolean; signIn: boolean } {
  const out = new Map<string, Tool>(), manifest = manifestOf(c), put = (t: Known) => { const k = squash(t.name), had = out.get(k); if (!had) out.set(k, { ...t, calls: 0, last: null }); else if (!had.about && t.about) Object.assign(had, { about: t.about, args: t.args }); };
  let signIn = false;
  for (const t of own) put(t);
  if (!own.length) for (const t of [...booksOf(c, all).flatMap(b => b.tools), ...(Array.isArray(manifest?.tools) ? manifest.tools : []).flatMap((t: any) => known(t) ?? [])]) if (SIGN_IN.test(t.name)) signIn = true; else put(t);
  const listed = out.size > 0, strict = (a: string) => a === 'claude-code' || a === 'codex';
  for (const r of c.calls ? calls : []) { // none counted for it: they were another's, set up under the same name
    if (!readers(c).includes(r.agent)) continue;
    const said = /^mcp__(.+?)__/.exec(r.tool)?.[1]; if (said ? !serves(c, said) : c.account || !isCallTo(r.tool, c.name, strict(r.agent))) continue;
    const name = line(bare(r.tool, c.name), 120), k = squash(name), had = out.get(k) ?? out.set(k, { name, about: '', args: [], calls: 0, last: null }).get(k)!;
    had.calls += r.n; if (r.last != null) had.last = Math.max(had.last ?? 0, r.last);
  }
  return { tools: [...out.values()].sort((a, b) => b.calls - a.calls), listed, signIn: signIn && !out.size }; // the rest stay in the order they were listed
}

// ---------- The files that describe it ----------
const RUNNERS = /^(npx|bunx|pnpx|pnpm|yarn|npm|bun)(\.exe|\.cmd)?$/i;
const readme = (d: string) => { const n = ls(d).find(n => /^readme(\.md|\.txt)?$/i.test(n)); return n ? join(d, n) : null; };
// The folder a program belongs to: the nearest one up that says what it is. Never the home folder or a drive
function rootOf(file: string, home: string): string | null {
  let d = dirname(file);
  for (let i = 0; i < 5 && dirname(d) !== d && !samePath(d, home); i++, d = dirname(d)) if (['package.json', 'pyproject.toml', 'manifest.json', '.claude-plugin', 'Cargo.toml', 'go.mod'].some(n => existsSync(join(d, n)))) return d;
  return null;
}
// A package npx keeps: <npm cache>/_npx/<hash>/node_modules/<package>
function npxFolder(c: Connector, p: Places): string | null {
  const words = [c.command ?? '', ...c.args], run = words.findIndex(w => RUNNERS.test(w.split(/[\\/]/).pop() ?? '')); if (run < 0) return null; // "cmd /c npx …" on Windows
  const name = words.slice(run + 1).find(w => /^(@[\w.-]+\/)?[\w.-]+(@[\w.^~-]+)?$/.test(w) && !/^-|^(dlx|exec|x|run)$/.test(w))?.replace(/(?<=.)@[^/]*$/, ''); if (!name) return null;
  for (const cache of [join(p.env.LOCALAPPDATA ?? join(p.home, 'AppData', 'Local'), 'npm-cache'), join(p.home, '.npm')])
    for (const h of ls(join(cache, '_npx'))) { const d = join(cache, '_npx', h, 'node_modules', ...name.split('/')); if (isFile(join(d, 'package.json'))) return d; }
  return null;
}
// The first paragraph of a readme that is words: not its title, badges, pictures or code
const opening = (t: string) => t.replace(/<!--[\s\S]*?-->|```[\s\S]*?```/g, '').split(/\r?\n\s*\r?\n/).map(x => x.trim()).find(x => x.length > 30 && !/^(#|<|!\[|\[!|\||[-*] |>)/.test(x))?.replace(/\s+/g, ' ') ?? '';

export type About = { purpose: string; from: string; instructions: string; docs: { label: string; path: string }[] };
export function aboutOf(c: Connector, all: Book[], p: Places): About {
  const its = booksOf(c, all), said = its.find(b => b.about), docs = new Map<string, string>(), add = (path: string | null | undefined, label: string) => { if (path && !docs.has(path) && existsSync(path)) docs.set(path, label); };
  const folders = new Set<string>();
  for (const x of c.places) if (/^(plugin|extension) /.test(x.source) && x.file) { const d = rootOf(x.file, p.home); if (d) folders.add(d); }
  for (const w of [c.command, ...c.args]) if (w && isAbsolute(w) && !/^(node|python\d?(\.\d+)?|deno|bun|uvx?|docker|npx)(\.exe|\.cmd)?$/i.test(basename(w)) && isFile(w)) { const d = rootOf(w, p.home); if (d) folders.add(d); }
  const npx = npxFolder(c, p); if (npx) folders.add(npx);
  let purpose = '', from = '';
  for (const d of folders) {
    const r = readme(d); add(r, 'Its readme');
    const j = [json(join(d, 'package.json')), json(join(d, '.claude-plugin', 'plugin.json')), json(join(d, 'manifest.json'))].find(x => typeof x?.description === 'string' && x.description.trim());
    if (!purpose && j) { purpose = line(j.description, 1200); from = 'its package'; }
    if (!purpose && r) { purpose = line(opening(text(r, 20_000)), 1200); from = 'its readme'; }
  }
  if (said) { purpose = line(said.about.split(/\r?\n\s*\r?\n/)[0], 1200); from = 'what it tells agents'; }
  for (const b of its) add(b.file, b.agent === 'claude-code' ? 'A session log that lists its tools' : basename(b.file ?? '') === 'tools' ? 'Its tools, one file each' : 'Its own instructions, as the agent saved them');
  for (const x of c.places) add(x.file, 'Where it is set up');
  return { purpose, from: purpose ? from : '', instructions: said && said.about.length > purpose.length ? said.about : '', docs: [...docs].map(([path, label]) => ({ path, label })) };
}
