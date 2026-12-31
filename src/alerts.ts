// Built-in rules, run after each scan. Each alert has a level and why it has it (levels.ts): act needs you now and turns the
// status light red, check can wait, and noted is only kept in a list. What repeats is one alert, not many: a value per project, not asking per agent and
// project, writing elsewhere per folder. The quiet rules start muted, as they are mostly notes; unmute one to see it.
// An alert keeps its state (new, muted) when it fires again. A muted
// rule's alerts go to muted instead of new, and back to new when it is unmuted. Your answer to one is kept in reviews.ts
// and comes before its state: a key's alerts share the answer given to that key, and a connector's the connector's. Only KAUTION's own database is written.
import type { Db } from './db.ts';
import { SECRET } from './detect.ts';
import { OPEN } from './story.ts';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { under, samePath, dirName, isTemp } from './paths.ts';
import type { Server } from './inventory.ts';
import { who } from '../web/ui.js';
import { slugOf } from './newcomers.ts';
import { sensitive } from './sensitive.ts';
import { reviewsOf, verdictOf, dataRef, mcpRef, type Kind, type Verdict } from './reviews.ts';
import { auto, asked, dangers, judgeServer, keyPlace, worst, RANK, SEVERITY, type Danger, type Judged, type Level } from './levels.ts';
import { named } from './access.ts';
import { cameFrom, injections, leaks } from './chains.ts';
import { DEEDS, sayFrom } from './after.ts';
import { namesIn, SIGNS } from './inject.ts';
import { isPart, keepMuted, mutedParts } from './muted.ts';
import { ownKey, ownRules } from './own-rules.ts';

export const RULES: Record<string, { title: string; why: string; quiet?: boolean }> = {
  secret: { title: 'A key or password was seen', why: 'It passed through an agent, so it may be in a log or sent to a model.' },
  sent_file: { title: 'A file of keys was sent out', why: 'A command sent a file that usually holds keys to another computer.' },
  pipe_shell: { title: 'A download was run unread', why: 'A command fetched a script and ran it as it arrived.' },
  wipe: { title: 'A whole folder was deleted', why: 'A command deleted your home folder, a drive or the whole project.' },
  persist: { title: 'Something was set to run by itself', why: 'A command added a sign-in key, a scheduled job or something that starts with your computer.' },
  injection: { title: 'Outside text gave the agent orders', why: 'Something the agent read tried to instruct it. It needs you when the agent then did something risky you had not asked for.' },
  open_mode: { title: 'Ran without asking first', why: 'The session ran under a setting where tools run without your approval. It needs you only when something risky happened in it.' },
  new_mcp: { title: 'MCP connector to check', why: 'An agent can call it, and how it is set up looks unusual.' },
  mcp_secret: { title: 'Secret written in an MCP config', why: 'The config holds the value itself, not a reference to it.' },
  outside: { title: 'Changed files outside its project', why: 'The agent wrote somewhere other than the folder it was working in.' },
  instructions: { title: 'Instruction files changed', why: 'An agent edited the notes or instructions agents read.', quiet: true },
  fail_streak: { title: 'Steps kept failing', why: 'Three or more steps in a row failed.', quiet: true },
};

// What the injection rule looks for, each to mute on its own. text: signs in what was read, next: what the agent did after it.
// asks: also checked before the step runs, while "Ask me first" is on
export const PARTS = [...Object.entries(SIGNS).map(([id, x]) => ({ id, group: 'text' as const, title: x.title, why: x.why, asks: true })), ...Object.entries(DEEDS).map(([id, x]) => ({ id, group: 'next' as const, title: x.title, why: x.why, asks: id !== 'c15' }))];
const mutedRules = (db: Db) => {
  const said = new Map((db.prepare('SELECT rule, muted FROM alert_rules').all() as any[]).map(r => [r.rule, !!r.muted]));
  return new Set(Object.entries(RULES).filter(([id, r]) => said.get(id) ?? !!r.quiet).map(([id]) => id));
};
export const openModeRef = (agent: string, project: string | null) => `open_mode:${agent}:${project ?? ''}`;
// the same for an agent with no entry: the folder named like it, ~/.nova-agent
const ownFolder = (agent: string, path: string) => path.split(/[\\/]/).some(x => x.startsWith('.') && slugOf(x) === agent);
const AGENT_DIR = /[\\/]\.(claude|codex|copilot|gemini|cursor|grok|qwen|kiro|factory|vibe|pi|agents|config[\\/]opencode)[\\/]/; // an agent's own notes and settings: Access review lists those
const repos = new Map<string, string | null>();
function repoOf(path: string): string | null { // the git folder a project sits in, so its other folders are not "outside"
  if (repos.has(path)) return repos.get(path)!;
  let at = path, root: string | null = null;
  for (let up = dirname(at); ; at = up, up = dirname(at)) { if (existsSync(join(at, '.git'))) { root = at; break; } if (up === at) break; }
  repos.set(path, root); return root;
}

