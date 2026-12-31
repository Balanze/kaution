// Access review: every recorded tool call that touched a secret, config that runs code, or the instructions and memory
// that steer an agent, for you to look at. You acknowledge each one or mark it "Needs a guardrail". Only what was already
// recorded is read, and only KAUTION's own database is written. What would stop one next time is in guardrails.ts.
import type { Db } from './db.ts';
import { canon } from './canon.ts';
import { setReview } from './reviews.ts';
import { projectName } from './names.ts';
import { runsItself, touches } from './touch.ts';

export type Tier = 'secret' | 'exec' | 'steer';
export type Action = 'read' | 'write' | 'run';
export type State = 'pending' | 'ok' | 'guard'; // guard: you want a guardrail, so it can't happen again without asking you

// Matched without case against paths and commands with \ turned into /. The first kind that matches wins, secrets first.
const B = String.raw`(?:^|[\s/'"\x60=:(<>@,;|&])`, E = String.raw`(?=$|[\s'"\x60;|&()<>,:\]}*])`; // where a name starts and ends: not "my.npmrc", not "xCLAUDE.md"
const any = (...s: string[]) => new RegExp(s.join('|'), 'i');
export const TIERS: Record<Tier, { name: string; why: string; re: RegExp }> = {
  secret: { name: 'Secrets and credentials', why: 'Reading it can leak a key or token.', re: any(
    // .env and .env.local, not the templates people commit
    B + String.raw`\.env(?:\.(?![\w.-]*(?:example|sample|template|dist|defaults?)\b)[\w.-]+)?` + E,
    String.raw`\.claude/\.credentials\.json`, String.raw`\.codex/auth\.json`, String.raw`\.gemini/(?:oauth_creds|google_accounts)\.json`,
    String.raw`\.ssh/(?!known_hosts)(?![\w.-]*\.pub\b)[\w.-]+`, B + String.raw`\.aws/`, B + String.raw`\.azure/`, String.raw`(?:\.config|AppData/Roaming)/gcloud/`,
    String.raw`\.(?!vscode|git)[a-z][\w-]*/(?:auth|credentials|oauth_creds)\.json`, String.raw`\.kube/config\b`, String.raw`\.docker/config\.json`, String.raw`\.git-credentials`, B + String.raw`\.(?:netrc|npmrc|pypirc)\b`,
    B + String.raw`[\w.~-]*[\w-]\.(?:pem|key|pfx|p12)(?=$|[\s'"\x60;|&])`) },
  exec: { name: 'Config that runs code', why: 'Changing it can make an agent run a command, start a server or skip a prompt next time.', re: any(
    String.raw`\.claude/settings[\w.-]*\.json`, String.raw`managed-settings\.json`, B + String.raw`\.claude\.json`, B + String.raw`\.mcp\.json`, String.raw`\.claude/hooks/`,
    String.raw`\.codex/(?:config\.toml|hooks\.json)`, String.raw`\.gemini/settings\.json`, String.raw`\.cursor/mcp\.json`, String.raw`\.vscode/(?:mcp|settings|tasks)\.json`,
    String.raw`\.copilot/mcp-config\.json`, String.raw`\.github/hooks/`, String.raw`codeium/windsurf/mcp_config\.json`, String.raw`cline_mcp_settings\.json`, String.raw`\.aider\.conf\.yml`,
    String.raw`\.(?!vscode|git|idea|devcontainer|storybook|yarn|next|nuxt|expo|github|docker|cargo|kube|aws|azure)[a-z][\w-]*/(?:settings(?:\.local)?|config|hooks|mcp|permissions)\.(?:jsonc?|toml|ya?ml)\b`, // any other agent's own settings
    String.raw`\.git/hooks/`, String.raw`\.husky/`, B + String.raw`package\.json\b`) }, // an allow rule like Bash(npm test) runs whatever "test" says
  steer: { name: 'Instructions and memory', why: 'Changing it steers what an agent does in every later session.', re: any(
    B + String.raw`(?:CLAUDE(?:\.local)?|AGENTS(?:\.override)?|GEMINI|CONVENTIONS)\.md\b`, String.raw`\.claude/(?:rules|skills|agents|commands|output-styles|agent-memory)/`,
    String.raw`\.claude/projects/[^/]+/memory/`, String.raw`\.codex/memories/`, B + String.raw`\.(?:cursorrules|windsurfrules|clinerules)\b`, String.raw`\.(?!git|vscode|cache|next|venv)[a-z][\w-]*/(?:rules|skills|memory|memories)/`,
    String.raw`\.github/(?:copilot-instructions\.md|(?:instructions|agents|skills|prompts)/)`, String.raw`Code/User/memories/`) },
};
const ORDER = Object.keys(TIERS) as Tier[];
// A part every name above has: one cheap test rules out nearly every call. A new name must be covered here too.
const HINT = /\.(?:env|ssh|aws|azure|claude|codex|gemini|git|kube|docker|config|netrc|npmrc|pypirc|pem|key|pfx|p12|mcp|cursor|vscode|copilot|husky|windsurf|cline|aider|json|toml|ya?ml|md|[a-z][\w-]*\/(?:rules|skills|memory|memories)\/)|gcloud|cline_mcp|memories/i;

