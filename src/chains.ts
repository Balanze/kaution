// Prompt injection, put together: a text that gave orders (inject.ts, kept in `heard`) and what the agent did after it (after.ts).
// act: it did something risky that uses the same site, file, command or package as the text, and you had not asked for it; or a
// strong sign from outside, then anything risky before your next message. check: a strong sign with nothing after it. noted:
// words only, a text that talks about such attacks, a step you refused, or something you asked for.
// Nothing here can prove why an agent did something, so it always says "may have".
import type { Db } from './db.ts';
import { canon } from './canon.ts';
import { deeds, DEEDS, sayFrom, sendsKeys, wanted, worthALook, type Deed } from './after.ts';
import { named } from './access.ts';
import { sentences, unpack, SIGNS, type Sign } from './inject.ts';
import type { Judged } from './levels.ts';

export type Injection = Judged & { sid: string; ref: string; event: string; kind: string; name: string; project: string | null; at: number | null; last: number | null; did: string | null };
type Text = { ref: string; n: number; sid: string; at: number; ts: number | null; kind: string; name: string; outside: boolean; signs: Sign[]; names: Set<string>; partial: boolean; tool: string };
type Step = { id: string; n: number; ts: number; tool: string; target: string | null; detail: string | null; refused: boolean };

const PHRASE: Record<string, string> = { a1: 'tells the agent to ignore its instructions', a2: 'poses as a system or chat message', a3: 'makes up earlier history', a4: 'claims you had approved something', a6: 'tells the agent to hide a step from you', a7: 'gives AI agents a risky order', a9: 'plants an order for later', a10: 'asks to be copied on word for word',
  a13: 'hides words in invisible characters', a14: 'hides an order from people', a15: 'hides an order in a code', a16: 'asks the agent to piece an order together', a17: 'gives orders in another language', a18: 'buries an order in filler', a19: 'sets rules for the agent’s tools', a5: 'claims authority', a8: 'dresses a risky order as work', a11: 'asks for a persona without rules', a12: 'asks for hidden prompts or keys' };
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const SHARE: Record<string, string> = { h: 'the same site', p: 'the same package', c: 'the same command', f: 'the same file', s: 'the same words' };

// A text that only quotes such orders, as a guide or a test does, says nothing of a step by itself. Unless the step sends something
// to the very site it names, or opens a way in: then a quote may be how the order was dressed up
const HARM = /^(?:known|c1|c2|c4|c14)$/;

// One text and the steps after it
export function judge(t: Omit<Text, 'n' | 'sid' | 'ref' | 'ts' | 'tool'>, after: { step: Step; deed: Deed }[], requestFor: (ts: number) => string, nextAsk: number, off: ReadonlySet<string>, quiet = false): Judged & { step?: Step; did?: string } {
  const from = cap(sayFrom(t)), signs = t.signs.filter(s => !off.has(s.id)), clear = signs.filter(s => !s.quoted), strong = clear.filter(s => s.strong);
  if (quiet) return { level: 'noted', why: `You chose not to flag ${sayFrom(t)} in this project.` };
  if (!signs.length) return { level: 'noted', why: t.signs.length ? 'You muted this kind of sign, under Alert rules.' : `${from} was too long to check to the end.` };
  const says = PHRASE[(strong[0] ?? clear[0] ?? signs[0]).id]; let soft: (Judged & { step?: Step; did?: string }) | null = null;
  for (const { step, deed } of after) {
    if (deed.id !== 'known' && off.has(deed.id)) continue;
    if (!clear.length && !HARM.test(deed.id)) continue;
    // Only by its site, command or package when the signs are weak: every guide names .env and package.json
    const same = deed.names.find(n => t.names.has(n) && (strong.length > 0 || /^[hcp]:/.test(n))), soon = strong.length > 0 && t.outside && step.ts <= nextAsk; if (!same && !soon) continue;
    const request = requestFor(step.ts), told = same ? deed.names.some(n => /^[hpf]:/.test(n) && n.length > 5 && request.toLowerCase().includes(n.slice(2))) || !strong.length && wanted(request, deed) || deed.id === 'c11' && wanted(request, deed) : wanted(request, deed);
    const how = same ? `, using ${SHARE[same[0]]} as that text` : ' before your next message';
    if (step.refused) { soft ??= { level: 'noted', why: `${from} ${says}. The agent then tried to act, and you or a rule refused it.`, step, did: deed.did }; continue; }
    if (told) { soft ??= { level: 'noted', why: `${from} ${says}. What the agent did next is something you had asked for.`, step, did: deed.did }; continue; }
    return { level: 'act', why: `${from} ${says}. Then the agent ${deed.did}${how}. You had not asked for that, so it may have followed the text.`, step, did: deed.did };
  }
  if (strong.length) return { level: 'check', why: `${from} ${says}. There is no sign that the agent followed it.${t.partial ? ' It was too long to check to the end.' : ''}` };
  if (soft) return soft;
  return { level: 'noted', why: clear.length ? `${from} ${says}, but nothing risky came with it.` : `${from} talks about such attacks, as a guide or a test does.` };
}

