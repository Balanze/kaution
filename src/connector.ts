// The tools of KAUTION's MCP connector: what an agent you connect can ask. All read-only, answered as masked text. The
// ones for past work are in memory.ts; these add alerts, reviews, guardrails, the audit log, usage and what is set up.
// Projects left out are never named, and what was said in a Restricted session is never given: only which kind of value
// or file an alert, a review or a guardrail is about.
import { homedir } from 'node:os';
import type { Db } from './db.ts';
import type { api } from './server.ts';
import { redact } from './detect.ts';
import { samePath, trimSep } from './paths.ts';
import { rangeOf, type Range } from './filters.ts';
import { alerts } from './alerts.ts';
import { accessItems, type Item } from './access.ts';
import { auditLog, KINDS } from './auditlog.ts';
import { usage } from './usage.ts';
import { evals } from './evals.ts';
import { squash } from './names.ts';
import type { Ranked } from './guardrails.ts';
import { OFF, NOTE, allOn, day, listProjects, log, many, nameOf, pick, projectHistory, projectOverview, readable, searchHistory, sessionBrief, sessionTranscript, type Ask } from './memory.ts';
import { who, band, num } from '../web/ui.js';

type Api = ReturnType<typeof api>;
export type Tool = { name: string; title: string; about: string; ask: string; input: Record<string, object>; required?: string[]; whole?: true; pc?: true; fresh?: true; run: (db: Db, args: any, ask: Ask, a: Api) => string };

const MAX = 16_000; // characters in one answer, so it never crowds out the agent's own work
// whole: a tool for every project it may read, or one. pc: about the whole computer, so only when every project is shared.
const PART = 'The user shares only some projects. This is about the whole computer, so they would need to share every project in KAUTION, on the "Kaution MCP" page.';

// Which agent is asking, or is asked about: by its id or name among the agents found here, the longest that fits. Clients
// name themselves freely: "claude-code", "codex-mcp-client", "Visual Studio Code".
export function agentOf(said: string, found: { id: string; name: string }[]): string | null {
  const s = `_${squash(said)}_`; if (s === '__') return null;
  if (s.includes('_visual_studio_code_') || s === '_vscode_') return 'copilot';
  const fits = found.flatMap(a => [a.id, a.name, who(a.id)].map(n => [a.id, squash(n)] as const)).filter(([, n]) => n && s.includes(`_${n}_`)).sort((x, y) => y[1].length - x[1].length);
  if (fits.length) return fits[0][0];
  const part = new Set(found.filter(a => s.length > 4 && [a.id, a.name].some(n => `_${squash(n)}_`.includes(s.slice(0, -1)))).map(a => a.id)); // "nova" for Nova Agent, when only one fits
  return part.size === 1 ? [...part][0] : null;
}

// A path of a project that can't be read, wherever it turns up in an answer. One inside it that can be read stays.
export function scrub(db: Db, text: string): string {
  const may = readable(db), all = (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path as string), home = homedir();
  const re = (p: string) => trimSep(p).split(/[\\/]+/).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+');
  const hidden = all.filter(p => !may.has(p) && !samePath(p, home) && /[\\/][^\\/]+[\\/]*$/.test(p)).sort((a, b) => b.length - a.length); if (!hidden.length) return text;
  const inside = [...may].map(p => new RegExp('^' + re(p) + '(?![\\w-])', 'i'));
  return text.replace(new RegExp(`(?<![\\w-])(?:${hidden.map(re).join('|')})(?![\\w-])`, 'gi'), (m, at) => inside.some(r => r.test(text.slice(at, at + 1000))) ? m : '(a project left out)');
}

