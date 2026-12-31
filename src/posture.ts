// One score and a checklist: how exposed the agents on this computer are, from what was recorded and how they are set up.
// Each check lists what it found, and your review of each decides its result: one you confirmed as real fails it, one not
// reviewed yet asks for a look, and a false alert, an ignored one or a fixed one no longer counts.
import type { Db } from './db.ts';
import { sensitive } from './sensitive.ts';
import { alerts, openModeRef } from './alerts.ts';
import { OPEN } from './story.ts';
import { baseName } from './paths.ts';
import type { Server } from './inventory.ts';
import type { Guard } from './guardrails.ts';
import type { Hook } from './hooks.ts';
import { readable, allOn } from './memory.ts';
import { reviewsOf, verdictOf, mcpRef, configRef, isOpen, type Kind, type Verdict } from './reviews.ts';
import { auto, judgeServer, type Judged, type Level } from './levels.ts';
import { NAMES, who } from '../web/ui.js';

export type Item = { kind: Kind; ref: string; label: string; note?: string; verdict: Verdict; link?: string; hidden?: boolean; path?: string; level?: Level; why?: string; event?: string | null; auto?: boolean };
export type Check = { id: string; title: string; status: 'pass' | 'warn' | 'fail' | 'optional'; detail: string; weight: number; link?: string; items: Item[]; ignored: number; gain: number };

