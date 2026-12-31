// The opening screen, starting the dashboard, reading new activity, totals and the check-up.
import { statSync } from 'node:fs';
import { lastFound, startWatcher } from '../live.ts';
import { readState } from '../db.ts';
import { scan, readChecksAgain, DIRS } from '../scan.ts';
import type { Progress } from '../rounds.ts';
import { api, serve } from '../server.ts';
import { warm } from '../search.ts';
import { alerts } from '../alerts.ts';
import { accessItems } from '../access.ts';
import { usage, trend } from '../usage.ts';
import { rangeOf } from '../filters.ts';
import { allOn, readable } from '../memory.ts';
import { ago, logo, paint, type Cell } from '../term.ts';
import { blink, drawsBlink } from '../blink.ts';
import { DB } from './place.ts';
import { isDemo } from '../own.ts';
import { isOn, refresh, role, running } from '../background.ts';
import { drawFirst, firstStart } from './first.ts';
import { state as backgroundState } from './background.ts';
import { agentName, isOpen, JSON_OPT, out, s, SEVERITY, show, tip, type Command, type Ctx } from './kit.ts';
import { band, num, bytes } from '../../web/ui.js';

const worst = (l: any[]) => ['high', 'medium', 'low'].find(v => l.some(a => a.severity === v)) ?? null;

// Files written in a time, by edits and by commands: each path once
const filesIn = (c: Ctx, from: number, to: number) => { const by = new Map<string, Set<string>>();
  for (const f of c.db.prepare(`SELECT s.agent, x.path p FROM file_changes x JOIN sessions s ON s.id=x.session_id WHERE x.ts>=?1 AND x.ts<?2
    UNION SELECT s.agent, x.what FROM shell_facts x JOIN sessions s ON s.id=x.session_id WHERE x.op='write' AND x.ts>=?1 AND x.ts<?2`).all(from, to) as any[]) (by.get(f.agent) ?? by.set(f.agent, new Set()).get(f.agent)!).add(f.p);
  return { total: new Set([...by.values()].flatMap(v => [...v])).size, by }; };

// What needs you: the opening screen's first table, and the band inside agents
const waiting = (c: Ctx) => {
  const said = alerts(c.db), nav = c.api.posture(), look = nav.checks.filter(k => k.status === 'warn' || k.status === 'fail'), open = said.alerts.filter(isOpen), access = accessItems(c.db).filter(i => i.state === 'pending');
  return { said, nav, open, needs: { alerts: { open: open.length, worst: worst(open) }, access: { open: access.length, secrets: access.filter(i => i.tier === 'secret').length }, posture: { open: look.length, failed: look.some(k => k.status === 'fail'), score: nav.score as number, word: band(nav.score)[1] as string } } };
};
export const needs = (c: Ctx) => waiting(c).needs;
// The same from half a reading: no posture, which needs all of it
const early = (c: Ctx): Omit<ReturnType<typeof waiting>, 'nav'> & { nav: { score: null } } => {
  const said = alerts(c.db), open = said.alerts.filter(isOpen), access = accessItems(c.db).filter(i => i.state === 'pending');
  return { said, nav: { score: null }, open, needs: { alerts: { open: open.length, worst: worst(open) }, access: { open: access.length, secrets: access.filter(i => i.tier === 'secret').length }, posture: { open: 0, failed: false, score: null as any, word: '' } } };
};