// What each recorded command could do. Each is worked out once; the newest are looked at again, as a call being written can change.
type Found = Danger & { id: string; sid: string; ts: number | null; n: number };
const LOOKED = new WeakMap<Db, { upto: number; id: string; list: Found[] }>();
export function risky(db: Db): Found[] {
  let m = LOOKED.get(db); if (!m) LOOKED.set(db, m = { upto: 0, id: '', list: [] });
  const newest = db.prepare('SELECT rowid n, uuid FROM events ORDER BY rowid DESC LIMIT 1').get() as any, last = newest?.n ?? 0;
  if (m.upto && (db.prepare('SELECT uuid FROM events WHERE rowid=?').get(m.upto) as any)?.uuid !== m.id) { m.upto = 0; m.list = []; }
  const from = Math.max(0, m.upto - 2000); m.list = m.list.filter(f => f.n <= from);
  for (const e of db.prepare(`SELECT e.rowid n, e.uuid id, e.session_id sid, e.ts, e.tool, e.target, CASE WHEN e.target IS NULL THEN e.detail END detail, s.project_path project FROM events e JOIN sessions s ON s.id=e.session_id
    WHERE e.rowid>? AND e.rowid<=? AND e.kind='tool' AND e.tool IS NOT NULL`).iterate(from, last) as any)
    for (const [act, cmd] of named(e.tool, e.target, e.detail)) if (act === 'run') for (const d of dangers(cmd, e.project)) m.list.push({ ...d, id: e.id, sid: e.sid, ts: e.ts, n: e.n });
  m.upto = last; m.id = newest?.uuid ?? '';
  return m.list;
}