export const slash = (s: string) => s.replace(/\\/g, '/');
// The most serious kind a path or command names, and the part that matched.
export function classify(text: string): { tier: Tier; matched: string } | null {
  const s = slash(text);
  if (!HINT.test(s)) return null;
  for (const tier of ORDER) { const m = TIERS[tier].re.exec(s); if (m) return { tier, matched: m[0].replace(/^[\s'"`=:/(<>@,;|&]+/, '') }; }
  return null;
}

// What a tool did, from its name in any agent's log. A connector's tool is judged by its own part of the name.
const SHELL = /shell|terminal|command|^exec|start_process/i, WRITES = /write|edit|create|patch|replace|move|rename|delete|remove|change|insert|append/i;
export function actionOf(tool: string): Action {
  const t = tool.split('__').pop()!;
  return canon(t) === 'Bash' || SHELL.test(t) ? 'run' : WRITES.test(t) ? 'write' : 'read';
}
// Changes to config and instructions, commands that change them, and anything at all done to a secret. Not plain reads of the rest.
export const toReview = (tier: Tier, action: Action) => tier === 'secret' || action !== 'read';

// Tools whose target is not a file they touched: lists of names, searches of the web, tasks and questions
const SKIP = /^(Glob|LS|ToolSearch|WebFetch|WebSearch|Agent|Task\w*|Skill|AskUserQuestion|Todo\w*|\w+PlanMode)$/i;
const PATHS = /^(paths?|files?|file_?paths?|absolute_?paths?|file_?names?|source|destination|(old|new|target|move)_?(path|file))$/i, COMMANDS = /^(cmd|commands?|command_?line|script)$/i;
const parse = (t: string | null) => { try { return JSON.parse(t ?? ''); } catch { return null; } };

// VS Code's Copilot says it in words with a link: "Created [](file:///c%3A/app/x.ts)"
function linked(t: string): string {
  const m = /\]\(file:\/\/([^)\s]+)\)/.exec(t); if (!m) return t;
  try { return decodeURIComponent(m[1]).replace(/^\/([A-Za-z]:)/, '$1').replace(/#.*$/, ''); } catch { return t; }
}
// The most serious thing a command did: any use of a secret, and a change to config or instructions. Only naming one is neither.
const seen = new Map<string, { tier: Tier; matched: string } | null>();
export function commandHit(cmd: string, project: string | null): { tier: Tier; matched: string } | null {
  if (!HINT.test(slash(cmd))) return null;
  const k = `${project}\n${cmd}`; if (seen.has(k)) return seen.get(k)!;
  let best: { tier: Tier; matched: string } | null = null;
  for (const t of touches(cmd, project)) {
    const hit = classify(t.what); if (!hit || (hit.tier !== 'secret' && t.how !== 'change')) continue;
    if (/(^|\/)package\.json$/i.test(hit.matched) && /package\.json\b/.test(cmd) && !runsItself(cmd.length > 400 || /<<|@['"]\n/.test(cmd) ? cmd : null)) continue;
    if (!best || ORDER.indexOf(hit.tier) < ORDER.indexOf(best.tier)) best = hit;
  }
  if (seen.size > 5000) seen.clear();
  seen.set(k, best); return best;
}

// What a call names: files, or the command it ran. A search's pattern is text to look for, so only where it looked counts.
export function named(tool: string, target: string | null, detail: string | null): [Action, string][] {
  const t = canon(tool), last = tool.split('__').pop()!;
  if (SKIP.test(t)) return [];
  if (t === 'Grep' || /grep|search|^find/i.test(last)) { const d = parse(detail), a = d?.arguments ?? d, p = a?.path ?? a?.SearchPath ?? a?.SearchDirectory; return typeof p === 'string' ? [['read', p]] : []; }
  const act = actionOf(tool);
  if (target != null) return [[act, linked(target)]];
  const out: [Action, string][] = [];
  const look = (v: any, key = '') => {
    if (typeof v === 'string') {
      if (COMMANDS.test(key)) out.push(['run', v]);
      else if (PATHS.test(key)) out.push([act === 'run' ? 'read' : act, v]);
      for (const m of v.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) out.push(['write', m[1].trim()]); // a patch names its files inside it
    } else if (Array.isArray(v)) v.forEach(x => look(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) look(x, k);
  };
  look(parse(detail));
  return out;
}

// One call: which session it was in and your answer to it
export type Call = { id: string; sid: string; ts: number; state: State };
export type Item = {
  key: string; ids: string[]; calls: Call[]; sessions: { id: string; title: string; last: number; count: number }[]; fresh: number; tier: Tier; action: Action; agent: string; via?: string | null; tool: string; session: string; title: string; project: string | null; projectName: string | null;
  target: string; matched: string; first: number; last: number; count: number; declined: number; blocked: number; diff: string | null; state: State; reviewedAt: number | null };

// Which calls could match, by row. Each is looked at once, so asking again only looks at calls recorded since; the ones
// kept are read again every time, so a changed or deleted row is never shown from memory.
const RECENT = 5000; // the newest are looked at again: a call still being written can change
const MAYBE = new WeakMap<Db, { upto: number; id: string; rows: Set<number> }>();
function maybe(db: Db): Set<number> {
  let m = MAYBE.get(db); if (!m) MAYBE.set(db, m = { upto: 0, id: '', rows: new Set() });
  const newest = db.prepare('SELECT rowid n, uuid FROM events ORDER BY rowid DESC LIMIT 1').get() as any, last = newest?.n ?? 0;
  if (m.upto && (db.prepare('SELECT uuid FROM events WHERE rowid=?').get(m.upto) as any)?.uuid !== m.id) { m.upto = 0; m.rows = new Set(); } // rows were removed, and their numbers can be used again
  for (const r of db.prepare("SELECT rowid n, coalesce(target, '') || CASE WHEN target IS NULL OR tool LIKE '%grep%' OR tool LIKE '%search%' OR tool LIKE '%find%' THEN coalesce(detail, '') ELSE '' END t FROM events WHERE rowid>? AND rowid<=? AND kind='tool'").iterate(m.upto - RECENT, last) as any)
    if (HINT.test(r.t)) m.rows.add(r.n);
  m.upto = last; m.id = newest?.uuid ?? '';
  return m.rows;
}

const RANK: Record<State, number> = { pending: 0, guard: 1, ok: 2 };
// One item per project, agent, kind, action and file, with the sessions it was in (session: the latest). fresh: calls made since you answered.
// In order: not reviewed first, then secrets first, then newest.
export function accessItems(db: Db, { project }: { project?: string } = {}): Item[] {
  const p = project ?? null, only = '(?1 IS NULL OR s.project_path=?1)', groups = new Map<string, Item>();
  // your refusals, and the ones a rule or check blocked
  const said = new Map((db.prepare(`SELECT uuid, tool, detail FROM events WHERE kind='decision' AND tool IN ('declined', 'stopped', 'feedback')`).all() as any[])
    .map(d => [d.uuid, d.tool === 'declined' && /^Blocked by /.test(d.detail ?? '') ? 'blocked' : 'declined'] as const));
  const add = (r: any, id: string, action: Action, target: string, diff: string | null = null) => {
    if (action !== 'run' && /\n|^https?:/i.test(target)) return; // not a path
    const hit = action === 'run' ? commandHit(target, r.project) : classify(target);
    if (action === 'write' && /package\.json$/i.test(target) && (diff ? !runsItself(diff) : /create|add/i.test(r.tool))) return; // a new one, or a change to nothing that runs by itself
    if (!hit || !toReview(hit.tier, action) || (r.tool === 'CommandRead' && hit.tier !== 'secret')) return; // CommandRead: Codex says the command only read
    const what = action === 'run' ? hit.matched.toLowerCase() : /^[a-z]:|^\\\\/i.test(target) ? slash(target).toLowerCase() : slash(target);
    const key = JSON.stringify([r.project ?? r.sid, r.agent, hit.tier, action, what]), ts = r.ts ?? 0;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { key, ids: [], calls: [], sessions: [], fresh: 0, tier: hit.tier, action, agent: r.agent, via: r.via, tool: r.tool, session: r.sid, title: '', project: r.project, projectName: null,
      target: target.slice(0, 2000), matched: hit.matched, first: ts, last: ts, count: 0, declined: 0, blocked: 0, diff: null, state: 'pending', reviewedAt: null });
    if (g.ids.includes(id)) return; // the same file named twice in one call
    const no = said.get(r.id + ':d');
    g.ids.push(id); g.calls.push({ id, sid: r.sid, ts, state: 'pending' }); g.count++; if (no) g[no]++;
    if (ts && (!g.first || ts < g.first)) g.first = ts;
    if (ts >= g.last) { g.last = ts; g.session = r.sid; g.via = r.via; g.tool = r.tool; g.target = target.slice(0, 2000); g.diff = diff ?? g.diff; } // the latest one is shown
  };
  for (const r of db.prepare(`SELECT x.uuid id, x.session_id sid, x.ts, x.path, x.diff, coalesce(e.tool, 'FileChange') tool, s.agent, s.via, s.project_path project FROM file_changes x
    JOIN sessions s ON s.id=x.session_id LEFT JOIN events e ON e.uuid=x.uuid WHERE x.path IS NOT NULL AND ${only}`).iterate(p) as any) add(r, r.id, 'write', r.path, r.diff);
  // what a call holds is only read when its target doesn't say it all
  const call = db.prepare(`SELECT x.uuid id, x.session_id sid, x.ts, x.tool, x.target, CASE WHEN x.target IS NULL OR x.tool LIKE '%grep%' OR x.tool LIKE '%search%' OR x.tool LIKE '%find%' THEN x.detail END detail,
      s.agent, s.via, s.project_path project FROM events x JOIN sessions s ON s.id=x.session_id
    WHERE x.rowid=?2 AND x.kind='tool' AND x.tool IS NOT NULL AND ${only} AND NOT EXISTS (SELECT 1 FROM file_changes f WHERE f.uuid=x.uuid)`);
  for (const n of maybe(db)) {
    const r = call.get(p, n) as any;
    if (r) named(r.tool, r.target, r.detail).forEach(([action, target], i) => add(r, i ? `${r.id}#${i}` : r.id, action, target));
  }

  const reviews = new Map((db.prepare('SELECT id, state, at FROM access_reviews').all() as any[]).map(a => [a.id, a]));
  const title = db.prepare(`SELECT coalesce(r.name, nullif(json_extract(t.json, '$.title'), ''), s.title, s.first_prompt, '') t FROM sessions s LEFT JOIN stories t ON t.session_id=s.id
    LEFT JOIN renames r ON r.kind='session' AND r.id=s.id WHERE s.id=?`), titles = new Map<string, string>(), names = new Map<string | null, string | null>();
  for (const g of groups.values()) {
    for (const c of g.calls) { const at = g.sessions.find(x => x.id === c.sid); if (at) { at.count++; at.last = Math.max(at.last, c.ts); } else g.sessions.push({ id: c.sid, title: '', last: c.ts, count: 1 }); }
    g.sessions.sort((a, b) => b.last - a.last);
    for (const x of g.sessions) { if (!titles.has(x.id)) titles.set(x.id, (title.get(x.id) as any)?.t ?? ''); x.title = titles.get(x.id)!; }
    if (!names.has(g.project)) names.set(g.project, projectName(db, g.project));
    g.title = titles.get(g.session)!; g.projectName = names.get(g.project)!;
    // your answer on every call in it; one made since then has none, so the item needs a look again
    for (const c of g.calls) c.state = reviews.get(c.id)?.state ?? 'pending';
    const rs = g.ids.map(id => reviews.get(id)); g.fresh = rs.some(Boolean) ? rs.filter(r => !r).length : 0;
    if (rs.every(Boolean)) { g.state = rs.some(r => r.state === 'guard') ? 'guard' : 'ok'; g.reviewedAt = Math.max(...rs.map(r => r.at)); }
  }
  return [...groups.values()].sort((a, b) => RANK[a.state] - RANK[b.state] || ORDER.indexOf(a.tier) - ORDER.indexOf(b.tier) || b.last - a.last);
}

// ---------- Your answers ----------
const save = (db: Db, ids: string[], state: string | null, now = Date.now()) => {
  const put = db.prepare('INSERT OR REPLACE INTO access_reviews VALUES (?, ?, ?)'), drop = db.prepare('DELETE FROM access_reviews WHERE id=?');
  for (const id of ids) state ? put.run(id, state, now) : drop.run(id);
};
const all = (db: Db, use: () => void) => { db.exec('BEGIN IMMEDIATE'); try { use(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };
const same = (a: string, b: string) => slash(a).toLowerCase() === slash(b).toLowerCase();

// Answer items by key; no state takes the answer back. seen: when each item's latest call was, as the page showed it, so a
// call made since then is not answered unseen. An "Instruction files changed" alert for the same file gets the same answer.
export function reviewAccess(db: Db, keys: unknown, state: unknown, seen: Record<string, number> = {}): Item[] {
  if (!Array.isArray(keys) || !keys.length || !keys.every(k => typeof k === 'string')) throw new Error('Nothing to review.');
  if (state !== null && state !== 'ok' && state !== 'guard') throw new Error('bad answer');
  const want = new Set(keys), items = accessItems(db).filter(i => want.has(i.key));
  if (!items.length) throw new Error('That access is no longer recorded.');
  const at = db.prepare('SELECT coalesce((SELECT ts FROM events WHERE uuid=?1), (SELECT ts FROM file_changes WHERE uuid=?1)) t');
  all(db, () => {
    for (const i of items) {
      const upto = seen?.[i.key];
      save(db, state && typeof upto === 'number' ? i.ids.filter(id => ((at.get(id.replace(/#\d+$/, '')) as any)?.t ?? 0) <= upto) : i.ids, state);
      if (i.tier === 'steer' && i.action === 'write')
        for (const a of db.prepare("SELECT id, detail FROM alerts WHERE rule='instructions' AND session_id IN (SELECT value FROM json_each(?))").all(JSON.stringify(i.sessions.map(x => x.id))) as any[])
          if (same(a.detail ?? '', i.target)) setReview(db, 'alert', a.id, state && (state === 'ok' ? 'ignored' : 'real'));
    }
  });
  return items;
}
// The other way round: an answer given on that alert. Fixed says nothing about the calls, so they keep theirs.
export function reviewFromAlert(db: Db, id: string, verdict: string | null): void {
  const a = db.prepare("SELECT session_id, detail FROM alerts WHERE id=? AND rule='instructions'").get(id) as any;
  if (!a || verdict === 'fixed') return;
  const items = accessItems(db).filter(i => i.sessions.some(x => x.id === a.session_id) && i.tier === 'steer' && i.action === 'write' && same(i.target, a.detail ?? ''));
  all(db, () => { for (const i of items) save(db, i.calls.filter(c => c.sid === a.session_id).map(c => c.id), verdict && (verdict === 'real' ? 'guard' : 'ok')); });
}