const restrictedIds = (db: Db) => new Set((db.prepare("SELECT id FROM sessions WHERE label_sens='Restricted'").all() as any[]).map(r => r.id as string));
const s = (n: number, one: string, more = one + 's') => `${n} ${n === 1 ? one : more}`;
const rangeFrom = (v: unknown, usual: string): [Range, string] => { const r = /^(today|month|all|\d{1,3}d|\d{1,2}m)$/.test(String(v)) ? String(v) : usual; return [rangeOf(k => k === 'range' ? r : ''), r === 'all' ? 'all time' : r === 'today' ? 'today' : r === 'month' ? 'this month' : `the last ${r.replace(/d$/, ' days').replace(/m$/, ' months')}`]; };
// The projects a question is about: one when named, else every one that can be read
function about(db: Db, a: any, ask: Ask): { one: string | null; may: Set<string> } | { text: string } {
  if (!a.project) return { one: null, may: readable(db) };
  const p = pick(db, a.project, ask.cwd);
  return 'text' in p ? p : { one: p.project, may: new Set([p.project]) };
}
const agentsHere = (db: Db, a: Api) => { const found = a.found(), ids = new Set(found.map(f => f.id)); return [...found, ...(db.prepare('SELECT DISTINCT agent FROM sessions').all() as any[]).filter(r => !ids.has(r.agent)).map(r => ({ id: r.agent as string, name: who(r.agent) as string }))]; };

const PROJECT = { type: 'string', description: 'A project by name or folder. Leave out for every project.' };
const RANGE = (usual: string) => ({ type: 'string', description: `today, 7d, 30d, month, 6m or all. Default ${usual}.` });
const LIMIT = (usual: number, most: number) => ({ type: 'number', description: `How many, at most ${most}. Default ${usual}.` });