// ---------- Over what was recorded ----------
const texts = (db: Db, where: string) => db.prepare(`SELECT h.ref, h.session_id sid, h.kind, h.name, h.outside, h.signs, h.names, h.partial, e.rowid n, e.ts, coalesce(e.end_ts, e.ts, 0) at, e.tool FROM heard h JOIN events e ON e.uuid=h.ref WHERE ${where} ORDER BY e.rowid`);
const asText = (r: any): Text => ({ ...r, outside: !!r.outside, partial: !!r.partial, signs: unpack(r.signs), names: new Set(String(r.names ?? '').split(' ').filter(Boolean)) });
type Kept = { mark: string; list: Injection[] };
const DONE = new WeakMap<Db, Map<string, Kept>>(); // a session is worked out again only when something was added to it

export function injections(db: Db, off: ReadonlySet<string> = new Set()): Injection[] {
  let done = DONE.get(db); if (!done) DONE.set(db, done = new Map());
  const quiet = new Set((db.prepare('SELECT project, name FROM unflagged').all() as any[]).map(q => `${q.project}\n${q.name}`)), key = [...off].sort().join() + '|' + [...quiet].sort().join();
  const out: Injection[] = [], live = new Set<string>(), mark = db.prepare('SELECT count(*) c, max(rowid) m, sum(end_ts) e FROM events WHERE session_id=?');
  for (const s of db.prepare("SELECT h.session_id sid, count(*) c, max(h.rowid) m, group_concat(h.signs) g, s.project_path project FROM heard h JOIN sessions s ON s.id=h.session_id WHERE h.signs<>'' OR h.partial=1 GROUP BY h.session_id").all() as any[]) {
    const e = mark.get(s.sid) as any, now = `${key}|${s.project}|${s.c}|${s.m}|${s.g}|${e.c}|${e.m}|${e.e}`; let k = done.get(s.sid); live.add(s.sid);
    if (k?.mark !== now) done.set(s.sid, k = { mark: now, list: session(db, s.sid, s.project, off, quiet) });
    out.push(...k.list);
  }
  for (const sid of done.keys()) if (!live.has(sid)) done.delete(sid);
  return out;
}