export function runAlerts(db: Db, servers: Server[] = [], now = Date.now()): number {
  const muted = mutedRules(db);
  const put = db.prepare(`INSERT INTO alerts(id, rule, severity, title, detail, session_id, project, first_at, last_at, state, ref, level, because, event) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?11, ?9, ?10, ?12, ?13, ?14)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, detail=excluded.detail, ref=excluded.ref, session_id=excluded.session_id, first_at=min(first_at, excluded.first_at), last_at=max(last_at, excluded.last_at), severity=excluded.severity, level=excluded.level, because=excluded.because, event=excluded.event`);
  let n = 0;
  const held = new Set<string>(); // every alert that holds as of this check
  const fire = (rule: string, ref: string, detail: string, at: number | null, sid: string | null = null, project: string | null = null, as: string | null = null, first = at, { level, why, event = null, title }: Judged & { event?: string | null; title?: string } = { level: 'check', why: RULES[rule].why }) => {
    const r = RULES[rule], id = `${rule}:${ref}`; held.add(id); put.run(id, rule, SEVERITY[level], title ?? r.title, detail, sid, project, first ?? now, muted.has(rule) ? 'muted' : 'new', as, at ?? now, level, why, event); if (!muted.has(rule) && level !== 'noted') n++;
  };
  // several of the same become one, dated by its latest; old: what each was before, whose answer carries over when they agree
  type Group = { rows: any[]; old: string[] };
  const group = (all: Map<string, Group>, key: string, row: any, old: string) => { const g = all.get(key) ?? all.set(key, { rows: [], old: [] }).get(key)!; g.rows.push(row); g.old.push(old); };
  const said = db.prepare("SELECT verdict, at FROM reviews WHERE kind='alert' AND ref=?"), forget = db.prepare("DELETE FROM reviews WHERE kind='alert' AND ref=?");
  const carry = (id: string, old: string[]) => {
    const was = old.map(o => said.get(o) as any), mine = was.filter(Boolean); if (!mine.length) return;
    if (!said.get(id) && mine.length === was.length && mine.every(w => w.verdict === mine[0].verdict)) db.prepare("INSERT INTO reviews VALUES ('alert', ?, ?, ?)").run(id, mine[0].verdict, Math.max(...mine.map(w => w.at)));
    for (const o of old) if (o !== id) forget.run(o);
  };
  const s = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
  // what you had asked for by then, and whether a call was refused
  const asks = db.prepare("SELECT group_concat(detail, ' ') t FROM events WHERE session_id=? AND kind='prompt' AND (ts IS NULL OR ts<=?)"), before = (sid: string, ts: number | null) => (asks.get(sid, ts ?? now) as any)?.t ?? '';
  const refused = db.prepare("SELECT 1 FROM events WHERE uuid=? AND kind='decision' AND tool IN ('declined', 'stopped')");
  const others = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(p => p.path as string);
  const bad = new Map<string, string>(); // sessions where something risky happened, and what
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec("DELETE FROM alerts WHERE rule='token_spike'"); // shown on Token usage instead
    for (const r of muted) moveAlerts(db, r, true); // raised before the rule was muted, or reopened since
    // alerts acknowledged before there were reviews: seen and accepted, so ignored
    for (const a of db.prepare("SELECT * FROM alerts WHERE state='acknowledged'").all() as any[]) {
      const [kind, ref] = refOf(a);
      db.prepare("INSERT OR IGNORE INTO reviews VALUES (?, ?, 'ignored', ?)").run(kind, ref, Math.max(now, a.last_at ?? 0));
      db.prepare('UPDATE alerts SET state=? WHERE id=?').run(muted.has(a.rule) ? 'muted' : 'new', a.id);
    }
    for (const i of sensitive(db)) if (i.rank === 3) { // a key or password; test data is left out
      const u = i.uses.reduce((a: any, b: any) => (b.ts ?? 0) > (a.ts ?? 0) ? b : a);
      fire('secret', i.ref, `${i.type.replace(/_/g, ' ')} ${i.masked}`, i.last || null, u.session, i.project, i.ref, undefined,
        { level: i.level, why: i.why, event: i.event, title: i.level !== 'act' ? undefined : /^It was sent/.test(i.why) ? 'A key or password was sent out' : 'A key or password is in a shared file' });
      if (i.level === 'act' && i.sends.length) for (const s of i.sends) { const sid = (db.prepare('SELECT session_id s FROM events WHERE uuid=?').get(s.event) as any)?.s; if (sid) bad.set(sid, 'a key was sent out'); }
    }
    const ran = db.prepare('SELECT target FROM events WHERE uuid=?'), did = new Map<string, Found[]>(), at = db.prepare('SELECT project_path p FROM sessions WHERE id=?');
    for (const d of risky(db)) {
      const no = refused.get(d.id + ':d'), told = d.level === 'act' && d.rule !== 'wipe' && asked(before(d.sid, d.ts), ...d.names);
      const j: Found = no ? { ...d, level: 'noted', why: 'You refused it, or a rule blocked it.' } : told ? { ...d, level: 'noted', why: `You named it in your request. ${d.why}` } : d;
      if (j.level === 'act') bad.set(d.sid, RULES[d.rule].title.toLowerCase());
      const key = JSON.stringify([d.rule, (at.get(d.sid) as any)?.p ?? '', d.what]); (did.get(key) ?? did.set(key, []).get(key)!).push(j);
    }
    for (const [key, l] of did) {
      const [rule, project, what] = JSON.parse(key), w = worst([...l].reverse()), times = l.map(d => d.ts ?? 0), from = w.level === 'noted' ? '' : cameFrom(db, w.sid, w.id, namesIn((ran.get(w.id) as any)?.target ?? ''));
      fire(rule, JSON.stringify([project, what]), what, Math.max(...times) || null, w.sid, project || null, null, Math.min(...times) || null, { level: w.level, why: w.why + from, event: w.id });
    }
    // text that gave orders, and what came after it: one per project and place it came from
    const told = new Map<string, ReturnType<typeof injections>>();
    const off = mutedParts(db); for (const i of [...injections(db, off), ...(off.has('c2') ? [] : leaks(db))]) { const key = JSON.stringify([i.project ?? '', i.kind, i.name]); (told.get(key) ?? told.set(key, []).get(key)!).push(i); }
    for (const [key, l] of told) {
      const w = worst([...l].sort((a, b) => (b.last ?? 0) - (a.last ?? 0))), from = sayFrom(w), at = l.map(i => i.at ?? 0).filter(Boolean);
      fire('injection', key, from[0].toUpperCase() + from.slice(1), Math.max(0, ...l.map(i => i.last ?? 0)) || null, w.sid, w.project, null, at.length ? Math.min(...at) : null, { level: w.level, why: w.why, event: w.event, title: w.level === 'act' ? 'The agent may have followed outside orders' : undefined });
    }
    for (const o of ownRules(db, off)) fire('injection', ownKey(o), o.path, null, null, o.project, o.path, null, { level: o.level, why: o.why, title: 'Instructions agents follow look planted' });
    const open = new Map<string, Group>();
    for (const e of db.prepare(`SELECT e.uuid, e.session_id, e.tool, e.target, e.ts, s.project_path, s.agent FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='mode' ORDER BY e.ts`).all() as any[])
      if (OPEN.test(e.tool ?? '')) group(open, openModeRef(e.agent, e.project_path), e, `open_mode:${e.session_id}`);
    for (const [id, { rows, old }] of open) {
      const hit = rows.findLast(r => bad.has(r.session_id)), e = hit ?? rows.at(-1), k = new Set(rows.map(r => r.session_id)).size;
      carry(id, old); fire('open_mode', id.slice(10), `${who(e.agent)}: ${e.target ?? e.tool}, in ${s(k, 'session')}`, rows.at(-1).ts, e.session_id, e.project_path, null, rows[0].ts,
        { event: e.uuid, ...(hit ? { level: 'act', why: `Nothing asked you first, and in one session ${bad.get(hit.session_id)}.` } : { level: 'noted', why: 'It is a setting you chose, and nothing risky happened under it.' }) });
    }
    for (const s of servers) {
      if (s.configured === false) continue; // built into an app, or added in your account: not set up on this computer
      const odd = s.risk.filter(r => r !== 'secret written in the config'); // that one has its own alert
      if (odd.length) fire('new_mcp', `${s.agent}:${s.scope}:${s.name}`, `${s.name} for ${who(s.agent)}${s.scope === 'global' ? '' : ` in ${s.scope}`}: ${odd.join(', ')}`, null, null, s.scope === 'global' ? null : s.scope, null, null, worst(odd.map(r => judgeServer(s, r))));
      if (s.inlineSecrets || s.placeholders) fire('mcp_secret', `${s.agent}:${s.scope}:${s.name}`, `${s.name}: ${s.inlineSecrets ? `${s.inlineSecrets} value${s.inlineSecrets > 1 ? 's' : ''}` : `${s.placeholders} placeholder${s.placeholders! > 1 ? 's' : ''}`} in ${s.file}`, null, null, null, mcpRef(s, 'secret'), null, { ...judgeServer(s, 'secret written in the config'), title: s.inlineSecrets ? undefined : 'Placeholder in an MCP config' });
    }
    const away = new Map<string, Group>();
    for (const c of db.prepare(`SELECT c.uuid, c.session_id, c.path, c.ts, s.project_path, s.agent FROM file_changes c JOIN sessions s ON s.id=c.session_id WHERE s.project_path NOT LIKE '(%' ORDER BY c.ts`).all() as any[]) {
      if (!c.project_path || under(c.path, c.project_path) || samePath(c.path, c.project_path) || AGENT_DIR.test(c.path) || ownFolder(c.agent, c.path) || isTemp(c.path)) continue;
      const repo = repoOf(c.project_path); if (repo && under(c.path, repo)) continue;
      group(away, `outside:${JSON.stringify([c.project_path, dirName(c.path)])}`, c, `outside:${c.session_id}:${c.path}`);
    }
    for (const [id, { rows, old }] of away) {
      const c = rows.at(-1), files = new Set(rows.map(r => r.path)), dir = dirName(c.path), base = dir.split(/[\\/]/).pop() ?? '';
      const w = worst(rows.toReversed().map((r): Judged & { event: string } => { const key = keyPlace(r.path), told = asked(before(r.session_id, r.ts), r.path.split(/[\\/]/).pop()!, dir, base);
        return { event: r.uuid, ...(told ? { level: 'noted', why: 'You named it in your request.' } : key ? { level: 'act', why: key } : others.some(p => p !== r.project_path && under(r.path, p) && !under(r.project_path, p)) ? { level: 'check', why: 'It belongs to another of your projects.' } : { level: 'noted', why: 'It is an ordinary folder.' }) }; }));
      carry(id, old); fire('outside', id.slice(8), files.size === 1 ? c.path : `${s(files.size, 'file')} in ${dir}`, c.ts, c.session_id, c.project_path, files.size === 1 ? c.path : dir, rows[0].ts, w);
    }
    for (const e of db.prepare(`SELECT e.uuid, e.session_id, e.target, e.ts, s.project_path FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='memory_update'`).all() as any[])
      fire('instructions', `${e.session_id}:${e.target}`, e.target, e.ts, e.session_id, e.project_path, null, e.ts, { level: 'check', why: RULES.instructions.why, event: e.uuid });
    let run = 0, last = '';
    for (const e of db.prepare(`SELECT e.uuid, e.session_id, e.failed, e.ts, s.project_path FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' ORDER BY e.session_id, e.ts`).all() as any[]) {
      run = e.session_id === last && e.failed ? run + 1 : e.failed ? 1 : 0; last = e.session_id;
      if (run === 3) fire('fail_streak', e.session_id, 'three failed steps in a row', e.ts, e.session_id, e.project_path, null, e.ts, { level: 'check', why: RULES.fail_streak.why, event: e.uuid });
    }
    // no longer so: a value no longer found, a connector fixed or removed. servers is empty when nobody looked for them
    for (const a of db.prepare(`SELECT id FROM alerts WHERE rule IN ('secret', 'open_mode', 'outside', 'sent_file', 'pipe_shell', 'wipe', 'persist', 'injection'${servers.length ? ", 'new_mcp', 'mcp_secret'" : ''})`).all() as any[]) if (!held.has(a.id)) db.prepare('DELETE FROM alerts WHERE id=?').run(a.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}

// What an alert is reviewed as
function refOf(a: any): [Kind, string] {
  if (a.rule === 'secret' && a.ref) return ['data', a.ref];
  if (a.rule === 'secret') { const [, type, masked] = /^([^:]*):([\s\S]*)$/.exec(a.id.slice(`secret:${a.session_id}:`.length)) ?? []; if (type) return ['data', dataRef(a.project, type, masked)]; }
  return a.rule === 'mcp_secret' && a.ref ? ['mcp', a.ref] : ['alert', a.id];
}
export type Status = Verdict | 'muted' | 'noted';
// state: one status only ("new" is what still needs a review and is neither muted nor only noted). counts: how many have each,
// with the new ones also counted by level. open: the ones that need you now, and red: those or one you know of and have not fixed.
export function alerts(db: Db, { state, project }: { state?: string; project?: string } = {}) {
  const rows = db.prepare(`SELECT * FROM alerts WHERE ?1 IS NULL OR project=?1 ORDER BY CASE coalesce(level, 'check') WHEN 'act' THEN 0 WHEN 'check' THEN 1 ELSE 2 END, last_at DESC`).all(project ?? null) as any[];
  const said = { data: reviewsOf(db, 'data'), mcp: reviewsOf(db, 'mcp'), alert: reviewsOf(db, 'alert') } as Record<string, ReturnType<typeof reviewsOf>>;
  const data = said.data.size ? new Map(sensitive(db, { project }).map(i => [i.ref, i.verdict as Verdict])) : null; // the same answer the item shows
  const list = rows.map(({ ref: _, ...a }) => {
    const level: Level = a.level ?? 'check';
    const [kind, ref] = refOf({ ...a, ref: _ }), told: Verdict = kind === 'data' ? data?.get(ref) ?? 'new' : verdictOf(said[kind].get(ref), { last: a.last_at, level }), self = told === 'new' && auto(a.because), verdict: Verdict = self ? 'false' : told;
    return { ...a, level, auto: self, path: a.rule === 'outside' || a.rule === 'injection' ? _ : a.rule === 'instructions' ? a.detail : a.rule === 'mcp_secret' ? /: \d+ (?:value|placeholder)s? in ([^]+)$/.exec(a.detail ?? '')?.[1] ?? null : null, why: RULES[a.rule]?.why, kind, ref, verdict, status: (verdict !== 'new' ? verdict : a.state === 'muted' ? 'muted' : level === 'noted' ? 'noted' : 'new') as Status, back: verdict === 'new' && !!said[kind].get(ref) };
  });
  const counts: Record<string, number> = { new: 0, real: 0, false: 0, ignored: 0, fixed: 0, muted: 0, noted: 0, act: 0, check: 0 };
  for (const a of list) { counts[a.status]++; if (a.status === 'new') counts[a.level]++; }
  const quiet = mutedRules(db);
  const rules = Object.entries(RULES).map(([id, r]) => ({ id, ...r, muted: quiet.has(id), open: list.filter(a => a.rule === id && a.status === 'new').length }));
  const off = mutedParts(db), parts = PARTS.map(p => ({ ...p, muted: off.has(p.id) }));
  return { parts, alerts: state ? list.filter(a => a.status === state) : list, rules, open: counts.act, red: counts.act + list.filter(a => a.status === 'real' && a.level === 'act').length, counts };
}
const moveAlerts = (db: Db, rule: string, muted: boolean) => db.prepare('UPDATE alerts SET state=? WHERE rule=? AND state=?').run(muted ? 'muted' : 'new', rule, muted ? 'new' : 'muted');
export function muteRule(db: Db, rule: string, muted: boolean) { db.prepare('INSERT OR REPLACE INTO alert_rules VALUES (?, ?)').run(rule, muted ? 1 : 0); if (!isPart(rule)) moveAlerts(db, rule, muted); keepMuted(db); }