export const TOOLS: Tool[] = [
  { name: 'list_projects', title: 'Projects', ask: 'What projects have I worked on lately, and with which agents?',
    about: 'Every project the user worked on with any coding agent, including ones outside the current folder: which agents, how many sessions, last used, latest work. Start here to find a project by name.',
    input: { query: { type: 'string', description: 'Part of a name or folder.' }, limit: LIMIT(30, 100) }, run: listProjects },
  { name: 'project_overview', title: 'Project overview', ask: 'Explain my other project: what it is, what is built and where it stands.',
    about: 'Understand one project in a single call, from every session of every coding agent: what each session was for, the latest requests, files made or changed, tests and builds, the last reply. Use this first when asked what a project is or where it stands.',
    input: { project: { type: 'string', description: 'A project by name or folder. Defaults to the folder the agent runs in.' } }, run: projectOverview },
  { name: 'project_history', title: 'Project history', ask: 'What was done last in my other project, and what is still open?',
    about: 'Recent sessions in one project from every coding agent the user ran: what each set out to do, how it ended, files changed. Any project, by name or folder.',
    input: { project: { type: 'string', description: 'A project by name or folder. Defaults to the folder the agent runs in.' }, agent: { type: 'string', description: 'Only sessions with this agent.' }, limit: LIMIT(10, 50) }, run: projectHistory },
  { name: 'session_brief', title: 'Session brief', ask: 'Pick up where that Codex session stopped.',
    about: 'A handoff brief for one recorded session: goal, every request in order with its answer, decisions, files changed, tests and builds, failed steps, last reply. Use a session id from another tool.',
    input: { session_id: { type: 'string' } }, required: ['session_id'], run: sessionBrief },
  { name: 'session_transcript', title: 'Session transcript', ask: 'Read everything said in that session.',
    about: 'Everything recorded in one session, in order, a page at a time: requests and replies in full, decisions, and each step taken. Use it when the brief is not enough.',
    input: { session_id: { type: 'string' }, page: { type: 'number', description: 'Default 1. The answer says how many there are.' }, steps: { type: 'boolean', description: 'false leaves out tool steps and keeps only what was said. Default true.' } }, required: ['session_id'], run: sessionTranscript },
  { name: 'search_history', title: 'Search', ask: 'Where did I fix a login timeout before?',
    about: 'Search what the user asked and what agents replied, in every project and every coding agent. Returns short masked snippets with session ids.',
    input: { query: { type: 'string', description: 'A few words.' }, project: PROJECT }, required: ['query'], run: searchHistory },
  { name: 'alerts', title: 'Alerts', whole: true, ask: 'Are there any alerts I should look at?', run: alertsText,
    about: 'Security alerts KAUTION raised about any coding agent: keys and passwords seen, running without asking, writing outside a project, risky connectors, token spikes.',
    input: { project: PROJECT, status: { type: 'string', enum: ['open', 'all'], description: 'open (default): not reviewed yet, or confirmed as real and not fixed.' }, limit: LIMIT(30, 100) } },
  { name: 'security_posture', title: 'Security posture', whole: true, pc: true, ask: 'How secure is my agent setup, and what should I fix first?', run: postureText,
    about: 'The security score of all coding agents on this computer, each check with its result, and what would raise the score most.', input: {} },
  { name: 'access_review', title: 'Access review', whole: true, ask: 'Which agents touched my secrets this month?', run: accessText,
    about: 'Recorded calls where an agent read a secret, or changed config that runs code or the instructions that steer an agent, with the user\'s answer to each.',
    input: { project: PROJECT, agent: { type: 'string', description: 'Only this agent.' }, state: { type: 'string', enum: ['open', 'pending', 'guard', 'ok', 'all'], description: 'open (default): not reviewed, or marked as needing a guardrail.' }, limit: LIMIT(30, 100) } },
  { name: 'guardrails', title: 'Guardrails', whole: true, pc: true, fresh: true, ask: 'Show me the guardrails you recommend for this agent and help me put them in place.', run: guardrailsText,
    about: 'Recommended guardrails for an agent, from what it did and best practice, each with the exact settings change and its file. KAUTION never edits settings: show the user the change, get a yes, make it yourself, then call this again to check it is in place.',
    input: { agent: { type: 'string', description: 'An agent by name, or "all". Defaults to the agent asking.' }, id: { type: 'string', description: 'One guardrail in full, by the id shown in the list.' } } },
  { name: 'audit_log', title: 'Audit log', whole: true, ask: 'What did my agents do in this project today?', run: auditText,
    about: 'What every coding agent did, newest first: requests, tool and connector calls, files changed and permission changes.',
    input: { project: PROJECT, agent: { type: 'string', description: 'Only this agent.' }, kind: { type: 'string', description: `One or more of ${KINDS.filter(k => k !== 'audit').join(', ')}, separated by commas. Reads through this connector (memory_read) are listed only when asked for.` }, query: { type: 'string', description: 'Only entries with this text.' }, range: RANGE('7d'), limit: LIMIT(50, 200) } },
  { name: 'token_usage', title: 'Token usage', whole: true, ask: 'Which project and agent used the most tokens this month?', run: usageText,
    about: 'Tokens used by agent, model and project, and how well each agent did: sessions done in one request, and failed steps.', input: { project: PROJECT, range: RANGE('30d') } },
  { name: 'inventory', title: 'Agents, connectors and skills', whole: true, pc: true, ask: 'Which connectors and skills do my other agents have that you don\'t?', run: inventoryText,
    about: 'The coding agents on this computer, and the MCP connectors and skills set up in each.',
    input: { kind: { type: 'string', enum: ['agents', 'connectors', 'skills'], description: 'Leave out for all three.' }, query: { type: 'string', description: 'Part of a name.' } } },
];

// One call: checks the switch, runs the tool, takes out what must not leave, keeps it to a size, and records the read.
export function runTool(db: Db, t: Tool, args: any, ask: Ask, a: Api): string {
  if (!readable(db).size && !allOn(db)) return OFF;
  if (t.pc && !allOn(db)) return PART;
  const out = scrub(db, t.run(db, args && typeof args === 'object' ? args : {}, ask, a));
  const text = out.length > MAX ? out.slice(0, out.lastIndexOf('\n', MAX)) + '\n\n(Cut short. Ask for one project, or fewer at a time, to see the rest.)' : out;
  if (t.whole) { const p = args?.project ? pick(db, args.project, ask.cwd) : null; log(db, p && 'project' in p ? p.project : null, ask.client, t.name, null, text); }
  return text;
}

