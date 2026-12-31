// Hooks: commands you add that an agent runs at set moments. Only one that runs before a step can stop it, so those are told
// apart from the rest (a sound when it finishes). Read from every place each agent loads them, never changed.
// Places and event names: code.claude.com/docs/en/hooks, learn.chatgpt.com/docs/hooks (Codex),
// docs.github.com/en/copilot/reference/hooks-configuration and geminicli.com/docs/hooks, read December 2026.
import { entries, fileText } from './disk.ts';
import { isAbsolute, join, resolve } from 'node:path';
import type { Db } from './db.ts';
import { redact } from './detect.ts';
import { json } from './guardrails.ts';
import { type Places, placesOf } from './inventory.ts';
import { read, settingsOf } from './newcomers.ts';
import { samePath, under } from './paths.ts';
import { managedDirs } from './surfaces.ts';

// blocks: the events in this file that can stop a step. other: its remaining events. runs: what the blocking ones run. all: every one.
export type Hook = { agent: string; scope: string; file: string; source: string; blocks: string[]; other: string[]; runs: { matcher: string; command: string }[]; all: { event: string; matcher: string; command: string }[] };
// "before a tool", in every spelling agents use: PreToolUse, before_tool_call, beforeShellExecution, tool.execute.before
const BLOCKS = /^(pre|before)[-_.]?(tool|shell|command|exec|mcp|bash|write|edit|read|file)|^permission[-_.]?request|^tool[-_.](execute|call|use)[-_.]before$/i;

const text = fileText;
const ls = (d: string) => entries(d)?.map(e => e.name).sort() ?? [];
const jsonIn = (d: string) => ls(d).filter(f => f.endsWith('.json') && !f.startsWith('.')).map(f => join(d, f));
const obj = (v: any) => v && typeof v === 'object' && !Array.isArray(v) ? v : null;

// The handlers under one event: grouped by matcher (Claude, Codex, Gemini) or listed straight (Copilot). An empty list runs nothing.
const handlers = (v: any) => (Array.isArray(v) ? v : []).flatMap((g: any) => Array.isArray(g?.hooks) ? g.hooks.filter(obj).map((h: any) => ({ matcher: String(g.matcher ?? ''), h })) : obj(g) && (g.command || g.bash || g.powershell || g.exec || g.url || g.type) ? [{ matcher: String(g.matcher ?? ''), h: g }] : []);
const says = (h: any) => redact(String(h.command ?? h.powershell ?? h.bash ?? h.exec ?? h.url ?? h.tool ?? h.type ?? '')).slice(0, 300);

// Codex's TOML, as far as hooks go: [[hooks.Event]] with a matcher, then [[hooks.Event.hooks]] with what it runs.
// shortcut: reads lines, not full TOML; a hook written as one inline table is missed
export function tomlHooks(raw: string): Record<string, any[]> {
  const out: Record<string, any[]> = {}; let event = '', into: any = null;
  for (const l of raw.split(/\r?\n/)) {
    const head = /^\s*\[+\s*([^\]]+?)\s*\]+/.exec(l);
    if (head) {
      const m = /^hooks\.(\w+)(\.hooks)?$/.exec(head[1]); into = null; if (!m) continue;
      event = m[1]; const l = out[event] ??= [];
      if (!m[2]) l.push(into = { hooks: [] }); else { if (!l.length) l.push({ hooks: [] }); l.at(-1).hooks.push(into = {}); }
      continue;
    }
    const kv = into && /^\s*(matcher|type|command|server|tool)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)')/.exec(l);
    if (kv) into[kv[1]] = kv[3] ?? kv[2].replace(/\\(.)/g, '$1');
  }
  return out;
}