export function posture(db: Db, all: Server[], guards: Guard[], hooks: Hook[] = [], now = Date.now()): { score: number; checks: Check[] } {
  const servers = all.filter(s => s.configured !== false); // only what a config file on this computer sets up
  const got: number[] = [];
  const month = now - 30 * 86_400_000, checks: Check[] = [], s = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const said = { alert: reviewsOf(db, 'alert'), mcp: reviewsOf(db, 'mcp'), config: reviewsOf(db, 'config'), check: reviewsOf(db, 'check') };
  // detail: what to say about the ones that still count; none: what to say when there are none
  const add = (c: Omit<Check, 'status' | 'detail' | 'items' | 'ignored' | 'gain'>, items: Item[], detail: (open: Item[]) => string, none: string) => {
    // a noted one is listed, and costs nothing
    const open = items.filter(i => isOpen(i.verdict) && !(i.verdict === 'new' && i.level === 'noted')), real = open.filter(i => i.verdict === 'real').length, order = { real: 0, new: 1, ignored: 2, false: 3, fixed: 4 };
    const place = (i: Item) => i.verdict === 'new' && i.level === 'noted' ? 5 : order[i.verdict];
    const cleared = items.length - open.length;
    // each one you clear earns its share; one not reviewed yet earns half, and a real one holds the check at half or less
    const credit = items.length ? (cleared + (open.length - real) / 2) / items.length : 1; got.push(c.weight * (real ? Math.min(credit, 0.5) : credit));
    checks.push({ ...c, gain: 0, status: real ? 'fail' : open.length ? 'warn' : 'pass', detail: open.length ? detail(open) : cleared ? 'Nothing left to look at' : none,
      items: items.sort((a, b) => place(a) - place(b)), ignored: items.filter(i => i.verdict === 'ignored').length });
  };
  // what is set up now is still there, so a "fixed" one that is still listed needs another look
  const still = (kind: 'mcp' | 'config' | 'check', ref: string) => verdictOf(said[kind].get(ref), { there: true });

  const modes = (db.prepare(`SELECT e.session_id sid, e.tool, e.target, e.ts, s.project_path project, s.agent FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='mode' AND e.ts>=? ORDER BY e.ts DESC`).all(month) as any[]).filter(e => OPEN.test(e.tool ?? ''));
  const risky = new Map(alerts(db).alerts.map(a => [a.id, a]));
  const ran = Object.values(Object.groupBy(modes, e => openModeRef(e.agent, e.project))).map(l => ({ ...l![0], n: new Set(l!.map(e => e.sid)).size })); // one per agent and project, as in Alerts
  add({ id: 'open_mode', title: 'Sessions asked before running tools', weight: 3, link: '#/audit?kind=mode' },
    ran.map(e => ({ kind: 'alert', ref: openModeRef(e.agent, e.project), label: `${who(e.agent)}${e.project ? ` in ${baseName(e.project)}` : ''}`, note: `${e.target ?? 'Ran without asking'}, ${s(e.n, 'session')}, last ${new Date(e.ts).toLocaleDateString()}`, verdict: verdictOf(said.alert.get(openModeRef(e.agent, e.project)), { last: e.ts }), level: risky.get(openModeRef(e.agent, e.project))?.level ?? 'noted', why: risky.get(openModeRef(e.agent, e.project))?.because, link: `#/s/${encodeURIComponent(e.sid)}` })),
    o => `Did something risky without asking in the last 30 days: ${o.map(i => i.label).join('; ')}`, ran.length ? `${s(ran.length, 'project')} ran without asking in the last 30 days, and nothing risky happened` : 'None ran without asking in the last 30 days');

  const secrets = sensitive(db, { check: true }).filter((i: any) => i.rank === 3), there = new Set(secrets.filter((i: any) => i.there).map((i: any) => i.ref));
  add({ id: 'secrets', title: 'No keys or passwords seen by agents', weight: 3, link: '#/sensitive' },
    secrets.map((i: any) => ({ kind: 'data', ref: i.ref, label: `${NAMES[i.type as keyof typeof NAMES] ?? i.type} ${i.masked}`, note: `${i.project ? `In ${baseName(i.project)}` : 'No project'}${i.there ? ', still in a file' : ''}`, verdict: i.verdict, level: i.level, why: i.why, event: i.event, hidden: i.hidden, link: i.project ? `#/p/${encodeURIComponent(i.project)}/sensitive` : '#/sensitive' })),
    o => { const n = o.filter(i => there.has(i.ref)).length; return `${o.length} seen${n ? `, ${n} still in a file` : ''}: rotate the real ones`; }, 'None seen');

  const own = (v: Verdict, j: Judged) => ({ ...j, auto: v === 'new' && auto(j.why), verdict: v === 'new' && auto(j.why) ? 'false' as const : v });
  const inline = servers.filter(x => x.inlineSecrets || x.placeholders), where = (x: Server) => who(x.agent);
  add({ id: 'mcp_secrets', title: 'MCP configs hold no secrets', weight: 2, link: '#/mcp' },
    inline.map(x => ({ kind: 'mcp', ref: mcpRef(x, 'secret'), label: x.name, note: `${x.inlineSecrets ? 'Keeps a value' : 'Has a placeholder'} in its config for ${where(x)}`, path: x.file, ...own(still('mcp', mcpRef(x, 'secret')), judgeServer(x, 'secret written in the config')), link: `#/mcp?name=${encodeURIComponent(x.name)}` })),
    o => `${o.map(i => i.label).join(', ')} keep${o.length === 1 ? 's' : ''} a value in the config file`, `${s(servers.length, 'connector')} checked`);
  add({ id: 'mcp_unknown', title: 'MCP connectors run known programs over safe addresses', weight: 1, link: '#/mcp' },
    servers.flatMap(x => x.risk.filter(r => r !== 'secret written in the config').map(r => ({ kind: 'mcp' as const, ref: mcpRef(x, r), label: `${x.name}: ${r}`, note: where(x), path: x.file, verdict: still('mcp', mcpRef(x, r)), ...judgeServer(x, r), link: `#/mcp?name=${encodeURIComponent(x.name)}` }))),
    o => o.map(i => i.label).join('; '), 'All look ordinary');

  const deny = guards.filter(g => g.deny.length), one = (id: string, label: string, link: string): Item => ({ kind: 'check', ref: id, label, verdict: still('check', id), link });
  add({ id: 'deny_rules', title: 'Agents have rules for what they may never do', weight: 2, link: '#/guardrails' }, deny.length ? [] : [one('deny_rules', 'No deny rules found', '#/guardrails')],
    () => 'No deny rules found: see Guardrails for one to copy', `${s(deny.length, 'settings file')} with deny rules`);
  add({ id: 'config_open', title: 'No agent is set to skip asking by default', weight: 2, link: '#/guardrails' },
    guards.filter(g => g.open).map(g => ({ kind: 'config', ref: configRef(g), label: who(g.agent), note: '', path: g.file, verdict: still('config', configRef(g)), link: '#/guardrails' })),
    o => `${o.map(i => i.label).join(', ')} may skip asking`, 'None');
  // Hooks are extra protection you add yourself, so having none takes nothing off. Only one that runs before a step counts.
  const stops = hooks.filter(h => h.blocks.length), byAgent = Object.entries(Object.groupBy(stops, h => h.agent)), hook = { id: 'hooks', title: 'Hooks check agent steps', link: '#/guardrails' };
  if (stops.length) add({ ...hook, weight: 1 }, [], () => '', byAgent.map(([a, l]) => `${who(a)}: ${[...new Set(l!.map(h => `${h.blocks.join(', ')} ${h.scope === 'global' ? 'everywhere' : `in ${baseName(h.scope)}`}`))].join('; ')}`).join('. ') + (stops.some(h => h.agent === 'codex' && h.source !== 'set by your admin') ? '. Codex runs a hook only once you trust it, with /hooks' : ''));
  else { got.push(0); checks.push({ ...hook, weight: 0, status: 'optional', gain: 0, items: [], ignored: 0, detail: `${hooks.length ? `${s(hooks.length, 'file')} with hooks, but none runs before a step, so none can stop one` : 'None set up'}. Agents come without any; Guardrails has one to copy` }); }
  const open = readable(db), shared = open.size, restricted = (db.prepare("SELECT project_path p FROM sessions WHERE label_sens='Restricted'").all() as any[]).filter(r => open.has(r.p)).length;
  const kept = `${s(shared, 'project')} can be read, ${s(restricted, 'restricted session')} in them (what was said there is left out)`;
  add({ id: 'sharing', title: 'Kaution MCP leaves out restricted work', weight: 1, link: '#/connector' }, restricted ? [one('sharing', kept, '#/connector')] : [], () => kept, shared || allOn(db) ? `On, ${s(shared, 'project')} can be read` : 'Off: no agent can read anything');
  // a muted one still counts: muting hides an alert, it doesn't answer it
  add({ id: 'outside', title: 'Agents stayed in their project folders', weight: 1, link: '#/triage' },
    alerts(db).alerts.filter(a => a.rule === 'outside').map(a => ({ kind: a.kind, ref: a.ref, label: a.detail ?? '', path: a.path ?? undefined, note: a.project ? `From ${baseName(a.project)}` : '', verdict: a.verdict, level: a.level, why: a.because, event: a.event, link: a.session_id ? `#/s/${encodeURIComponent(a.session_id)}` : '#/triage' })),
    o => `${s(o.length, 'folder')} outside a project to look at`, 'No writes outside a project');

  const total = checks.reduce((n, c) => n + c.weight, 0);
  checks.forEach((c, i) => { c.gain = Math.round((c.weight - got[i]) / total * 100); }); // points this check adds once nothing in it is open
  return { score: Math.round(got.reduce((n, g) => n + g, 0) / total * 100), checks };
}