// part: how far the first reading is, while it goes on. What is not known yet is null then, never 0 or good
export function overview(c: Ctx, now = Date.now(), part: Progress | null = null) {
  const { db, api } = c, { said, nav, open, needs } = part ? early(c) : waiting(c), home = part ? { agents: (db.prepare('SELECT agent id, agent name, count(*) sessions, max(ended) last FROM sessions GROUP BY agent').all() as any[]) } : api.home(), used = home.agents.filter((a: any) => a.sessions);
  const week = rangeOf(k => k === 'range' ? '7d' : '', now), u = usage(db, week, now), before = trend(db, week, now).previous, midnight = new Date(week.from!), back = +new Date(midnight.setDate(midnight.getDate() - 7));
  const files = filesIn(c, week.from!, now + 1), old = before ? filesIn(c, back, back + (now - week.from!)) : null;
  const mcp = part ? [] : api.mcp(), skills = part ? [] : api.skills(), packs = skills.filter((k: any) => k.pack).length, odd = new Set(open.filter(a => /^(new_mcp|mcp_secret)$/.test(a.rule)).map(a => a.kind + a.ref)).size;
  const agent = new Map(home.agents.map((a: any) => [a.id, a])), ran = new Map((db.prepare('SELECT id, agent FROM sessions').all() as any[]).map(r => [r.id, r.agent]));
  const by = new Map(u.byAgent.map(b => [b.key, b])), on = allOn(db), may = readable(db).size;
  return {
    needs, ...(part ? { part } : {}),
    computer: { agents: used.length, projects: db.prepare('SELECT count(DISTINCT s.project_path) n FROM sessions s JOIN stories t ON t.session_id=s.id WHERE json_array_length(t.json, \'$.chapters\')>0').get()!.n as number, connectors: part ? null : mcp.length, connectorsToCheck: odd, skills: part ? null : skills.length - packs, packs },
    week: { score: nav.score as number, sessions: u.total.sessions, tokens: u.total.tokens, files: files.total, before: before && { sessions: before.sessions, tokens: before.tokens, files: old!.total } },
    agents: used.map((a: any) => ({ id: a.id, name: a.name === a.id ? agentName(a.id) : a.name, sessions: by.get(a.id)?.sessions ?? 0, tokens: by.get(a.id)?.tokens ?? 0, files: files.by.get(a.id)?.size ?? 0, alerts: open.filter(x => ran.get(x.session_id) === a.id).length, last: (agent.get(a.id) as any).last ?? null }))
      .sort((x: any, y: any) => (y.last ?? 0) - (x.last ?? 0)),
    mcp: { state: on ? 'every project' : may ? s(may, 'project') : 'off' }, safe: !part && !said.red && band(nav.score!)[0] === 'good', version: c.version,
  };
}

const main: Command = { name: '', group: 'START', lines: [['', 'Overview: what needs you, totals, last 7 days, agents']], opts: { ...JSON_OPT }, examples: ['kaution', 'kaution --json'],
  async run(c) {
    const part = c.part ?? null, o = overview(c, Date.now(), part); out(c, o, () => { if (c.t.tty) c.t.write(`\n${logo(c.t)}\n`); draw(c, o); }); if (c.flags.json || !c.person) return;
    drawFirst(c.t, await firstStart(c)); await refresh(c.db, DB, c.port);
    if (part) tip(c, isOn(c.db) ? 'The rest is being read in the background now. Run kaution again for the totals, or kaution open to watch it.' : 'Run kaution open to read the rest, or kaution scan.');
    tip(c, 'All commands: kaution --help');
  } };

// The four tables, for the opening screen and for the dashboard's start
function draw(c: Ctx, o: ReturnType<typeof overview>) {
    const { t } = c, sum = o.needs.alerts.open + o.needs.access.open + o.needs.posture.open;
    const wait: Cell = { v: 'reading…', c: 'dim' };
    const say = o.part ? paint(t, `So far, from ${o.part.read} of ${s(o.part.total, 'log')}, newest first${sum ? `: ${sum} to look at` : ''}`, 'yellow') : sum ? paint(t, `${sum} thing${sum === 1 ? ' needs' : 's need'} you`, o.safe ? 'yellow' : 'red') : paint(t, 'Nothing needs you', 'green');
    if (t.tty) t.write(`${say}${paint(t, `  Kaution MCP ${o.mcp.state === 'off' ? 'off' : `shares ${o.mcp.state}`}, v${o.version}`, 'dim')}\n\n`);
    const next = (v: string): Cell => ({ v, c: 'cyan' }), n = (v: number, c: 'red' | 'yellow'): Cell => v ? { v, c } : 0, w = { full: true };
    const p = o.needs.posture, a = o.needs.alerts, x = o.needs.access;
    const needs: Cell[][] = [['Alerts', n(a.open, a.worst === 'high' ? 'red' : 'yellow'), a.worst && { v: a.worst, c: SEVERITY[a.worst] }, next('kaution alerts')],
      ['Access review', n(x.open, 'yellow'), x.open ? { v: x.secrets ? 'secret file' : 'config', c: 'yellow' as const } : null, next('kaution access')], ['Posture checks', o.part ? wait : n(p.open, p.failed ? 'red' : 'yellow'), p.open ? { v: p.failed ? 'failed' : 'to look at', c: p.failed ? 'red' as const : 'yellow' as const } : null, next('kaution posture')]];
    if (sum || !t.tty) show(c, [{ h: 'Needs you', grow: true }, { h: 'Open', right: true }, { h: 'Most serious' }, { h: 'Next', drop: 1 }], needs, '', w);
    show(c, [{ h: 'On this computer', grow: true }, { h: 'Total', right: true }, { h: 'To check', right: true }, { h: 'Next', drop: 1 }], [['Agents', o.computer.agents, null, next('kaution agents')], ['Projects', o.computer.projects, null, next('kaution projects')],
      ['MCP connectors', o.computer.connectors ?? wait, o.part ? null : n(o.computer.connectorsToCheck, 'yellow'), next('kaution inventory mcp')], ['Skills', o.part ? wait : o.computer.packs ? `${o.computer.skills} + ${s(o.computer.packs, 'pack')}` : o.computer.skills, null, next('kaution inventory skills')]], '', w);
    const b = o.part ? null : o.week.before; // older logs may not be read yet
    show(c, [{ h: 'Last 7 days', grow: true }, { h: 'Now', right: true }, { h: '7 days before', right: true }, { h: 'Next', drop: 1 }], [['Posture score', o.part ? wait : `${p.score} (${p.word})`, null, next('kaution posture')], ['Sessions', o.week.sessions, b?.sessions, next('kaution sessions')],
      ['Tokens', num(o.week.tokens), b && num(b.tokens), next('kaution usage')], ['Files changed', o.week.files, b?.files, next('kaution audit')]], '', w);
    show(c, [{ h: 'Agent, last 7 days', grow: true }, { h: 'Sessions', right: true }, { h: 'Tokens', right: true }, { h: 'Files', right: true, drop: 2 }, { h: 'Alerts', right: true, drop: 1 }, { h: 'Last used' }],
      o.agents.slice(0, 8).map((a: any) => [a.name, a.sessions, num(a.tokens), a.files, n(a.alerts, 'red'), ago(a.last)]), 'No agent activity recorded yet. Use a coding agent, then run kaution again.', w);
    if (o.agents.length > 8) tip(c, `and ${o.agents.length - 8} more: kaution agents`);
}