export function findHooks(db: Db, p: Places = placesOf()): Hook[] {
  const out: Hook[] = [];
  const add = (agent: string, scope: string, file: string, source: string, events: any) => {
    const blocks: string[] = [], other: string[] = [], runs: Hook['runs'] = [], all: Hook['all'] = [];
    for (const [k, v] of Object.entries(obj(events) ?? {})) { const l = handlers(v); if (!l.length) continue; all.push(...l.map(x => ({ event: k, matcher: x.matcher, command: says(x.h) }))); if (BLOCKS.test(k)) { blocks.push(k); runs.push(...l.map(x => ({ matcher: x.matcher, command: says(x.h) }))); } else other.push(k); }
    if (blocks.length || other.length) out.push({ agent, scope, file, source, blocks, other, runs, all });
  };
  const projects = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path as string).filter(x => !samePath(x, p.home)); // the home folder's own are the global ones
  const real = !!p.apps, win = p.os === 'win32', mac = p.os === 'darwin', shared = p.env.ProgramData ?? 'C:\\ProgramData'; // a machine's own folders are left alone in tests

  // A plugin: hooks/hooks.json, and what its plugin.json names (a file inside the plugin, the hooks themselves, or a list)
  const plugin = (agent: string, scope: string, root: string, manifest: string, name: string) => {
    const seen = new Set<string>(), read = (f: string) => { if (seen.has(f)) return; seen.add(f); add(agent, scope, f, `plugin ${name}`, json(f)?.hooks); };
    const at = join(root, manifest), m = json(at)?.hooks;
    if (agent !== 'codex' || m == null) read(join(root, 'hooks', 'hooks.json')); // Codex reads this one only when the manifest names none
    for (const h of Array.isArray(m) ? m : [m]) if (typeof h === 'string') { const f = resolve(root, h); if (!isAbsolute(h) && under(f, root)) read(f); } else if (obj(h)) add(agent, scope, at, `plugin ${name}`, h.hooks && !Array.isArray(h.hooks) ? h.hooks : h);
  };

  // --- Claude Code: admin settings, yours, each project's, and the plugins that are switched on
  const admin = real ? managedDirs(p).claude : null, set = admin ? [join(admin, 'managed-settings.json'), ...jsonIn(join(admin, 'managed-settings.d'))].map(f => ({ f, j: json(f) })).filter(x => obj(x.j)) : [];
  const adminOnly = set.some(x => x.j.allowManagedHooksOnly === true), last = (l: any[], k: string) => l.reduce((v, x) => x?.[k] ?? v, undefined);
  if (last(set.map(x => x.j), 'disableAllHooks') !== true) {
    for (const { f, j } of set) add('claude-code', 'global', f, 'set by your admin', j.hooks);
    const plugins = json(join(p.claude, 'plugins', 'installed_plugins.json'))?.plugins, forced = Object.assign({}, ...set.map(x => obj(x.j.enabledPlugins)));
    const from = (dir: string, scope: string, above: Record<string, any>) => {
      const files = ['settings.json', 'settings.local.json'].map(n => ({ f: join(dir, n), j: json(join(dir, n)) })).filter(x => obj(x.j));
      const off = last(files.map(x => x.j), 'disableAllHooks') === true, on = Object.assign({}, above, ...files.map(x => obj(x.j.enabledPlugins)), forced);
      if (!off && !adminOnly) for (const { f, j } of files) add('claude-code', scope, f, 'settings', j.hooks);
      for (const [id, l] of Object.entries(obj(plugins) ?? {})) {
        if (on[id] !== true || (scope !== 'global' && above[id] === true) || ((off || adminOnly) && forced[id] !== true)) continue; // one on everywhere is listed once
        const all = [l].flat() as any[], e = all.find(x => scope !== 'global' && x?.projectPath && samePath(x.projectPath, scope)) ?? all.find(x => !x?.projectPath) ?? null;
        if (typeof e?.installPath === 'string') plugin('claude-code', scope, e.installPath, join('.claude-plugin', 'plugin.json'), id.split('@')[0]);
      }
      return { on, off };
    };
    const mine = from(p.claude, 'global', {});
    if (!mine.off) for (const d of projects) from(join(d, '.claude'), d, mine.on);
  }

  // --- Codex: hooks.json and config.toml side by side, admin requirements, and the plugins that are switched on
  const codexAdmin = !real ? null : win ? join(shared, 'OpenAI', 'Codex') : '/etc/codex', needs = codexAdmin ? text(join(codexAdmin, 'requirements.toml')) ?? '' : '';
  const own = text(join(p.codex, 'config.toml')) ?? '', off = (t: string) => /^\s*features\.(?:codex_)?hooks\s*=\s*false/m.test(t) || /^\s*\[features\][^[]*?^\s*(?:codex_)?hooks\s*=\s*false/m.test(t);
  if (!off(needs) && !off(own)) {
    const pair = (dir: string, scope: string, source: string) => { add('codex', scope, join(dir, 'hooks.json'), source, json(join(dir, 'hooks.json'))?.hooks); add('codex', scope, join(dir, 'config.toml'), source, tomlHooks(text(join(dir, 'config.toml')) ?? '')); };
    if (codexAdmin) { pair(codexAdmin, 'global', 'set by your admin'); add('codex', 'global', join(codexAdmin, 'requirements.toml'), 'set by your admin', tomlHooks(needs)); }
    if (!/^\s*allow_managed_hooks_only\s*=\s*true/m.test(needs)) {
      pair(p.codex, 'global', 'settings');
      for (const d of projects) pair(join(d, '.codex'), d, 'settings');
      for (const m of own.matchAll(/^\s*\[plugins\."([^"@]+)@([^"]+)"\]([^[]*)/gm)) if (/^\s*enabled\s*=\s*true/m.test(m[3])) {
        const at = join(p.codex, 'plugins', 'cache', m[2], m[1]); for (const v of ls(at)) plugin('codex', 'global', join(at, v), join('.codex-plugin', 'plugin.json'), m[1]);
      }
    }
  }

  // --- Copilot (CLI, and VS Code's agents): hook files, and hooks inside its settings
  const copilot = (f: string, scope: string, source: string) => { const j = json(f); if (j?.disableAllHooks !== true) add('copilot', scope, f, source, j?.hooks); };
  if (real) for (const f of jsonIn(win ? join(shared, 'GitHub', 'Copilot', 'policy.d') : '/etc/github-copilot/policy.d')) copilot(f, 'global', 'set by your admin');
  for (const f of [...jsonIn(join(p.copilot, 'hooks')), join(p.copilot, 'settings.json')]) copilot(f, 'global', 'settings');
  for (const d of projects) for (const f of [...jsonIn(join(d, '.github', 'hooks')), join(d, '.github', 'copilot', 'settings.json'), join(d, '.github', 'copilot', 'settings.local.json')]) copilot(f, d, 'settings');
  for (const m of ls(join(p.copilot, 'installed-plugins'))) for (const n of ls(join(p.copilot, 'installed-plugins', m))) for (const f of ['hooks.json', join('hooks', 'hooks.json')]) copilot(join(p.copilot, 'installed-plugins', m, n, f), 'global', `plugin ${n}`);

  // --- Gemini CLI: its settings, and extensions
  const gemini = (f: string, scope: string, source: string) => add('gemini', scope, f, source, json(f)?.hooks);
  if (real && !win && !mac) gemini('/etc/gemini-cli/settings.json', 'global', 'set by your admin');
  gemini(join(p.gemini, 'settings.json'), 'global', 'settings');
  for (const d of projects) gemini(join(d, '.gemini', 'settings.json'), d, 'settings');
  for (const e of ls(join(p.gemini, 'extensions'))) gemini(join(p.gemini, 'extensions', e, 'hooks', 'hooks.json'), 'global', `extension ${e}`);

  // --- every other agent, listed or new: a "hooks" part in any of its settings files
  for (const s of settingsOf(p, projects)) add(s.agent, s.scope, s.file, 'settings', /\.toml$/i.test(s.file) ? tomlHooks(text(s.file) ?? '') : obj(read(s.file))?.hooks);
  return out;
}
