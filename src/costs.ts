// What the tokens would cost at each maker's published prices (src/prices.json), by day, project, model, agent and session.
// An estimate, never a bill: a subscription or a discount is not in any log. Your own prices go first when there is a
// prices.json in KAUTION's folder. A model with no published price is named and left out, never guessed.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Db } from './db.ts';
import { type Range, where } from './filters.ts';
import { usualFile } from './own.ts';

type Rate = { input: number; read: number; write: number; writeHour?: number; output: number };
export type Price = Rate & { id: string; maker: string; over?: Rate & { above: number }; until?: string; agent?: string };
type Call = { id: string; ts: number; model: string | null; agent: string; in_tok: number; out_tok: number; cache_read: number; cache_create: number; hour: number | null; rate: number | null };
type Parts = { input: number; read: number; write: number; output: number };

const load = (f: string | URL): any => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const LIST = load(new URL('./prices.json', import.meta.url));
// "anthropic/claude-opus-4.6-20260205[1m]" is claude-opus-4-6
const plain = (m: string) => m.toLowerCase().replace(/^.*\//, '').replace(/^(?:(?:us|eu|global|apac)\.)?anthropic\./, '').replace(/\[.*\]$|@.*$|:.*$/g, '').replace(/-v\d+$|-latest$/, '').replace(/-20\d{2}-?\d{2}-?\d{2}$/, '').replace(/-(?:none|minimal|low|medium|high|xhigh|max|thinking)$/, '').replace(/\./g, '-');
export function prices(home = dirname(usualFile())): Price[] {
  const own = load(join(home, 'prices.json'))?.models, ok = (p: any) => p && typeof p.id === 'string' && ['input', 'read', 'write', 'output'].every(k => Number.isFinite(p[k]) && p[k] >= 0);
  return [...(Array.isArray(own) ? own.filter(ok).map((p: any) => ({ maker: 'Your own price', ...p })) : []), ...LIST.models];
}
export const priceOf = (list: Price[], model: string | null, ts: number, agent = ''): Price | null => {
  if (!model) return null; const name = plain(model);
  return list.find(p => plain(p.id) === name && (!p.agent || p.agent === agent) && (!p.until || ts < +new Date(p.until + 'T00:00'))) ?? null;
};
// Some agents record one total for many calls: whether each was a long one can't be told, so those get the usual price
const summed = (c: Call) => c.id.endsWith(':total') || !!c.model && c.id.endsWith(`:${c.model}`);
export function costOf(c: Call, p: Price): Parts {
  const r: Rate = p.over && c.in_tok + c.cache_read + c.cache_create > p.over.above && !summed(c) ? p.over : p, hour = Math.min(c.hour ?? 0, c.cache_create), x = (c.rate ?? 1) / 1e6;
  return { input: c.in_tok * r.input * x, read: c.cache_read * r.read * x, write: ((c.cache_create - hour) * r.write + hour * (r.writeHour ?? r.write)) * x, output: c.out_tok * r.output * x };
}

const dayOf = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const TOP = 20;
// hosts: agents that run on another's engine ("scout" on Copilot) and so are charged as it is
export function costs(db: Db, r: Range = {}, now = Date.now(), hosts: Map<string, string> = new Map(), list = prices()) {
  const read = (x: Range) => { const [w, a] = where(x, 'm.ts'); return db.prepare(`SELECT m.id, m.ts, coalesce(m.model, s.model) model, coalesce(m.in_tok, 0) in_tok, coalesce(m.out_tok, 0) out_tok, coalesce(m.cache_read, 0) cache_read, coalesce(m.cache_create, 0) cache_create,
    b.hour, b.rate, s.id sid, coalesce(s.title, s.ai_title, s.first_prompt) title, s.agent, s.project_path project, e.id IS NOT NULL estimated
    FROM messages m JOIN sessions s ON s.id=m.session_id LEFT JOIN billing b ON b.id=m.id LEFT JOIN estimated e ON e.id=m.id ${w ? w + ' AND' : 'WHERE'} m.ts IS NOT NULL`).all(...a) as any[]; };
  const known = new Map<string, Price | null>(), find = (c: any) => { const agent = hosts.get(c.agent) ?? c.agent, k = `${agent}|${dayOf(c.ts)}|${c.model}`; if (!known.has(k)) known.set(k, priceOf(list, c.model, c.ts, agent)); return known.get(k)!; };
  const sum = (p: Parts) => p.input + p.read + p.write + p.output, fresh = () => ({ cost: 0, tokens: 0, unpriced: 0, sessions: new Set<string>() });
  type B = ReturnType<typeof fresh> & Record<string, any>;
  const parts: Parts = { input: 0, read: 0, write: 0, output: 0 }, total: B = fresh(), missing = new Map<string, { model: string; tokens: number; calls: number }>(), used = new Map<string, Price>();
  const days = new Map<string, { day: string; tokens: number; agents: Record<string, number>; models: Record<string, number> }>(), by = { project: new Map<string, B>(), model: new Map<string, B>(), agent: new Map<string, B>(), session: new Map<string, B>() };
  let estimated = 0;
  for (const c of read(r)) {
    const t = c.in_tok + c.out_tok + c.cache_read + c.cache_create; if (!t) continue;
    const p = find(c), cut = p && costOf(c, p), cost = cut ? sum(cut) : 0, model = c.model ?? 'unknown';
    if (cut) { for (const k of Object.keys(parts) as (keyof Parts)[]) parts[k] += cut[k]; used.set(`${model}|${p!.agent ?? ''}|${p!.until ?? ''}`, { ...p!, id: model }); if (c.estimated) estimated += cost; }
    else { const m = missing.get(model) ?? missing.set(model, { model, tokens: 0, calls: 0 }).get(model)!; m.tokens += t; m.calls++; }
    const d = days.get(dayOf(c.ts)) ?? days.set(dayOf(c.ts), { day: dayOf(c.ts), tokens: 0, agents: {}, models: {} }).get(dayOf(c.ts))!; // "tokens" is what the day's bar measures (viz.js): dollars here
    d.tokens += cost; if (cost) { d.agents[c.agent] = (d.agents[c.agent] ?? 0) + cost; d.models[model] = (d.models[model] ?? 0) + cost; }
    for (const [kind, key, more] of [['project', c.project ?? 'unknown', null], ['model', model, null], ['agent', c.agent, null], ['session', c.sid, { title: c.title, agent: c.agent, project: c.project }]] as [keyof typeof by, string, any][]) {
      const b = by[kind].get(key) ?? by[kind].set(key, { ...fresh(), ...more }).get(key)!; b.cost += cost; b.tokens += t; if (!cut) b.unpriced += t; b.sessions.add(c.sid);
    }
    total.cost += cost; total.tokens += t; if (!cut) total.unpriced += t; total.sessions.add(c.sid);
  }
  const today = new Date(now), first = +new Date(today.getFullYear(), today.getMonth(), 1), dim = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const soFar = read({ ...r, from: first, to: undefined }).reduce((s, c) => { const p = find(c); return s + (p ? sum(costOf(c, p)) : 0); }, 0);
  const rows = (m: Map<string, B>) => [...m].map(([key, b]) => ({ key, ...b, sessions: b.sessions.size })).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
  const sessions = rows(by.session);
  return { total: { ...total, sessions: total.sessions.size, priced: sessions.filter(s => s.unpriced < s.tokens).length }, parts, estimated, month: { soFar, projected: soFar / today.getDate() * dim }, days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byProject: rows(by.project), byModel: rows(by.model), byAgent: rows(by.agent), sessions: sessions.slice(0, TOP), more: Math.max(0, sessions.length - TOP),
    missing: [...missing.values()].sort((a, b) => b.tokens - a.tokens), prices: [...used.values()], ownFile: join(dirname(usualFile()), 'prices.json'), checked: LIST.checked as string, sources: LIST.sources as Record<string, string> };
}