const totals = (c: Ctx) => {
  const r = c.db.prepare(`SELECT (SELECT count(*) FROM projects) projects, (SELECT count(*) FROM sessions) sessions, (SELECT count(*) FROM messages) calls, (SELECT coalesce(sum(in_tok+out_tok+cache_create+cache_read), 0) FROM messages) tokens,
    (SELECT count(*) FROM file_changes) changes, (SELECT count(*) FROM findings) findings, (SELECT count(*) FROM context_versions) contexts, (SELECT count(DISTINCT session_id) FROM resource_samples) sampled`).get() as any;
  return { ...r, labels: Object.fromEntries((c.db.prepare('SELECT coalesce(label_sens, \'unlabeled\') l, count(*) n FROM sessions GROUP BY 1 ORDER BY 2 DESC').all() as any[]).map(x => [x.l, x.n])) };
};
const NAMES: [string, string][] = [['projects', 'Projects'], ['sessions', 'Sessions'], ['calls', 'Calls to a model'], ['tokens', 'Tokens'], ['changes', 'File changes'], ['findings', 'Sensitive values found'], ['contexts', 'Versions of instruction files'], ['sampled', 'Sessions with CPU and memory measured']];
const drawTotals = (c: Ctx, r: any) => show(c, [{ h: 'Recorded', grow: true }, { h: 'Total', right: true }], [...NAMES.map(([k, n]) => [n, r[k].toLocaleString('en-US')]), ...Object.entries(r.labels).map(([l, n]) => [`Sessions labelled ${l}`, n as number])], '');

