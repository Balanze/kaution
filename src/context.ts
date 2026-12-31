// Versions the files that steer an agent in a project: CLAUDE.md or AGENTS.md, memory, hooks and permission rules.
import { readFileSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { Db } from './db.ts';
import { detect, redact } from './detect.ts';
import { namesIn } from './disk.ts';

export const GLOBAL = '*'; // project_path for files shared by every project

const DELETED = 'deleted'; // stored as the hash of a version whose file is gone

type Ctx = { kind: string; path: string; project: string };

export function contextFiles(claudeDir: string, projectPath: string, dir: string | null): Ctx[] {
  const out: Ctx[] = [
    { kind: 'claude_md', path: join(projectPath, 'CLAUDE.md'), project: projectPath },
    { kind: 'claude_md', path: join(projectPath, '.claude', 'CLAUDE.md'), project: projectPath },
    { kind: 'hooks', path: join(projectPath, '.claude', 'settings.json'), project: projectPath },
    { kind: 'hooks', path: join(projectPath, '.claude', 'settings.local.json'), project: projectPath },
  ];
  if (dir) {
    const mem = join(claudeDir, 'projects', dir, 'memory');
    for (const f of namesIn(mem)) if (f.endsWith('.md')) out.push({ kind: 'memory', path: join(mem, f), project: projectPath });
  }
  return out;
}

export function globalFiles(claudeDir: string): Ctx[] {
  return [
    { kind: 'claude_md', path: join(claudeDir, 'CLAUDE.md'), project: GLOBAL },
    { kind: 'hooks', path: join(claudeDir, 'settings.json'), project: GLOBAL },
  ];
}

// Codex's own files: `codexDir` for every project, <project>/.codex for one.
export function codexFiles(dir: string, instructions: string, project: string): Ctx[] {
  return [
    { kind: 'agents_md', path: join(instructions, 'AGENTS.md'), project },
    { kind: 'agents_md', path: join(instructions, 'AGENTS.override.md'), project },
    { kind: 'codex_config', path: join(dir, 'config.toml'), project },
    { kind: 'codex_hooks', path: join(dir, 'hooks.json'), project },
  ];
}
// What Antigravity and Copilot read. AGENTS.md in a project is shared by every agent but Claude Code.
export function otherFiles(project: string): Ctx[] {
  const list = (dir: string, re: RegExp, kind: string) => namesIn(join(project, dir)).filter(f => re.test(f)).map(f => ({ kind, path: join(project, dir, f), project }));
  return [
    { kind: 'gemini_md', path: join(project, 'GEMINI.md'), project }, ...list('.agents/rules', /\.md$/, 'gemini_md'), ...list('.agent/rules', /\.md$/, 'gemini_md'),
    { kind: 'copilot_md', path: join(project, '.github', 'copilot-instructions.md'), project }, ...list('.github/instructions', /\.instructions\.md$/, 'copilot_md'),
    ...list('.github/hooks', /\.json$/, 'copilot_hooks'),
  ];
}
function otherGlobal(geminiDir: string, copilotDir: string): Ctx[] {
  const hooks = namesIn(join(copilotDir, 'hooks')).filter(f => f.endsWith('.json'));
  return [{ kind: 'gemini_md', path: join(geminiDir, 'GEMINI.md'), project: GLOBAL }, ...hooks.map(f => ({ kind: 'copilot_hooks', path: join(copilotDir, 'hooks', f), project: GLOBAL }))];
}

function codexMemory(codexDir: string): Ctx[] {
  return namesIn(codexDir).filter(f => /^memories_\d+\.sqlite$/.test(f)).map(f => ({ kind: 'codex_memory', path: join(codexDir, f), project: GLOBAL }));
}

// The parts of Codex's config.toml that make it run things. An allow-list: the file also holds tokens and env values,
// and arguments are left out because passwords are often passed that way.
// shortcut: reads lines, not full TOML; inline tables such as `mcp_servers = { … }` are missed
export function codexConfig(raw: string): string {
  const out: string[] = [];
  let section = '', shown = '', open = 0;
  for (const l of raw.split('\n')) {
    if (open > 0) { out.push(l); open += depth(l); continue; } // rest of a multi-line list
    const head = l.match(/^\s*\[+\s*([^\]]+?)\s*\]+/);
    if (head) { section = head[1]; continue; }
    const files = /^permissions\.[^.]+(\.filesystem\b.*)?$/.test(section); // what each permission profile lets commands read and write
    const key = l.match(files ? /^\s*("[^"]*"|'[^']*'|[\w-]+)\s*=/ : /^\s*([\w-]+)\s*=/)?.[1];
    if (!key) continue;
    const keep = files ? true : section === '' ? /^(notify|approval_policy|sandbox_mode|default_permissions|cli_auth_credentials_store)$/.test(key) : section === 'sandbox_workspace_write' ? true : /^hooks\b/.test(section) ? !/env|header|token/i.test(section + key)
      : /^plugins\./.test(section) ? key === 'enabled' : /^mcp_servers\.(?:"[^"]*"|[^.]+)$/.test(section) && /^(command|enabled)$/.test(key);
    if (!keep) continue;
    if (section !== shown) out.push('', `[${shown = section}]`);
    out.push(l);
    open = depth(l);
  }
  return redact(out.join('\n').trim());
}
const depth = (l: string) => { const s = l.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, ''); return (s.match(/[[{]/g)?.length ?? 0) - (s.match(/[\]}]/g)?.length ?? 0); };

