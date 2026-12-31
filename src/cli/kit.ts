// What every command shares: its options, dates, finding a project, agent or session by what was typed, and who is asking.
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Db } from '../db.ts';
import type { Progress } from '../rounds.ts';
import type { api } from '../server.ts';
import { agentOf } from '../connector.ts';
import { rangeOf, type Range } from '../filters.ts';
import { projectOf, isShared } from '../memory.ts';
import { projectName } from '../names.ts';
import { baseName, tilde } from '../paths.ts';
import { distance } from '../search.ts';
import { paint, table, wrap, name, type Cell, type Col, type Term, type Tint } from '../term.ts';
import { who } from '../../web/ui.js';

// about: what it does, in the option list of its own help. value: what to type after it; none is a switch
export type Opt = { about: string; value?: string; short?: string; of?: string[] };
export type Command = {
  name: string; group: 'START' | 'OBSERVE' | 'AUDIT' | 'GOVERN' | 'MEASURE' | 'SHARE' | null; // no group: works, but the main help leaves it out
  lines: [string, string][]; // what the main help says: how to type it, what it does
  more?: string; opts?: Record<string, Opt>; examples: string[]; exit?: string;
  run: (c: Ctx) => unknown;
};
export type Ctx = { t: Term; args: string[]; flags: Record<string, any>; db: Db; api: ReturnType<typeof api>; person: boolean; asks: boolean; port: number; // person: a terminal is there. asks: a question can be answered in it
  version: string; part?: Progress | null; // the first reading stopped after its first round, so the answer is from a part of the logs
  ask: (question: string) => Promise<string>; scan: () => void; browse: (url: string) => void };

// A message for the person, not a fault in the program: no stack, exit code 2
export class Stop extends Error {}

export const JSON_OPT = { json: { about: 'Give the answer as JSON, for scripts' } } satisfies Record<string, Opt>;
export const PROJECT = { project: { value: 'name', about: 'Only this project, by name or folder ("." is this folder)' } } satisfies Record<string, Opt>;
export const AGENT = { agent: { value: 'name', about: 'Only this agent' } } satisfies Record<string, Opt>;
export const DATES = { since: { value: 'when', about: 'From a date or a time back: 2026-12-01, today, yesterday, 12h, 7d, 4w, 6m, month, all' }, until: { value: 'date', about: 'Up to and including a date: 2026-12-31' } } satisfies Record<string, Opt>;
export const LIMIT = { limit: { value: 'n', about: 'How many to show' } } satisfies Record<string, Opt>;
export const COMMON: Record<string, Opt> = { 'no-color': { about: 'No colour' }, 'no-scan': { about: 'Answer from what is already recorded, without reading new activity first' }, help: { about: 'Show this help', short: 'h' } };

export function closest(said: string, of: string[]): string | null {
  const near = of.map(o => [o, o.startsWith(said) && said.length > 1 ? 0 : distance(said, o, 3)] as const).filter(([o, d]) => d <= (o.length > 5 ? 2 : 1)).sort((a, b) => a[1] - b[1]);
  return near[0]?.[0] ?? null;
}
export function parse(cmd: string, argv: string[], opts: Record<string, Opt>): { args: string[]; flags: Record<string, any> } {
  const all = { ...opts, ...COMMON };
  let got; try {
    got = parseArgs({ args: argv, allowPositionals: true, strict: true, options: Object.fromEntries(Object.entries(all).map(([k, o]) => [k, { type: o.value ? 'string' : 'boolean', ...(o.short ? { short: o.short } : {}) }])) as any });
  } catch (e: any) {
    const bad = /'(--?[^' ]+)/.exec(e.message)?.[1] ?? '', key = bad.replace(/^-+/, '').split('=')[0];
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') { const near = closest(key, Object.keys(all)); throw new Stop(`"${bad}" is not an option of "kaution ${cmd}".${near ? ` Did you mean --${near}?` : ''} See: kaution help ${cmd}`); }
    throw new Stop(all[key]?.value ? `--${key} needs a value: --${key} <${all[key].value}>` : `--${key || bad} takes no value.`);
  }
  for (const [k, v] of Object.entries(got.values)) if (all[k]?.of && !all[k].of!.includes(String(v))) throw new Stop(`--${k} is one of: ${all[k].of!.join(', ')}.`);
  return { args: got.positionals, flags: { ...got.values } };
}