// The dashboard. It keeps running until it is stopped; one already running is only opened.
async function dashboard(c: Ctx, browse: boolean) {
  // Without the browser this one reads. The background one is turned on once it has, or both would read the same logs
  let said = browse ? await firstStart(c) : null; if (said && await inBackground(c, said)) return;
  const url = `http://localhost:${c.port}`, up = await fetch(`http://127.0.0.1:${c.port}/api/meta`, { signal: AbortSignal.timeout(3000) }).then(r => r.ok ? r.json() : null).catch(() => null) as any;
  if (up?.background) { c.t.write(`KAUTION is already running in the background: ${url}\nStop it: kaution background off\n`); return; }
  if (up?.device && browse) { c.t.write(`The dashboard is already running: ${url}\n`); return c.browse(url); }
  const t = c.t; readChecksAgain(c.db);
  if (t.tty) { // at once: the rest waits for the logs
    const own = t.color && t.unicode && t.width >= 54 && drawsBlink(); t.write(`\n${own ? logo(t, false) : logo(t)}\n`);
    if (own) { const stop = blink(); process.once('SIGINT', () => { stop(); process.exit(0); }); } // never left on its blank half
  }
  // Always open at once, with what was recorded before, and read meanwhile: what is new, all of it again when an update asks for it, or, the first time, everything
  const last = lastFound(c.db), state = readState(c.db), whole = !!last && state !== 'first';
  const { live, first: reading, some } = startWatcher(DB, last, state); // reads now and from here on, in its own thread
  try { await serve(c.db, c.port, DIRS, live); } catch (e: any) {
    if (e.code !== 'EADDRINUSE') throw e;
    if (role.taken) await role.taken();
    console.error(`\nPort ${c.port} is already in use, most likely by KAUTION in another terminal. Stop that one with Ctrl+C, then start again.`); process.exit(1);
  }
  const at = `The dashboard is at ${paint(t, url, 'cyan')}  (Ctrl+C stops it)\n`;
  const full = { ...c, api: api(c.db, DIRS, live) }, opened = Math.round(process.uptime() * 1000), todo = () => { const n = needs(full); return n.alerts.open + n.access.open + n.posture.open; };
  let was = -1;
  t.write(`${at}\n`);
  if (!whole) {
    if (browse) c.browse(url); t.note('It is open. This is the first reading of your agents\' logs: the newest first, then all of them, in the background…');
    if (t.tty) { await some; const part = live.progress!(); if (part) { t.write('\n'); draw(full, overview(full, Date.now(), part)); t.write('\n'); } }
  } else { if (browse) c.browse(url); if (t.tty) { draw(full, overview(full)); was = todo(); t.write('\n'); } t.note(state === 'again' ? 'It is open. Reading your agents\' logs again in the background, once, for what this version adds…' : 'It is open. Reading new agent activity in the background…'); }
  const first = await reading;
  warm(c.db).catch(e => console.error('search index:', e)); // so the first search is quick too
  const now = t.tty && whole ? todo() : was;
  if (t.tty && !whole) draw(full, overview(full)); else if (now !== was) t.write(`${s(now, 'thing')} now need${now === 1 ? 's' : ''} you, ${was} before.\n`);
  t.write(`${t.tty && !whole ? '\n' : ''}Read ${s(first.files, 'log')}, ${s(first.lines, 'new line')}, in ${(first.ms / 1000).toFixed(1)} s. Watching for more.\n`);
  if (c.flags.times) show(c, [{ h: 'Step', grow: true }, { h: 'Took', right: true }], [['From the command to an open dashboard', `${opened} ms`], ...(first.steps ?? []).filter(x => x[1] > 4).sort((a, b) => b[1] - a[1]).map(([n, ms]) => [n, `${ms} ms`])], '');
  drawFirst(t, said ??= await firstStart(c));
}
// While it runs in the background, opening is only that: wait for it to answer, which is at once, also the first time
async function inBackground(c: Ctx, said: Awaited<ReturnType<typeof firstStart>>): Promise<boolean> {
  if (!isOn(c.db) || isDemo()) return false;
  const url = `http://localhost:${c.port}`; let up = await running(c.port);
  if (up && !up.background) return false; // open in a terminal: as before
  const did = await refresh(c.db, DB, c.port); if (!up || did === 'updated') c.t.note(did === 'updated' ? 'Starting the new version…' : 'Starting KAUTION…');
  for (const end = Date.now() + 180_000; !(up = await running(c.port)) && Date.now() < end;) await new Promise(r => setTimeout(r, 300));
  if (!up) { c.t.note('It did not start in the background, so it runs here.'); return false; }
  c.browse(url); // it answers from what was recorded before; the numbers here wait for what is new
  if (c.t.tty) c.t.write(`\n${logo(c.t)}\n`); c.t.write(`The dashboard is at ${paint(c.t, url, 'cyan')}\n${c.t.tty ? '\n' : ''}`);
  // The first reading ever: what the first round found, then all of it. It goes on by itself, so waiting here ends some time
  let shown = false, m: any = null; const from = Date.now(), ask = () => fetch(`http://127.0.0.1:${c.port}/api/meta`).then(r => r.json()).catch(() => null);
  while ((m = await ask())?.reading && Date.now() - from < (m.first ? 600_000 : 60_000)) {
    if (m.first && !shown && m.progress?.round && c.t.tty) { shown = true; draw(c, overview(c, Date.now(), m.progress)); c.t.write('\n'); c.t.note('Reading the rest in the background…'); }
    await new Promise(r => setTimeout(r, 300));
  }
  if (c.t.tty) draw(c, overview(c, Date.now(), m?.first ? m.progress : null));
  drawFirst(c.t, said); return true;
}