function read(c: Ctx): { content: string; hash: string } | null {
  const of = (content: string, what = content) => ({ content, hash: createHash('sha256').update(what).digest('hex') });
  try {
    if (c.kind === 'codex_memory') { // a private database: note that it changed, never open it
      const st = statSync(c.path);
      return of('', `${st.size} ${st.mtimeMs}`);
    }
    const raw = readFileSync(c.path, 'utf8');
    if (c.kind === 'codex_config') return of(codexConfig(raw));
    if (!/hooks$/.test(c.kind)) return of(raw);
    // settings can hold env vars/tokens: keep only the hooks and permission rules, and mask those (a rule can hold a key)
    const j = JSON.parse(raw), keep = j.permissions && c.kind === 'hooks' ? { hooks: j.hooks ?? {}, permissions: j.permissions } : j.hooks ?? {};
    return of(redact(JSON.stringify(keep, null, 2)));
  } catch { return null; }
}

// Store a new version when content changed; attribute it to the session that last edited the path.
export function snapshotContext(db: Db, claudeDir: string, codexDir?: string, others?: { gemini: string; copilot: string }): number {
  const ins = db.prepare('INSERT OR IGNORE INTO context_versions(project_path, kind, path, hash, ts, content, changed_by_session) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const prev = db.prepare('SELECT ts t, hash FROM context_versions WHERE path=? ORDER BY ts DESC LIMIT 1');
  const fix = db.prepare('UPDATE context_versions SET hash=?, content=? WHERE path=? AND ts=?');
  const files = globalFiles(claudeDir);
  if (codexDir) files.push(...codexFiles(codexDir, codexDir, GLOBAL), ...codexMemory(codexDir));
  if (others) files.push(...otherGlobal(others.gemini, others.copilot));
  for (const p of db.prepare('SELECT path, dir FROM projects').all() as any[]) {
    if (!isAbsolute(p.path)) continue; // a chat with no folder open
    files.push(...contextFiles(claudeDir, p.path, p.dir));
    if (codexDir) files.push(...codexFiles(join(p.path, '.codex'), p.path, p.path));
    if (others) files.push(...otherFiles(p.path));
  }
  // memory files are found by listing the folder, so a deleted one has to come from what we saw before
  const listed = new Set(files.map(f => f.path));
  for (const k of db.prepare('SELECT DISTINCT path, kind, project_path project FROM context_versions').all() as any[])
    if (!listed.has(k.path)) files.push(k);
  let added = 0;
  for (const c of files) {
    const now = read(c);
    if (!now) {
      // gone, not just unreadable: record it, or later sessions would still list it as in effect
      const last = prev.get(c.path) as any;
      if (last && last.hash !== DELETED && !existsSync(c.path)) added += Number(ins.run(c.project, c.kind, c.path, DELETED, Date.now(), null, null).changes);
      continue;
    }
    const { content, hash } = now;
    const last = prev.get(c.path) as any;
    if (last?.hash === hash) continue; // unchanged (a revert to older content still counts as a new version)
    let ts: number; try { ts = Math.round(statSync(c.path).mtimeMs); } catch { continue; } // deleted since it was read: the next scan says so
    // same file, but this version of KAUTION keeps more of it (permission rules): not a change to show
    if (last?.t === ts) { fix.run(hash, content, c.path, ts); continue; }
    added += Number(ins.run(c.project, c.kind, c.path, hash, ts, content, null).changes);
  }
  attribute(db);
  return added;
}

// Fill in which session wrote each unattributed version. Runs every scan, because a file can change
// before the transcript line for the edit that changed it has been written.
function attribute(db: Db): void {
  const open = db.prepare('SELECT id, path, ts, hash, content FROM context_versions WHERE changed_by_session IS NULL').all() as any[];
  if (!open.length) return;
  const editor = db.prepare(`SELECT session_id FROM file_changes WHERE path=?1 AND ts <= ?2 + 5000
    AND ts > coalesce((SELECT max(ts) FROM context_versions WHERE path=?1 AND ts < ?2), 0) ORDER BY ts DESC LIMIT 1`);
  const set = db.prepare('UPDATE context_versions SET changed_by_session=? WHERE id=?');
  const finding = db.prepare("INSERT OR IGNORE INTO findings(session_id, ref, field, type, masked, sure, name) VALUES (?, ?, 'context', ?, ?, ?, ?)");
  for (const v of open) {
    const by = (editor.get(v.path, v.ts) as any)?.session_id;
    if (!by) continue; // edited by hand or by another tool, or the transcript isn't written yet
    set.run(by, v.id);
    // memory can hold personal data too: findings go on the session that wrote it
    for (const f of detect(v.content)) finding.run(by, `ctx:${v.hash}`, f.type, f.masked, +f.sure, f.name);
  }
}

const READS: Record<string, string[]> = { 'claude-code': ['claude_md', 'memory', 'hooks'], codex: ['codex_config', 'codex_hooks', 'codex_memory'], antigravity: ['gemini_md'], copilot: ['copilot_md', 'copilot_hooks'] };

// Latest version of each context file at time `ts` for a project (incl. global files) that this agent reads.
export function contextAt(db: Db, projectPath: string, ts: number, agent = 'claude-code'): any[] {
  return db.prepare(`SELECT kind, path, project_path, hash, ts, changed_by_session FROM context_versions c
    WHERE project_path IN (?, ?) AND hash != 'deleted' AND ts <= ? AND ts = (SELECT max(ts) FROM context_versions WHERE path=c.path AND ts <= ?)
      AND (kind IN (SELECT value FROM json_each(?)) OR (kind='agents_md' AND ?))
    ORDER BY kind, path`).all(projectPath, GLOBAL, ts, ts, JSON.stringify(READS[agent] ?? []), agent === 'claude-code' ? 0 : 1).filter((c: any) => c.kind !== 'agents_md' || c.project_path !== GLOBAL || agent === 'codex');
}
