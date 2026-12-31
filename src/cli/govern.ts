// What needs a decision: alerts, accesses, posture, guardrails, what is set up, a pass or fail for scripts, and your answers.
import { accessItems } from '../access.ts';
import { alerts } from '../alerts.ts';
import { TIERS } from '../access.ts';
import { ago, clean, paint, stamp, wrap, type Cell } from '../term.ts';
import { agentName, AGENT, code, findAgent, findProject, gate, HELD, head, isOpen, JSON_OPT, LIMIT, limit, nameOf, needPerson, out, PROJECT, s, SEVERITY, shortPath, show, Stop, sure, tip, type Command, type Ctx } from './kit.ts';
import { band } from '../../web/ui.js';

const RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };
const alertCode = (a: any) => code(a.kind + a.ref), accessCode = (i: any) => code('access' + i.key);
const STATUS: Record<string, string> = { new: 'not reviewed', real: 'real', false: 'false alert', ignored: 'ignored', fixed: 'fixed', muted: 'muted', noted: 'noted' };
const alertRows = (c: Ctx, list: any[]) => { const g = gate(c); return { say: g.say, rows: list.map(a => ({ id: alertCode(a), severity: a.severity as string, title: a.title as string, detail: (a.project || a.session_id) && !g.ok(a.project, a.session_id) ? HELD : a.detail as string, project: a.project as string | null, session: a.session_id as string | null, last: a.last_at as number | null, status: a.status as string, why: a.why as string | undefined })) }; };

const POSTURE: Record<string, Cell> = { pass: { v: 'pass', c: 'green' }, warn: { v: 'check', c: 'yellow' }, fail: { v: 'FAIL', c: 'red' }, optional: { v: 'optional', c: 'dim' } };
const SHORT: Record<string, string> = { secret: 'Secret', exec: 'Config', steer: 'Instructions' };
const KIND: Record<string, string> = { read: 'read', write: 'changed', run: 'ran a command on' };