export default [main,
  { name: 'open', group: 'START', lines: [['open', 'Start the dashboard and open it in the browser']], more: 'It runs until you press Ctrl+C. If it is already running, it is only opened. KAUTION_PORT sets the port (4747). KAUTION_STILL=1 stops the title from blinking.', opts: { 'no-browser': { about: 'Start it without opening the browser' } }, examples: ['kaution open', 'kaution open --no-browser'], run: c => dashboard(c, !c.flags['no-browser']) },
  { name: 'start', group: null, lines: [['start', 'Start the dashboard without opening the browser']], more: 'The same as "kaution open --no-browser".', opts: { times: { about: 'Show how long each step took' } }, examples: ['kaution start'], run: c => dashboard(c, false) },
  { name: 'scan', group: 'START', lines: [['scan', 'Read new agent activity now']], more: 'Every other command does this first, so it is only needed to do nothing else.', opts: { ...JSON_OPT }, examples: ['kaution scan'],
    run(c) { const r = scan(c.db); out(c, r, () => c.t.write(`Read ${s(r.files, 'log')}: ${s(r.lines, 'new line')}, ${s(r.ctx, 'changed instruction file')}, in ${r.ms} ms.\n`)); } },
  { name: 'status', group: 'START', lines: [['status', 'Totals of what is recorded']], opts: { ...JSON_OPT }, examples: ['kaution status', 'kaution status --json'], run(c) { const r = totals(c); out(c, r, () => drawTotals(c, r)); } },
  { name: 'doctor', group: 'START', lines: [['doctor', 'Check which agents were found and what could not be read']], more: 'Looks through every agent\'s folders for skills, connectors and logs that Kaution does not read. Nothing is changed.', opts: { ...JSON_OPT }, examples: ['kaution doctor', 'kaution doctor --json'],
    async run(c) {
      const home = c.api.home(), cover = await c.api.coverage(), gaps = c.api.meta().gaps as { agent: string; type: string }[]; let size = 0; try { size = statSync(DB).size; } catch { /* in memory */ }
      const agents = home.agents.map((a: any) => ({ id: a.id, name: a.name, read: !!a.read, sessions: a.sessions, last: a.last ?? null, runsOn: a.under ?? null, places: (a.places ?? []).map((p: any) => p.label) }));
      const live = await backgroundState(c);
      const data = { version: c.version, background: live, node: process.versions.node, database: DB, bytes: size, agents, filesChecked: cover.files, notRead: cover.missed, unknownCalls: cover.tools, unknownRecords: gaps };
      out(c, data, () => {
        show(c, [{ h: 'Agent' }, { h: 'History' }, { h: 'Sessions', right: true }, { h: 'Last used', drop: 1 }, { h: 'Found as', grow: true, drop: 2 }], agents.map((a: any) => [a.name, a.runsOn ? `runs on ${agentName(a.runsOn)}` : a.read ? { v: 'read', c: 'green' as const } : { v: 'not read yet', c: 'yellow' as const }, a.sessions, ago(a.last), [...new Set(a.places)].join(', ')]), 'No coding agent was found on this computer.');
        c.t.write(`\nReal-time alerts: ${live.on ? !live.files ? paint(c.t, 'on, but their files have moved. Run: kaution background on', 'yellow') : !live.startsAtSignIn ? paint(c.t, 'on, but not in your sign-in list. Run: kaution background on', 'yellow') : live.running ? 'on and running' : 'on' : 'off'}\n`);
        const n = cover.missed.length + cover.tools.length;
        c.t.write(`\n${n ? paint(c.t, `${n} to look at`, 'yellow') : paint(c.t, 'Nothing missed', 'green')} in ${s(cover.files, 'skill and connector file')} checked.\n`);
        if (cover.missed.length) show(c, [{ h: 'Not read' }, { h: 'File', grow: true }], cover.missed.map((m: any) => [m.kind === 'skill' ? 'Skill' : 'MCP config', m.path]), '');
        if (cover.tools.length) show(c, [{ h: 'Agent' }, { h: 'Calls that look like a connector\'s', grow: true }, { h: 'Calls', right: true }], cover.tools.map((x: any) => [agentName(x.agent), x.tool, x.calls]), '');
        if (gaps.length) show(c, [{ h: 'Agent' }, { h: 'Log records Kaution does not know', grow: true }], gaps.map(g => [agentName(g.agent), g.type]), '');
        tip(c, `Database: ${DB} (${bytes(size)}). Kaution ${c.version}, Node ${process.versions.node}.`);
      });
    } },
] satisfies Command[] as Command[];