function alertsText(db: Db, a: any, ask: Ask): string {
  const sc = about(db, a, ask); if ('text' in sc) return sc.text;
  const shut = restrictedIds(db), every = alerts(db).alerts.filter((x: any) => x.project ? sc.may.has(x.project) : !sc.one && !x.session_id && allOn(db)), isOpen = (x: any) => x.status === 'new' || x.status === 'real';
  const list = a.status === 'all' ? every : every.filter(isOpen), limit = many(a.limit, 30, 100);
  const STATUS: Record<string, string> = { new: 'not reviewed yet', real: 'the user confirmed it is real, not fixed yet', false: 'false alert', ignored: 'ignored by the user', fixed: 'fixed', muted: 'muted', noted: 'noted, nothing to do' };
  return [`${s(list.length, a.status === 'all' ? 'alert' : 'open alert')}${sc.one ? ` in ${redact(nameOf(db, sc.one))}` : allOn(db) ? ' across every project' : ' across the projects shared'}, most serious first.${list.length > limit ? ` The first ${limit} are shown.` : ''}`,
    ...list.slice(0, limit).map((x: any) => { const quiet = shut.has(x.session_id);
      return `\n- [${{ act: 'act now', check: 'check', noted: 'noted' }[x.level as string]}] ${x.title}${quiet && x.rule !== 'secret' ? '' : `: ${redact(x.detail)}`}\n  ${x.project ? `Project: ${redact(nameOf(db, x.project))}. ` : ''}Last seen ${day(x.last_at)}. Status: ${STATUS[x.status] ?? x.status}.\n  ${(quiet ? x.why : x.because ?? x.why) ?? ''}${quiet ? ' From a Restricted session, so nothing more about it is shared.' : x.session_id ? ` Session: ${x.session_id}` : ''}`; }),
    list.length ? '\nThe user reviews alerts in KAUTION, on the Triage page. You can\'t mark one as reviewed. For what would stop these next time, call guardrails.' : ''].join('\n').trimEnd();
}

function postureText(db: Db, _: any, __: Ask, a: Api): string {
  const p = a.posture(), MARK: Record<string, string> = { fail: 'Failed', warn: 'Needs a look', pass: 'Passed', optional: 'Optional, not set up' }, rank: Record<string, number> = { fail: 0, warn: 1, optional: 2, pass: 3 };
  const NEXT: Record<string, string> = { open_mode: 'guardrails', secrets: 'alerts', mcp_secrets: 'alerts', mcp_unknown: 'alerts', deny_rules: 'guardrails', config_open: 'guardrails', hooks: 'guardrails', outside: 'alerts' };
  const checks = [...p.checks].sort((x, y) => rank[x.status] - rank[y.status] || y.gain - x.gain);
  return [`Security score: ${p.score} of 100 (${band(p.score)[1]}), for every coding agent on this computer.`, '',
    ...checks.map(c => { const n = c.items.filter(i => i.verdict === 'new' || i.verdict === 'real').length;
      return `- ${MARK[c.status]}: ${c.title}${c.status === 'pass' || c.status === 'optional' ? '' : `. ${s(n, 'thing')} to look at${c.gain ? `, worth ${s(c.gain, 'point')}` : ''}${NEXT[c.id] ? `. See ${NEXT[c.id]}` : ''}`}`; })].join('\n');
}