export default [
  { name: 'check', group: 'GOVERN', lines: [['check', 'Pass or fail, for scripts and git hooks']], more: 'Fails when an alert at or above a severity is open: not reviewed yet, or confirmed as real and not fixed. Kaution reads the agents on this computer, so run it here, not on a build server.',
    opts: { 'fail-on': { value: 'severity', about: 'The lowest severity that fails (high)', of: ['high', 'medium', 'low'] }, 'min-score': { value: 'n', about: 'Also fail when the posture score is below this, 0 to 100' }, ...PROJECT, ...JSON_OPT },
    examples: ['kaution check', 'kaution check --fail-on medium --project .', 'kaution check --min-score 80 --json'], exit: '0 passed, 1 failed, 2 something was typed wrong or failed.',
    run(c) {
      const at = c.flags['fail-on'] ?? 'high', min = c.flags['min-score'], project = c.flags.project ? findProject(c.db, c.flags.project) : undefined;
      if (min !== undefined && (!/^\d{1,3}$/.test(min) || Number(min) > 100)) throw new Stop('--min-score is a number from 0 to 100.');
      const open = alerts(c.db, { project }).alerts.filter(isOpen), bad = open.filter(a => RANK[a.severity] <= RANK[at]).sort((a, b) => RANK[a.severity] - RANK[b.severity]), score = min === undefined ? null : c.api.posture().score as number, low = score !== null && score < Number(min), ok = !bad.length && !low, { rows, say } = alertRows(c, bad);
      out(c, { ok, failOn: at, score, minScore: min === undefined ? null : Number(min), open: Object.fromEntries(['high', 'medium', 'low'].map(v => [v, open.filter(a => a.severity === v).length])), alerts: rows }, () => {
        head(c, 'check', project ? nameOf(c.db, project)! : 'every project');
        const line = (good: boolean, text: string) => c.t.write(`  ${good ? paint(c.t, 'pass', 'green') : paint(c.t, 'FAIL', 'red')}  ${text}\n`);
        for (const v of ['high', 'medium', 'low'].filter(v => RANK[v] <= RANK[at])) { const n = bad.filter(a => a.severity === v).length; line(!n, n ? s(n, `open ${v} alert`) : `No open ${v} alert`); }
        if (score !== null) line(!low, `Posture score ${score}, wanted ${min} or more`);
        if (rows.length) { c.t.write('\n'); show(c, [{ h: 'Id' }, { h: 'Severity' }, { h: 'Alert', grow: true }, { h: 'Detail', grow: true }, { h: 'Project', drop: 1 }], rows.slice(0, 20).map(a => [{ v: a.id, c: 'cyan' }, { v: a.severity, c: SEVERITY[a.severity] }, a.title, a.detail, nameOf(c.db, a.project)]), ''); }
        c.t.write(`\n${ok ? paint(c.t, 'Passed', 'green') : paint(c.t, 'Failed', 'red')}\n`); if (!ok) tip(c, 'Look at one: kaution alerts. Answer it: kaution review <id>');
      });
      say(); if (!ok) process.exitCode = 1;
    } },
  { name: 'alerts', group: 'GOVERN', lines: [['alerts', 'List open alerts and what to do next']], opts: { ...PROJECT, severity: { value: 'level', about: 'Only this severity', of: ['high', 'medium', 'low'] }, all: { about: 'Also the ones answered, muted or only noted' }, ...LIMIT, ...JSON_OPT }, examples: ['kaution alerts', 'kaution alerts --project shop-api --severity high', 'kaution alerts --all --json'],
    run(c) {
      const project = c.flags.project ? findProject(c.db, c.flags.project) : undefined, every = alerts(c.db, { project }).alerts.filter(a => (c.flags.all || isOpen(a)) && (!c.flags.severity || a.severity === c.flags.severity)).sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.last_at ?? 0) - (a.last_at ?? 0));
      const { rows, say } = alertRows(c, every.slice(0, limit(c.flags, 30)));
      out(c, { total: every.length, alerts: rows }, () => {
        head(c, s(every.length, c.flags.all ? 'alert' : 'open alert'));
        show(c, [{ h: 'Id' }, { h: 'Severity' }, { h: 'Alert', grow: true }, { h: 'Detail', grow: true }, { h: 'Project', drop: 1 }, { h: 'Last seen', drop: 2 }, ...(c.flags.all ? [{ h: 'Status' }] : [])], rows.map(a => [{ v: a.id, c: 'cyan' }, { v: a.severity, c: SEVERITY[a.severity] }, a.title, a.detail, nameOf(c.db, a.project), ago(a.last), STATUS[a.status] ?? a.status]), 'Nothing open.');
        if (rows.length < every.length) tip(c, `${every.length - rows.length} more: --limit ${every.length}`);
        const why = new Map(rows.map(a => [a.title, a.why])); if (rows.length && c.t.tty) { c.t.write('\n'); for (const [t, w] of why) if (w) c.t.write(`${paint(c.t, clean(t), 'bold')}: ${clean(w)}\n`); }
        if (rows.length) tip(c, 'Answer one: kaution review <id> real, false, ignored or fixed. To stop it next time: kaution guardrails');
      }); say();
    } },
  { name: 'access', group: 'GOVERN', lines: [['access', 'List secrets and sensitive files agents touched']], more: 'Steps that read or used a secret, or changed config that runs code or the instructions that steer an agent.', opts: { ...PROJECT, ...AGENT, kind: { value: 'what', about: 'Only one kind', of: ['secret', 'config', 'instructions'] }, all: { about: 'Also the ones you answered' }, ...LIMIT, ...JSON_OPT }, examples: ['kaution access', 'kaution access --kind secret --agent claude', 'kaution access --all'],
    run(c) {
      const project = c.flags.project ? findProject(c.db, c.flags.project) : undefined, agent = c.flags.agent ? findAgent(c, c.flags.agent) : undefined, tier = ({ secret: 'secret', config: 'exec', instructions: 'steer' } as any)[c.flags.kind], g = gate(c);
      const every = accessItems(c.db, { project }).filter(i => (c.flags.all || i.state === 'pending') && (!agent || i.agent === agent) && (!tier || i.tier === tier)), words = { pending: 'not reviewed', guard: 'needs a guardrail', ok: 'expected' };
      const list = every.slice(0, limit(c.flags, 30)).map(i => ({ id: accessCode(i), tier: i.tier, kind: TIERS[i.tier].name, agent: i.agent, did: KIND[i.action], what: g.ok(i.project, i.session) ? i.action === 'run' ? i.matched : i.target : HELD, times: i.count, refused: i.declined + i.blocked, project: i.project, session: i.session, last: i.last, state: words[i.state] }));
      out(c, { total: every.length, accesses: list }, () => {
        head(c, s(every.length, 'access', 'accesses'), c.flags.all ? '' : 'not reviewed yet');
        show(c, [{ h: 'Id' }, { h: 'Kind' }, { h: 'Agent' }, { h: 'Did', drop: 2 }, { h: 'What', grow: true, end: true }, { h: 'Times', right: true, drop: 4 }, { h: 'Project', drop: 1 }, { h: 'Last', drop: 3 }, ...(c.flags.all ? [{ h: 'Answer' }] : [])], list.map(i => [{ v: i.id, c: 'cyan' }, { v: SHORT[i.tier], c: i.tier === 'secret' ? 'red' : 'yellow' }, agentName(i.agent), i.did + (i.refused ? ' (refused)' : ''), i.what && shortPath(i.what, i.project), i.times, nameOf(c.db, i.project), ago(i.last), i.state]), 'Nothing to review.');
        if (list.length < every.length) tip(c, `${every.length - list.length} more: --limit ${every.length}`);
        if (list.length) tip(c, 'Answer one: kaution review <id> ok (expected) or guard (needs a guardrail). Then: kaution guardrails');
      }); g.say();
    } },
  { name: 'posture', group: 'GOVERN', lines: [['posture', 'Security score and what would raise it']], opts: { ...JSON_OPT }, examples: ['kaution posture', 'kaution posture --json'],
    run(c) {
      const p = c.api.posture(), g = gate(c), order = { fail: 0, warn: 1, optional: 2, pass: 3 } as Record<string, number>, checks = [...p.checks].sort((a: any, b: any) => order[a.status] - order[b.status] || b.gain - a.gain);
      const items = (k: any) => k.items.filter((i: any) => i.verdict === 'new' || i.verdict === 'real');
      out(c, { score: p.score, rating: band(p.score)[1], checks: checks.map((k: any) => ({ id: k.id, title: k.title, status: k.status, detail: c.person ? k.detail : undefined, gain: k.gain, items: items(k).map((i: any) => ({ id: code(i.kind + i.ref), label: c.person ? i.label : HELD })) })) }, () => {
        head(c, `Security posture: ${p.score} of 100`, band(p.score)[1]);
        show(c, [{ h: 'Result' }, { h: 'Check', grow: true }, { h: 'Found', grow: true, drop: 1 }, { h: 'Points to gain', right: true }], checks.map((k: any) => [POSTURE[k.status] ?? k.status, k.title, c.person ? k.detail : HELD, k.gain || null]), '');
        const todo = checks.filter((k: any) => k.status === 'fail' || k.status === 'warn').flatMap((k: any) => items(k).map((i: any) => [{ v: code(i.kind + i.ref), c: 'cyan' as const }, k.title, c.person ? i.label : HELD] as Cell[]));
        if (todo.length && c.t.tty) { c.t.write(`\n${paint(c.t, 'To look at', 'bold')}\n`); show(c, [{ h: 'Id' }, { h: 'Check', grow: true, drop: 1 }, { h: 'What', grow: true }], todo.slice(0, 20), ''); if (todo.length > 20) tip(c, `and ${todo.length - 20} more: --json`); tip(c, 'Answer one: kaution review <id> real, false, ignored or fixed.'); }
      });
    } },
  { name: 'guardrails', group: 'GOVERN', lines: [['guardrails [agent]', 'Suggested rules to copy into an agent\'s settings']], more: 'From what each agent did and your access reviews, then best practice. Kaution never edits an agent\'s settings: you copy what you want.', opts: { all: { about: 'Every suggestion, not only the ones worth doing now' }, ...JSON_OPT }, examples: ['kaution guardrails', 'kaution guardrails claude', 'kaution guardrails codex --all'],
    run(c) {
      const id = c.args.length ? findAgent(c, c.args.join(' ')) : null, g = c.api.guardrails(), list = g.agents.filter(a => !id || a.agent === id).map(a => ({ agent: a.agent, name: a.name, note: a.note ?? null, inPlace: a.list.filter(x => x.inPlace).map(x => x.title), other: a.list.filter(x => !x.inPlace && !x.key).length, suggestions: a.list.filter(x => !x.inPlace && (c.flags.all || x.key)).map(x => ({ id: x.id, title: x.title, why: x.why, because: c.person ? x.because : [], where: x.where, code: x.code })) }));
      if (id && !list.length) throw new Stop(`There are no guardrails to suggest for ${agentName(id)}.`);
      out(c, { agents: list }, () => {
        if (!list.length) return c.t.write('No coding agent was found on this computer.\n');
        const w = Math.min(c.t.width, 100);
        for (const a of list) {
          head(c, `Guardrails for ${clean(a.name)}`); if (!c.t.tty) c.t.write(`Guardrails for ${clean(a.name)}\n`);
          if (!a.suggestions.length) c.t.write(a.other ? `Nothing pressing. ${s(a.other, 'more suggestion')}: kaution guardrails ${a.agent} --all\n` : 'Nothing to add.\n');
          a.suggestions.forEach((x, i) => {
            c.t.write(`${i ? '\n' : ''}${paint(c.t, `${i + 1}. ${clean(x.title)}`, 'bold')}\n`); for (const l of wrap(`Why: ${x.why}${x.because.length ? ` It ${x.because.join('; ')}.` : ''}`, w - 3)) c.t.write(`   ${l}\n`);
            c.t.write(`   Put it in: ${clean(x.where)}\n`); for (const l of x.code.split('\n')) c.t.write(`     ${paint(c.t, clean(l.replace(/\t/g, '  ')), 'cyan')}\n`);
          });
          if (a.suggestions.length && a.other && !c.flags.all) tip(c, `${s(a.other, 'more suggestion')}: kaution guardrails ${a.agent} --all`);
          if (a.inPlace.length) c.t.write(`\n${paint(c.t, 'In place', 'green')}: ${a.inPlace.map(clean).join('; ')}\n`);
        }
      });
    } },
  { name: 'inventory', group: 'GOVERN', lines: [['inventory [mcp|skills|hooks]', 'List what is set up for agents']], opts: { ...AGENT, search: { value: 'text', about: 'Only with this in the name' }, ...LIMIT, ...JSON_OPT }, examples: ['kaution inventory', 'kaution inventory mcp', 'kaution inventory skills --agent codex'],
    run(c) {
      const [kind] = c.args; if (c.args.length > 1 || kind && !['mcp', 'skills', 'hooks'].includes(kind)) throw new Stop('Inventory of what? Type mcp, skills or hooks, or nothing for all three.');
      const agent = c.flags.agent ? findAgent(c, c.flags.agent) : null, q = c.flags.search?.toLowerCase(), n = limit(c.flags, kind ? 100 : 15), fits = (x: any) => (!agent || x.agent === agent || x.readBy?.includes(agent)) && (!q || String(x.name).toLowerCase().includes(q)), at = (p: string) => p === 'global' ? 'every project' : nameOf(c.db, p);
      const names = (x: any) => [...new Set<string>([x.agent, ...(x.readBy ?? [])])].filter(a => a !== 'shared'), want = (k: string) => !kind || kind === k;
      const mcp = want('mcp') ? c.api.mcp().filter(fits).map((m: any) => ({ name: m.name, agents: names(m), runs: m.transport === 'stdio' ? [m.command, ...m.args].filter(Boolean).join(' ') : m.url, source: m.source, calls: m.calls, toCheck: m.risk })) : null;
      const every = want('skills') ? c.api.skills().filter(fits) : null, skills = every?.filter((k: any) => !k.pack).map((k: any) => ({ name: k.name, agents: names(k), scope: k.scope, source: k.source, uses: k.uses, path: k.path })) ?? null, packs = every ? every.filter((k: any) => k.pack).map((k: any) => ({ name: k.name, agents: names(k), skills: k.pack })) : null;
      const hooks = want('hooks') ? c.api.guardrails().hooks.filter(h => fits({ ...h, name: h.source })).map(h => ({ agent: h.agent, scope: h.scope, file: h.file, stopsAgents: h.blocks.length > 0, events: [...new Set(h.all.map(a => a.event))], commands: h.all.map(a => a.command) })) : null;
      out(c, { ...(mcp ? { mcp } : {}), ...(skills ? { skills, packs } : {}), ...(hooks ? { hooks } : {}) }, () => {
        const part = (t: string, all: number) => { head(c, t, all > n ? `the first ${n}` : ''); };
        if (mcp) { part(s(mcp.length, 'MCP connector'), mcp.length); show(c, [{ h: 'Connector', grow: true }, { h: 'Agents', grow: true }, { h: 'Runs', grow: true, drop: 3 }, { h: 'Calls', right: true, drop: 1 }, { h: 'To check', grow: true }], mcp.slice(0, n).map(m => [m.name, m.agents.map(agentName).join(', '), m.runs, m.calls, m.toCheck.length ? { v: m.toCheck.join(', '), c: 'yellow' } : null]), 'None.'); }
        if (skills) { part(`${s(skills.length, 'skill')}${packs!.length ? ` and ${s(packs!.length, 'pack')}` : ''}`, skills.length); show(c, [{ h: 'Skill', grow: true }, { h: 'Agents', grow: true }, { h: 'For', drop: 1 }, { h: 'From', grow: true, drop: 2 }, { h: 'Uses', right: true }], skills.slice(0, n).map((k: any) => [k.name, k.agents.map(agentName).join(', ') || 'shared', at(k.scope), k.source, k.uses]), 'None.'); }
        if (hooks) { part(s(hooks.length, 'hook file'), hooks.length); show(c, [{ h: 'Agent' }, { h: 'For', drop: 2 }, { h: 'When' }, { h: 'Can stop a step', drop: 1 }, { h: 'Command', grow: true }], hooks.slice(0, n).map(h => [agentName(h.agent), at(h.scope), h.events.join(', '), h.stopsAgents ? { v: 'yes', c: 'green' } : 'no', h.commands.join('; ')]), 'None.'); }
      });
    } },
  { name: 'review', group: 'GOVERN', lines: [['review <id>', 'Mark an item real, false, ignored or fixed']], more: 'The id is from "kaution alerts", "access" or "posture". Alerts and checks take real, false, ignored or fixed; an access takes ok (expected) or guard (needs a guardrail). undo takes an answer back. It needs a person: an agent must not clear warnings about itself.', opts: {}, examples: ['kaution review 3fa9c1b', 'kaution review 3fa9c1b false', 'kaution review 81c02de guard', 'kaution review 3fa9c1b undo'],
    async run(c) {
      const [id, said, ...rest] = c.args; if (!id || rest.length) throw new Stop('Which one? Type: kaution review <id> <answer>. Ids are in: kaution alerts');
      const access = accessItems(c.db).filter(i => accessCode(i).startsWith(id)), list = new Map<string, { kind: string; ref: string; title: string; now: string }>();
      for (const k of c.api.posture().checks as any[]) for (const i of k.items) list.set(code(i.kind + i.ref), { kind: i.kind, ref: i.ref, title: `${k.title}: ${i.label}`, now: i.verdict });
      for (const a of alerts(c.db).alerts) list.set(alertCode(a), { kind: a.kind, ref: a.ref, title: `${a.title}: ${a.detail}`, now: a.status });
      const hits = id.length < 4 ? [] : [...list].filter(([k]) => k.startsWith(id)), n = hits.length + (id.length < 4 ? 0 : access.length);
      if (n !== 1) throw new Stop(n ? `"${id}" fits ${n} items. Type more of it.` : `Nothing has the id "${id}". Ids are in: kaution alerts, kaution access, kaution posture`);
      const it = hits[0]?.[1], i = access[0], can = it ? ['real', 'false', 'ignored', 'fixed', 'undo'] : ['ok', 'guard', 'undo'];
      needPerson(c);
      c.t.write(`${clean(it ? it.title : `${agentName(i.agent)} ${KIND[i.action]} ${i.target}`)}\n${paint(c.t, `Now: ${it ? STATUS[it.now] ?? it.now : { pending: 'not reviewed', ok: 'expected', guard: 'needs a guardrail' }[i.state]}${i ? `, last ${stamp(i.last)}` : ''}`, 'dim')}\n\n`);
      const v = (said ?? (await c.ask(`Your answer (${can.join(', ')}): `))).trim().toLowerCase(); if (!v) return c.t.write('Nothing changed.\n');
      if (!can.includes(v)) throw new Stop(`"${v}" is not an answer here. Use ${can.join(', ')}.`);
      if (!await sure(c, '', v === 'undo' ? 'Take the answer back?' : `Mark it ${v}?`)) return c.t.write('Nothing changed.\n');
      try { if (it) c.api.review({ kind: it.kind, ref: it.ref, verdict: v === 'undo' ? null : v }); else c.api.reviewAccess({ keys: [i.key], state: v === 'undo' ? null : v, seen: { [i.key]: i.last } }); } catch (e: any) { throw new Stop(e.message); }
      c.t.write(v === 'undo' ? 'Taken back.\n' : 'Saved.\n'); if (v === 'guard') tip(c, `See what to add: kaution guardrails ${i.agent}`);
    } },
] satisfies Command[] as Command[];