// ---------- Dates and numbers ----------
const DAY = /^\d{4}-\d{2}-\d{2}$/, real = (v: string) => { const d = new Date(v + 'T00:00'); return !Number.isNaN(+d) && `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` === v; };
export function range(flags: Record<string, any>, usual: string, now = Date.now()): Range & { said: string } {
  const v = String(flags.since ?? usual).trim().toLowerCase(), until = flags.until === undefined ? undefined : String(flags.until).trim();
  const bad = (o: string, x: string) => new Stop(`"${x}" is not a date for --${o}. Use ${o === 'since' ? '2026-12-01, today, yesterday, 12h, 7d, 4w, 6m, month or all' : 'a date such as 2026-12-31'}.`);
  if (until !== undefined && (!DAY.test(until) || !real(until))) throw bad('until', until);
  let r: Range, said: string; const h = /^(\d{1,4})h$/.exec(v), w = /^(\d{1,3})w$/.exec(v);
  if (h) { r = { from: now - Number(h[1]) * 3_600_000 }; said = `last ${h[1]} hour${h[1] === '1' ? '' : 's'}`; }
  else if (v === 'yesterday') { const d = new Date(new Date(now).setHours(0, 0, 0, 0)); d.setDate(d.getDate() - 1); r = { from: +d }; said = 'since yesterday'; }
  else if (DAY.test(v)) { if (!real(v)) throw bad('since', v); r = { from: rangeOf(k => k === 'from' ? v : '').from }; said = `since ${v}`; }
  else if (w || /^(today|month|all|\d{1,4}d|\d{1,3}m)$/.test(v)) {
    const x = w ? `${Number(w[1]) * 7}d` : v; r = { from: rangeOf(k => k === 'range' ? x : '', now).from };
    said = v === 'all' ? 'all time' : v === 'today' ? 'today' : v === 'month' ? 'this month' : `last ${x.slice(0, -1)} ${x.endsWith('d') ? 'day' : 'month'}${x === '1d' || x === '1m' ? '' : 's'}`;
  } else throw bad('since', v);
  if (until) { r.to = rangeOf(k => k === 'to' ? until : '').to; said += `, to ${until}`; if (r.from && r.to! <= r.from) throw new Stop('--until is before --since.'); }
  return { ...r, said };
}
export function limit(flags: Record<string, any>, usual: number): number {
  if (flags.limit === undefined) return usual;
  if (!/^\d{1,6}$/.test(flags.limit) || !Number(flags.limit)) throw new Stop('--limit is a number from 1 up.');
  return Number(flags.limit);
}

// ---------- Finding things by what was typed ----------
// A file as you would say it: from its project's folder, else from your home folder
export const shortPath = (p: string, project?: string | null) => { const b = (x: string) => x.replace(/\\/g, '/').toLowerCase(); return project && b(p).startsWith(b(project).replace(/\/$/, '') + '/') ? p.slice(project.replace(/[\\/]$/, '').length + 1) : tilde(p); };
export const nameOf = (db: Db, path: string | null) => path ? projectName(db, path) ?? baseName(path) : null;
export function findProject(db: Db, said: string): string {
  const v = said.trim(), q = v.toLowerCase();
  if (v === '.' || /[\\/]/.test(v)) { const p = projectOf(db, resolve(v)); if (p) return p; throw new Stop(`No recorded sessions in ${resolve(v)}. See: kaution projects`); }
  const all = (db.prepare('SELECT path FROM projects').all() as any[]).map(r => ({ p: r.path as string, n: nameOf(db, r.path)!.toLowerCase(), f: baseName(r.path).toLowerCase() }));
  const exact = all.filter(x => x.n === q || x.f === q), hits = exact.length ? exact : all.filter(x => q && (x.n.includes(q) || x.f.includes(q)));
  if (hits.length === 1) return hits[0].p;
  if (hits.length) throw new Stop(`"${v}" fits ${hits.length} projects. Give the folder of one:\n${hits.slice(0, 10).map(x => `  ${x.p}`).join('\n')}`);
  const near = closest(q, all.map(x => x.n)); throw new Stop(`No project called "${v}".${near ? ` Did you mean "${near}"?` : ''} See: kaution projects`);
}
export function findAgent(c: Ctx, said: string): string {
  const known = new Map<string, string>([...c.api.found().map((a: any) => [a.id, a.name] as const), ...(c.db.prepare('SELECT DISTINCT agent FROM sessions').all() as any[]).map(r => [r.agent, who(r.agent)] as const)]);
  const id = known.has(said) ? said : agentOf(said, [...known].map(([id, name]) => ({ id, name })));
  if (!id) throw new Stop(`No agent called "${said}" was found. Agents here: ${[...known.values()].join(', ') || 'none'}.`);
  return id;
}
// A short code to type instead of a long id. Agents' ids often start alike, so it is made from the whole id.
export const code = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 7);
export function findSession(db: Db, said: string): string {
  const v = said.trim(); if (db.prepare('SELECT 1 FROM sessions WHERE id=?').get(v)) return v;
  const all = (db.prepare('SELECT id FROM sessions').all() as any[]).map(r => r.id as string), hits = /^[0-9a-f]{4,7}$/.test(v) ? all.filter(id => code(id).startsWith(v)) : [], more = hits.length ? hits : v.length > 3 ? all.filter(id => id.startsWith(v)) : [];
  if (more.length === 1) return more[0];
  throw new Stop(more.length ? `"${v}" fits ${more.length} sessions. Type more of it.` : `No session "${v}" is recorded. See: kaution sessions`);
}
// The filters most commands take, turned into what the queries need
export const filters = (c: Ctx, usual: string) => { const r = range(c.flags, usual); return { ...r, project: c.flags.project ? findProject(c.db, c.flags.project) : undefined, agent: c.flags.agent ? findAgent(c, c.flags.agent) : undefined }; };