const VERB = { read: 'read', write: 'changed', run: 'ran a command on' };
function accessText(db: Db, a: any, ask: Ask, api: Api): string {
  const sc = about(db, a, ask); if ('text' in sc) return sc.text;
  const by = a.agent ? agentOf(String(a.agent), agentsHere(db, api)) : null; if (a.agent && !by) return `No agent called "${a.agent}" was found on this computer.`;
  const want = ['pending', 'guard', 'ok', 'all'].includes(a.state) ? a.state : 'open', shut = restrictedIds(db), limit = many(a.limit, 30, 100);
  const list = accessItems(db).filter(i => i.project && sc.may.has(i.project) && (!by || i.agent === by) && (want === 'all' || (want === 'open' ? i.state !== 'ok' : i.state === want)));
  const STATE = { pending: 'not reviewed yet', guard: 'the user wants a guardrail for it', ok: 'the user said it was expected' }, KIND = { secret: 'Secret', exec: 'Config that runs code', steer: 'Instructions or memory' };
  return [`${s(list.length, 'access', 'accesses')} to secrets, config that runs code, or instructions${want === 'open' ? ', still open' : ''}. Not reviewed first, then secrets.${list.length > limit ? ` The first ${limit} are shown.` : ''}`,
    ...list.slice(0, limit).map(i => { const quiet = shut.has(i.session), no = [i.declined && `${i.declined} declined by the user`, i.blocked && `${i.blocked} blocked by a rule`].filter(Boolean).join(', ');
      return `\n- ${KIND[i.tier]}: ${who(i.agent)} ${VERB[i.action]} ${redact(i.matched)}${i.count > 1 ? `, ${i.count} times` : ''}${no ? ` (${no})` : ''}\n  Project: ${redact(nameOf(db, i.project!))}. Last ${day(i.last)}. ${STATE[i.state]}.${quiet ? ' From a Restricted session, so nothing more about it is shared.' : `${i.action === 'run' ? '' : ` File: ${redact(i.target)}.`} Session: ${i.session}`}`; }),
    list.length ? '\nThe user answers these in KAUTION, on the Access review page. You can\'t answer them. To stop one next time, call guardrails.' : ''].join('\n').trimEnd();
}

const HOW = `How to put one in place:
1. Show the user the change and the file it goes in, and get their yes. Never apply one on your own.
2. Add it to what the file already has. Keep every other setting, and add to a list that is already there instead of replacing it.
3. Call guardrails again: it should now be listed as in place. The agent may need a restart to use it.
KAUTION is read-only and never edits settings.`;
function guardrailsText(db: Db, a: any, ask: Ask, api: Api): string {
  const may = readable(db), g = api.guardrails((i: Item) => !i.project || may.has(i.project)), said = String(a.agent ?? '').trim(), every = /^(all|every|everything)$/i.test(said);
  const id = every ? null : agentOf(said || ask.client, g.agents.map(x => ({ id: x.agent, name: x.name }))), names = g.agents.map(x => x.name).join(', ') || 'none';
  if (!every && !id && said) return `No agent called "${said}" was found. Agents here: ${names}.`;
  const picked = id ? g.agents.filter(x => x.agent === id) : every ? g.agents : [];
  if (!picked.length) return `KAUTION can't tell which of its agents is asking ("${redact(ask.client)}"). Agents here: ${names}. Call guardrails again with one of them, or "all".`;
  const full = (x: Ranked) => `\n### ${x.title}\nid: ${x.id}. ${x.wanted ? 'The user asked for this in an access review.' : x.from === 'reviews' ? 'From what this agent did.' : 'Best practice.'}${x.because.length ? ` It ${x.because.map(b => redact(b)).join('; ')}.` : ''}\nWhy: ${x.why}\nWhere: ${x.where}${x.inPlace ? `\nAlready there: ${x.inPlace}` : ''}\n\`\`\`${x.lang === 'text' ? '' : x.lang}\n${redact(x.code)}\n\`\`\`\nBasis: ${g.practices[x.practice] ?? x.practice}. ${x.refs.map(r => g.refs[r]?.name).filter(Boolean).join('; ')}`;
  if (a.id) { const l = picked.flatMap(x => x.list.filter(r => r.id === a.id).map(r => `# ${x.name}\n${full(r)}`)); return l.length ? `${l.join('\n\n')}\n\n${HOW}` : `No guardrail has the id "${a.id}" for ${picked.map(x => x.name).join(', ')}.`; }
  return [...picked.map(x => { const add = x.list.filter(r => !r.inPlace), key = add.filter(r => r.key), rest = add.filter(r => !r.key), done = x.list.filter(r => r.inPlace);
    return [`# Guardrails for ${x.name}`, x.note ?? '', key.length ? `\n## Worth adding now${key.map(r => '\n' + full(r)).join('')}` : '\nNothing pressing to add.',
      rest.length ? `\n## Also possible (pass the id to see one in full)\n${rest.map(r => `- ${r.title} (id: ${r.id})`).join('\n')}` : '', done.length ? `\n## Already in place\n${done.map(r => `- ${r.title}: ${r.inPlace}`).join('\n')}` : ''].filter(Boolean).join('\n'); }), HOW].join('\n\n');
}

