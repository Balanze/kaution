// Tokens used: per day, agent, model and project, from the messages table.
import type { Db } from './db.ts';
import { type Range, where } from './filters.ts';
import { digests } from './digest.ts';

const dayOf = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
type Bucket = { tokens: number; input: number; output: number; cacheRead: number; cacheWrite: number; estimated: number; sessions: Set<string> };
const bucket = (): Bucket => ({ tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estimated: 0, sessions: new Set() });
const plain = (b: Bucket) => ({ ...b, sessions: b.sessions.size });

export function usage(db: Db, r: Range = {}, now = Date.now()) {
  const [w, a] = where(r, 'm.ts');
  const rows = db.prepare(`SELECT m.id, m.ts, coalesce(m.model, s.model) model, m.in_tok, m.out_tok, m.cache_read, m.cache_create, s.id sid, s.agent, s.project_path project,
      e.id IS NOT NULL estimated FROM messages m JOIN sessions s ON s.id=m.session_id LEFT JOIN estimated e ON e.id=m.id ${w ? w + ' AND' : 'WHERE'} m.ts IS NOT NULL`).all(...a) as any[];
  const total = bucket(), days = new Map<string, Bucket & { agents: Record<string, number>; models: Record<string, number> }>();
  const groups = { agent: new Map<string, Bucket>(), model: new Map<string, Bucket>(), project: new Map<string, Bucket>() };
  for (const m of rows) {
    const t = (m.in_tok ?? 0) + (m.out_tok ?? 0) + (m.cache_read ?? 0) + (m.cache_create ?? 0);
    const day = dayOf(m.ts), d = days.get(day) ?? days.set(day, { ...bucket(), agents: {}, models: {} }).get(day)!;
    d.agents[m.agent] = (d.agents[m.agent] ?? 0) + t; d.models[m.model ?? 'unknown'] = (d.models[m.model ?? 'unknown'] ?? 0) + t;
    for (const b of [total, d, ...(['agent', 'model', 'project'] as const).map(k => groups[k].get(m[k] ?? 'unknown') ?? groups[k].set(m[k] ?? 'unknown', bucket()).get(m[k] ?? 'unknown')!)]) {
      b.tokens += t; b.input += m.in_tok ?? 0; b.output += m.out_tok ?? 0; b.cacheRead += m.cache_read ?? 0; b.cacheWrite += m.cache_create ?? 0;
      if (m.estimated) b.estimated += t;
      b.sessions.add(m.sid);
    }
  }
  // tokens this month so far, and where it is heading at this pace
  const today = new Date(now), monthStart = +new Date(today.getFullYear(), today.getMonth(), 1), dim = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const mtd = rows.filter(m => m.ts >= monthStart).reduce((s, m) => s + (m.in_tok ?? 0) + (m.out_tok ?? 0) + (m.cache_read ?? 0) + (m.cache_create ?? 0), 0);
  const active = [...days.keys()].sort();
  let streak = 0, longest = 0, run = 0, prev: number | null = null;
  for (const k of active) { const t = +new Date(k + 'T00:00'); run = prev != null && t - prev <= 86_400_000 * 1.5 ? run + 1 : 1; longest = Math.max(longest, run); prev = t; }
  if (prev != null && +new Date(dayOf(now) + 'T00:00') - prev <= 86_400_000 * 1.5) streak = run;
  const list = (m: Map<string, Bucket>) => [...m].map(([key, b]) => ({ key, ...plain(b) })).sort((x, y) => y.tokens - x.tokens);
  return {
    total: { ...plain(total), cacheHit: total.input + total.cacheRead + total.cacheWrite ? total.cacheRead / (total.input + total.cacheRead + total.cacheWrite) : 0 },
    month: { soFar: mtd, projected: Math.round(mtd / today.getDate() * dim) },
    activeDays: active.length, streak, longest,
    days: active.map(k => ({ day: k, ...plain(days.get(k)!), agents: days.get(k)!.agents, models: days.get(k)!.models })),
    byAgent: list(groups.agent), byModel: list(groups.model), byProject: list(groups.project),
  };
}

// Time agents worked per day (each chapter counts on the day it began), and the same length of time just before the
// range, up to the same hour, to compare with. `previous` is null when the records do not reach back that far.
export function trend(db: Db, r: Range = {}, now = Date.now()) {
  const work = (x: Range) => {
    const [w, a] = where({ ...x, from: undefined, to: undefined }), days: Record<string, number> = {}, told = digests(db);
    for (const { id } of db.prepare(`SELECT s.id FROM sessions s ${w}`).all(...a) as any[]) for (const c of told.get(id)?.chapters ?? [])
      if (c.start != null && (x.from == null || c.start >= x.from) && (x.to == null || c.start < x.to)) days[dayOf(c.start)] = (days[dayOf(c.start)] ?? 0) + (c.working ?? 0);
    return { total: Object.values(days).reduce((n, v) => n + v, 0), days };
  };
  const mine = work(r), out = { working: mine.total, workDays: mine.days, compare: null as number | null, previous: null as null | { tokens: number; sessions: number; activeDays: number; working: number } };
  if (r.from == null) return out;
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const end = Math.min(r.to ?? now, now), n = Math.max(1, Math.round((midnight(end - 1) - midnight(r.from)) / 86_400_000) + 1); // whole days, the last one counted
  const back = (t: number) => { const d = new Date(t); d.setDate(d.getDate() - n); return +d; };
  const p = { ...r, from: back(r.from), to: back(end) }, first = (db.prepare('SELECT min(ts) t FROM messages').get() as any).t;
  out.compare = n;
  // a quiet day or so at its start is fine (a tenth of it); more than that and the comparison would flatter
  if (first == null || midnight(first) - midnight(p.from) > (n < 7 ? 0 : Math.ceil(n / 10)) * 86_400_000 + 7_200_000) return out;
  const u = usage(db, p, now);
  out.previous = { tokens: u.total.tokens, sessions: u.total.sessions, activeDays: u.activeDays, working: work(p).total };
  return out;
}