// ---------- Who is asking ----------
// With no terminal at all, it is a script or an agent. What was said and done in a session is then given only for projects you
// share through Kaution MCP, and never for Restricted sessions: the same rule the connector has. It prevents accidents. It is no
// lock: a program running as you can read the database file itself.
export const HELD = '(withheld)';
export function gate(c: Ctx) {
  const shut = c.person ? null : new Set((c.db.prepare("SELECT id FROM sessions WHERE label_sens='Restricted'").all() as any[]).map(r => r.id as string)), may = new Map<string, boolean>(); let held = 0;
  return {
    ok(project: string | null | undefined, session?: string | null): boolean {
      if (!shut) return true;
      if (project && !may.has(project)) may.set(project, isShared(c.db, project));
      const yes = !!project && may.get(project)! && !(session && shut.has(session)); if (!yes) held++; return yes;
    },
    say() { if (held) c.t.note(`Details withheld for ${s(held, 'item')}: no person is at a terminal, and Kaution MCP does not share them. See: kaution mcp`); },
  };
}
export const needPerson = (c: Ctx) => { if (!c.asks) throw new Stop('This needs a person to agree. Run it yourself in a terminal, not from a script or an agent.'); };
export async function sure(c: Ctx, text: string, question: string): Promise<boolean> {
  needPerson(c); if (text) c.t.write(text + '\n\n');
  return /^y(es)?$/i.test((await c.ask(`${question} [y/N] `)).trim());
}
export const terminalAsk = async (q: string) => { const rl = createInterface({ input: process.stdin, output: process.stderr }); try { return await rl.question(q); } finally { rl.close(); } };

// ---------- Printing ----------
export const out = (c: Ctx, data: unknown, draw: () => void) => { if (c.flags.json) c.t.write(JSON.stringify(data, null, 2) + '\n'); else draw(); };
export const head = (c: Ctx, title: string, note = '') => { if (c.t.tty) c.t.write(`\n${name(c.t)} ${title}${note ? paint(c.t, `  ${note}`, 'dim') : ''}\n\n`); };
export const show = (c: Ctx, cols: Col[], rows: Cell[][], none: string, o = {}) => c.t.write(rows.length || !c.t.tty ? table(c.t, cols, rows, o) : `${none}\n`);
export const tip = (c: Ctx, text: string) => { if (c.t.tty) c.t.write('\n' + wrap(text, Math.min(c.t.width, 100)).map(l => paint(c.t, l, 'dim')).join('\n') + '\n'); };
export const SEVERITY: Record<string, Tint | undefined> = { high: 'red', medium: 'yellow', low: 'dim' };
export const s = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const agentName = who as (id: string) => string;
export const isOpen = (a: any) => a.status === 'new' || a.status === 'real';