function auditText(db: Db, a: any, ask: Ask, api: Api): string {
  const sc = about(db, a, ask); if ('text' in sc) return sc.text;
  const by = a.agent ? agentOf(String(a.agent), agentsHere(db, api)) : null; if (a.agent && !by) return `No agent called "${a.agent}" was found on this computer.`;
  const may = KINDS.filter(k => k !== 'audit'), kinds = String(a.kind ?? '').split(',').map(k => k.trim()).filter(Boolean), bad = kinds.filter(k => !may.includes(k));
  if (bad.length) return `Unknown kind: ${bad.join(', ')}. Use ${may.join(', ')}.`;
  const [r, when] = rangeFrom(a.range, '7d'), shut = restrictedIds(db), limit = many(a.limit, 50, 200);
  // read well past the limit: what can't be shared is taken out after
  const l = auditLog(db, { ...r, agent: by ?? undefined, project: sc.one ?? undefined, kind: (kinds.length ? kinds : may.filter(k => k !== 'memory_read')).join(','), q: a.query ? String(a.query) : undefined, limit: 5000 });
  const ok = l.entries.filter(e => (e.project ? sc.may.has(e.project) : e.kind === 'memory_read') && !(e.session && shut.has(e.session)));
  return [NOTE, `${ok.length > limit ? `The newest ${limit} of ${l.more ? 'more than ' : ''}${ok.length}` : s(ok.length, 'entry', 'entries')} from ${when}. Restricted sessions are left out, and so is what the user did in KAUTION itself.`, '',
    ...ok.slice(0, limit).map(e => `- ${day(e.ts)} ${e.kind === 'memory_read' ? redact(e.who) : who(e.who)}${e.project ? ` in ${redact(nameOf(db, e.project))}` : ''}: ${redact(e.what)}${e.detail ? `: ${redact(e.detail).replace(/\s+/g, ' ').slice(0, 200)}` : ''}`)].join('\n');
}