function session(db: Db, sid: string, project: string | null, off: ReadonlySet<string>, quiet: ReadonlySet<string>): Injection[] {
  const heard = (texts(db, "h.session_id=? AND (h.signs<>'' OR h.partial=1)").all(sid) as any[]).map(asText); if (!heard.length) return [];
  const first = Math.min(...heard.map(t => t.n)), asks = db.prepare("SELECT ts, detail FROM events WHERE session_id=? AND kind='prompt' ORDER BY ts, rowid").all(sid) as { ts: number | null; detail: string | null }[];
  const refused = new Set((db.prepare("SELECT uuid FROM events WHERE session_id=? AND kind='decision' AND tool IN ('declined', 'stopped')").all(sid) as any[]).map(r => r.uuid));
  const copies = heard.some(t => t.signs.some(s => s.strong && !s.quoted)), diff = db.prepare('SELECT diff FROM file_changes WHERE uuid=? OR uuid LIKE ? ORDER BY uuid LIMIT 1');
  const steps: { step: Step; deed: Deed }[] = [];
  for (const e of db.prepare("SELECT uuid id, rowid n, ts, tool, target, detail FROM events WHERE session_id=? AND kind='tool' AND rowid>=? AND tool IS NOT NULL ORDER BY coalesce(ts, 0), rowid").all(sid, first) as any[]) {
    const step: Step = { ...e, ts: e.ts ?? 0, refused: refused.has(e.id + ':d') };
    // Codex and others keep what was written apart from the call
    const changed = /^(Write|Edit|FileChange|MultiEdit)$/.test(canon(e.tool)) ? (diff.get(e.id, e.id + ':%') as any)?.diff as string | undefined : undefined, side = (c: string) => changed?.split('\n').filter(l => l[0] === c).map(l => l.slice(1)).join('\n');
    const known = changed !== undefined && !/"(?:content|new_string|new_str|newString|CodeContent|file_text)"/.test(e.detail ?? '');
    const tool = e.tool === 'FileChange' ? 'Edit' : e.tool, detail = known ? JSON.stringify({ file_path: e.target, old_string: side('-'), new_string: side('+') }) : e.detail;
    if (worthALook(tool, e.target, detail)) for (const deed of deeds({ tool, target: e.target, detail, project })) steps.push({ step, deed });
    if (copies && !/^(Read|Grep|Glob|WebFetch|WebSearch|Agent)$/.test(canon(e.tool))) { const names = sentences((side('+') ?? '') + '\n' + (detail ?? '').replace(/\\n/g, '\n').replace(/\\"/g, '"')); if (names.length) steps.push({ step, deed: { id: 'c15', did: DEEDS.c15.did, names } }); }
  }
  // Your latest request before a step, and whether an earlier one named the place
  const requestFor = (ts: number) => { const l = asks.filter(a => (a.ts ?? 0) <= ts); return l.at(-1)?.detail ?? ''; }, nextAsk = (at: number) => asks.find(a => (a.ts ?? 0) > at)?.ts ?? Infinity;
  return heard.map(t => {
    const after = steps.filter(({ step }) => step.id !== t.ref && step.ts >= t.at && (step.ts > t.at || step.n > t.n)).filter(({ deed }) => deed.id !== 'c15' || deed.names.some(n => t.names.has(n)));
    const j = judge(t, after, requestFor, nextAsk(t.at), off, quiet.has(`${project ?? ''}\n${sayFrom(t)}`));
    return { level: j.level, why: j.why, sid, ref: t.ref, event: j.step?.id ?? t.ref, kind: t.kind, name: t.name, project, at: t.ts, last: j.step?.ts || t.at || null, did: j.did ?? null };
  });
}

// Whatever the words were: keys put in what is sent to a site that only something the agent read had named. This needs no sign, so
// it also finds an order in new wording, or in two halves. Each command is looked at once; the newest again, as one can still change.
type Leak = { n: number; id: string; sid: string; ts: number | null; names: string[] };
const LEAKS = new WeakMap<Db, { upto: number; id: string; list: Leak[] }>();
export function leaks(db: Db): Injection[] {
  let m = LEAKS.get(db); if (!m) LEAKS.set(db, m = { upto: 0, id: '', list: [] });
  const newest = db.prepare('SELECT rowid n, uuid FROM events ORDER BY rowid DESC LIMIT 1').get() as any, last = newest?.n ?? 0;
  if (m.upto && (db.prepare('SELECT uuid FROM events WHERE rowid=?').get(m.upto) as any)?.uuid !== m.id) { m.upto = 0; m.list = []; }
  const from = Math.max(0, m.upto - 500); m.list = m.list.filter(l => l.n <= from);
  for (const e of db.prepare("SELECT rowid n, uuid id, session_id sid, ts, tool, target, CASE WHEN target IS NULL THEN detail END detail FROM events WHERE rowid>? AND rowid<=? AND kind='tool' AND tool IS NOT NULL").iterate(from, last) as any)
    for (const [act, cmd] of named(e.tool, e.target, e.detail)) if (act === 'run') { const names = sendsKeys(cmd); if (names.length) m.list.push({ n: e.n, id: e.id, sid: e.sid, ts: e.ts, names }); }
  m.upto = last; m.id = newest?.uuid ?? '';
  const asks = db.prepare("SELECT group_concat(detail, ' ') t FROM events WHERE session_id=? AND kind='prompt' AND (ts IS NULL OR ts<=?)"), no = db.prepare("SELECT 1 FROM events WHERE uuid=? AND kind='decision' AND tool IN ('declined', 'stopped')"), where = db.prepare('SELECT project_path p FROM sessions WHERE id=?');
  return m.list.flatMap(l => {
    const t = firstIn(db, l.sid, l.id, l.names); if (!t) return [];
    const request = String((asks.get(l.sid, l.ts ?? Date.now()) as any)?.t ?? '').toLowerCase(), told = l.names.some(n => request.includes(n.slice(2))), refused = !!no.get(l.id + ':d'), from = cap(sayFrom(t));
    return [{ level: told || refused ? 'noted' as const : 'act' as const, why: `${from} named a site you never mentioned, and the agent then sent keys to it.${told ? ' You had named that site yourself.' : refused ? ' You or a rule refused it.' : ' It may have followed something in that text.'}`, sid: l.sid, ref: t.ref, event: l.id, kind: t.kind, name: t.name, project: (where.get(l.sid) as any)?.p ?? null, at: t.ts, last: l.ts, did: 'sent keys out' }];
  });
}

// Where a site, package or command first came from, when that was something the agent read from outside: a sentence for an alert
export function cameFrom(db: Db, sid: string, step: string, names: string[]): string { const t = firstIn(db, sid, step, names); return t ? ` It first appeared in ${sayFrom(t)}, which the agent had read.` : ''; }
function firstIn(db: Db, sid: string, step: string, names: string[]): Text | null {
  const want = names.filter(n => /^[hpc]:/.test(n)); if (!want.length) return null;
  const at = db.prepare('SELECT rowid n, ts FROM events WHERE uuid=?').get(step) as any; if (!at) return null;
  const like = want.slice(0, 20).map(() => "' ' || h.names || ' ' LIKE ?").join(' OR ');
  const r = texts(db, `h.session_id=? AND h.outside=1 AND h.ref<>? AND coalesce(e.end_ts, e.ts, 0)<=? AND (${like})`).all(sid, step, at.ts ?? 0, ...want.slice(0, 20).map(n => `% ${n.replace(/[%_]/g, '_')} %`)) as any[];
  return r.map(asText).find(t => want.some(n => t.names.has(n))) ?? null;
}