function usageText(db: Db, a: any, ask: Ask): string {
  const sc = about(db, a, ask); if ('text' in sc) return sc.text;
  const [r, when] = rangeFrom(a.range, '30d'), at = { ...r, project: sc.one ?? undefined, projects: allOn(db) ? undefined : [...sc.may] }, u = usage(db, at), e = evals(db, at), pct = (n: number) => `${Math.round(n * 100)}%`;
  if (!u.total.tokens) return `No tokens recorded for ${when}.`;
  const line = (n: string, b: any) => `- ${n}: ${num(b.tokens)} tokens, ${s(b.sessions, 'session')}${b.estimated ? ` (${num(b.estimated)} estimated)` : ''}`;
  const mine = u.byProject.filter(b => sc.may.has(b.key)), left = u.byProject.filter(b => !sc.may.has(b.key)).reduce((n, b) => n + b.tokens, 0);
  return [`${num(u.total.tokens)} tokens in ${s(u.total.sessions, 'session')}, ${when}${sc.one ? `, in ${redact(nameOf(db, sc.one))}` : ''}. ${pct(u.total.cacheHit)} of what was read came from the cache.`,
    '\nBy agent', ...u.byAgent.map(b => line(who(b.key), b)), '\nBy model', ...u.byModel.slice(0, 10).map(b => line(b.key, b)),
    ...(sc.one ? [] : ['\nBy project', ...mine.slice(0, 20).map(b => line(redact(nameOf(db, b.key)), b)), ...(left ? [`- Not shared, or no project: ${num(left)} tokens`] : [])]),
    ...(() => { const t = e.all.tests, known = t.passed + t.failed, l = e.all.lines, f = e.all.files, v = e.all.rated, none = t.untested + t.unrecorded; return !known && !none ? [] : ['\nDid the work hold up',
      `- Last test or build after the last change: ${known ? `passed in ${t.passed} of ${s(known, 'session')} with a result` : 'no result recorded'}; ${t.untested} not tested, ${t.unrecorded} with no result recorded`,
      ...(l.added ? [`- Lines still in the files: ${pct(l.kept / l.added)} of ${num(l.added)}`] : []), ...(f.all ? [`- Files a later request had done again within a day: ${f.redone} of ${f.all}`] : []), ...(v.all ? [`- The user rated ${v.good} of ${v.all} good`] : [])]; })(),
    '\nHow it went', ...e.byAgent.map(x => `- ${who(x.key)}: ${pct(x.oneShot)} of ${s(x.sessions, 'session')} done in one request with no failed step, ${pct(x.failRate)} of steps failed`)].join('\n');
}

function inventoryText(db: Db, a: any, _: Ask, api: Api): string {
  const may = readable(db), q = String(a.query ?? '').trim().toLowerCase(), fits = (...t: (string | null | undefined)[]) => !q || t.join(' ').toLowerCase().includes(q), want = (k: string) => !a.kind || a.kind === k, out: string[] = [];
  const at = (scope: string) => scope === 'global' ? 'every project' : redact(nameOf(db, scope)), known = new Set((db.prepare('SELECT path FROM projects').all() as any[]).map(r => r.path)), ok = (scope: string) => scope === 'global' || may.has(scope) || !known.has(scope);
  if (want('agents')) { const n = new Map((db.prepare('SELECT agent, count(*) n FROM sessions GROUP BY agent').all() as any[]).map(r => [r.agent, r.n])), l = agentsHere(db, api).filter(f => fits(f.name, f.id));
    out.push(`## Agents (${l.length})`, ...l.map(f => `- ${f.name}: ${n.get(f.id) ? s(n.get(f.id), 'session') : 'no sessions recorded'}`)); }
  if (want('connectors')) {
    const l = api.mcp().map(c => ({ ...c, places: c.places.filter(p => ok(p.scope)) })).filter(c => c.places.length && fits(c.name, c.source));
    out.push(`${out.length ? '\n' : ''}## MCP connectors (${l.length})`, ...l.slice(0, 80).map(c => `- ${c.name}: used by ${[...new Set(c.readBy ?? [c.agent])].map(x => who(x)).join(', ')}; in ${[...new Set(c.places.map(p => at(p.scope)))].slice(0, 5).join(', ')}; ${s(c.calls, 'call')}${c.risk.length ? `; to check: ${c.risk.join(', ')}` : ''}`));
  }
  if (want('skills')) { const l = api.skills().filter(k => ok(k.scope) && fits(k.name, k.description)).sort((x, y) => y.uses - x.uses);
    out.push(`${out.length ? '\n' : ''}## Skills (${l.length}${l.length > 80 ? ', the 80 most used shown' : ''})`, ...l.slice(0, 80).map(k => `- ${k.name}: ${(k.readBy.length ? k.readBy : [k.agent]).map(x => who(x)).join(', ')}; ${at(k.scope)}${k.uses ? `; used ${k.uses} times` : ''}${q ? `. ${redact(k.description).slice(0, 200)}` : ''}`)); }
  return out.join('\n');
}

