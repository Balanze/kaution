// `kaution audit`: what agents did, as a timeline, live, added up, or saved to a file; what you did in KAUTION itself; and
// whether any record was changed outside it (chain.ts).
import { createHash } from 'node:crypto';
import { closeSync, openSync, unlinkSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { accessItems } from '../access.ts';
import { entries, KINDS, logAction, toCsv, toJsonl, type AuditFilter, type Entry } from '../auditlog.ts';
import { accept, fingerprint, seal, SOURCE_NAMES, verify } from '../chain.ts';
import { OPEN } from '../story.ts';
import { clean, fit, paint, stamp, type Cell, type Tint } from '../term.ts';
import { agentName, AGENT, code, DATES, filters, findSession, gate, HELD, head, JSON_OPT, LIMIT, limit, nameOf, out, PROJECT, s, shortPath, show, Stop, sure, tip, type Command, type Ctx } from './kit.ts';

const WORDS: Record<string, string[]> = { prompt: ['prompt'], command: ['tool'], tool: ['tool'], file: ['file'], mcp: ['mcp'], permission: ['mode'], decision: ['decision'], instructions: ['memory_update'], read: ['memory_read'] };
const AGENTS_DID = KINDS.filter(k => k !== 'audit' && k !== 'memory_read');

// Why an entry is worth a look: what Access review says of it, or that the session stopped asking
function risks(c: Ctx): (e: Entry) => string | null {
  const why = new Map<string, string>(), tier: Record<string, string> = { secret: 'secret', exec: 'runs code', steer: 'instructions' };
  for (const i of accessItems(c.db)) for (const id of i.ids) why.set(id.replace(/#\d+$/, ''), tier[i.tier] ?? i.tier);
  for (const e of c.db.prepare("SELECT uuid, tool FROM events WHERE kind='mode'").all() as any[]) if (OPEN.test(e.tool ?? '')) why.set(e.uuid, 'no asking');
  return e => why.get(e.id.slice(e.id.indexOf(':') + 1).replace(/#\d+$/, '')) ?? null;
}
const said = (e: Entry): string => e.run ? e.failed ? 'ran (failed)' : 'ran' : e.kind === 'mcp' ? e.what.replace(/^mcp__/, '').replace(/__/g, '.') : e.kind === 'mode' ? 'permission' : e.kind === 'audit' || e.kind === 'memory_read' ? e.what : e.what[0].toLowerCase() + e.what.slice(1);
const about = (e: Entry) => e.detail && !e.run && e.kind !== 'prompt' && /^([a-z]:[\\/]|[\\/])/i.test(e.detail) ? shortPath(e.detail, e.project) : e.detail;

function filterOf(c: Ctx, usual: string, session?: string): { f: AuditFilter; words: string; risk: (e: Entry) => string | null } {
  const r = filters(c, usual), kinds = c.flags.kind ? String(c.flags.kind).split(',').map(k => k.trim()) : null, bad = kinds?.find(k => !WORDS[k]);
  if (bad) throw new Stop(`"${bad}" is not a kind. Use one or more of ${Object.keys(WORDS).join(', ')}, separated by commas.`);
  // an edit is recorded as the step and as the file it changed: one line is enough, unless you ask for steps
  const file = c.db.prepare('SELECT 1 FROM file_changes WHERE uuid=?'), twice = (e: Entry) => !kinds?.includes('tool') && e.kind === 'tool' && !e.run && !e.failed && !!file.get(e.id.slice(7));
  const onlyRun = !!kinds?.includes('command') && !kinds.includes('tool'), risk = risks(c), f = c.flags, sid = session ?? (f.session ? findSession(c.db, f.session) : undefined);
  return { risk, words: r.said, f: { from: r.from, to: r.to, project: r.project, agent: r.agent, session: sid, kind: (kinds ? [...new Set(kinds.flatMap(k => WORDS[k]))] : AGENTS_DID).join(','), files: f.file, commands: f.command, failed: !!f.failed,
    only: (e: Entry) => (!onlyRun || !!e.run || e.kind !== 'tool' && (e.kind !== 'mcp' || kinds!.includes('mcp'))) && (!f.risky || !!risk(e)) && (!!f.export || !twice(e)) } };
}
const tint = (e: Entry): Tint | undefined => e.failed ? 'red' : undefined;
const row = (c: Ctx, e: Entry, risk: string | null, ok: boolean): Cell[] => [stamp(e.ts), e.kind === 'memory_read' || e.kind === 'audit' ? e.who : agentName(e.who), nameOf(c.db, e.project), { v: said(e), c: tint(e) }, ok ? about(e) : HELD, risk && { v: risk, c: risk === 'secret' ? 'red' : 'yellow' }];
const COLS = [{ h: 'When' }, { h: 'Agent' }, { h: 'Project', drop: 2 }, { h: 'Did', grow: true }, { h: 'What', grow: true }, { h: 'Look at', drop: 1 }];
const plain = (e: Entry, risk: string | null, ok: boolean) => ({ time: new Date(e.ts).toISOString(), id: e.id, kind: e.run ? 'command' : e.kind, agent: e.who, session: e.session, project: e.project, what: e.what, detail: ok ? e.detail : HELD, failed: e.failed, risk, ...(e.diff !== undefined ? { diff: ok ? e.diff : HELD } : {}) });

function timeline(c: Ctx, session?: string) {
  const n = limit(c.flags, session ? 1000 : 50), { f, words, risk } = filterOf(c, session ? 'all' : '24h', session), g = gate(c), got: Entry[] = []; let more = false;
  for (const e of entries(c.db, { ...f, diff: !!c.flags.diff, order: session ? 'asc' : 'desc' })) { if (got.length === n) { more = true; break; } got.push(e); }
  if (!session) got.reverse(); // the newest at the bottom, next to where you type
  const list = got.map(e => ({ e, risk: risk(e), ok: g.ok(e.project, e.session) }));
  out(c, { from: f.from ?? null, to: f.to ?? null, more, entries: list.map(x => plain(x.e, x.risk, x.ok)) }, () => {
    head(c, session ? `Audit of session ${code(session)}` : 'Audit', session ? '' : words);
    if (c.flags.diff && c.t.tty) for (const x of list) { print(c, x.e, x.risk, x.ok); if (x.e.diff && x.ok) for (const l of x.e.diff.split('\n').slice(0, 60)) c.t.write(`    ${paint(c.t, fit(clean(l), c.t.width - 5), l[0] === '+' ? 'green' : l[0] === '-' ? 'red' : 'dim')}\n`); }
    else show(c, COLS, list.map(x => row(c, x.e, x.risk, x.ok)), `Nothing recorded${session ? ' in that session' : `, ${words}`}${c.flags.since || session ? '' : '. Look further back with --since 7d'}.`);
    if (more) tip(c, `Only the ${session ? 'first' : 'newest'} ${n} are shown. For more: --limit, or --export csv for all of them.`);
    tip(c, 'Built from the agents\' own logs: what an agent did not log is not here.');
  });
  g.say();
}
// One entry on one line, for the live view and for changes shown in full
function print(c: Ctx, e: Entry, risk: string | null, ok: boolean) {
  const t = c.t, [, who, project, did, what] = row(c, e, risk, ok).map(x => clean(x && typeof x === 'object' ? x.v : x));
  if (!t.tty) return t.write([new Date(e.ts).toISOString(), who, project, did, what, risk ?? ''].join('\t') + '\n');
  const time = new Date(e.ts).toTimeString().slice(0, 8), start = `${time}  ${fit(who, 14).padEnd(14)}  ${fit(project, 16).padEnd(16)}  `, end = risk ? `  ! ${risk}` : '', room = Math.max(10, t.width - start.length - end.length - did.length - 3);
  t.write(`${paint(t, start, 'dim')}${paint(t, did, tint(e) ?? 'bold')}  ${fit(what, room)}${paint(t, end, risk === 'secret' ? 'red' : 'yellow')}\n`);
}

// New entries as they are recorded. Agents write their logs with a delay, so a little of the past is looked at again each time.
async function follow(c: Ctx) {
  if (c.flags.json) throw new Stop('--follow prints lines, not JSON. Piped, they are separated by tabs.');
  const start = Date.now(), seen = new Set<string>(), stop = new AbortController(); process.once('SIGINT', () => stop.abort()); process.once('SIGTERM', () => stop.abort());
  const look = (first: boolean) => {
    const { f, risk } = filterOf(c, 'all'), g = gate(c);
    for (const e of entries(c.db, { ...f, from: Math.max(f.from ?? 0, start - 600_000), order: 'asc' })) { if (seen.has(e.id)) continue; seen.add(e.id); if (!first) print(c, e, risk(e), g.ok(e.project, e.session)); }
  };
  look(true); c.t.note('Watching every agent. Ctrl+C stops.');
  while (!stop.signal.aborted) {
    await new Promise<void>(r => { const t = setTimeout(done, 2000); function done() { clearTimeout(t); stop.signal.removeEventListener('abort', done); r(); } stop.signal.addEventListener('abort', done); });
    if (!stop.signal.aborted) { c.scan(); look(false); }
  }
}

function summary(c: Ctx) {
  const { f, words, risk } = filterOf(c, '7d'), by = new Map<string, any>();
  for (const e of entries(c.db, { ...f, order: 'asc' })) {
    const a = by.get(e.who) ?? by.set(e.who, { agent: e.who, sessions: new Set(), requests: 0, commands: 0, files: new Set(), connectorCalls: 0, failed: 0, withoutAsking: new Set(), secrets: 0 }).get(e.who), r = risk(e);
    if (e.session) a.sessions.add(e.session); if (e.kind === 'prompt') a.requests++; if (e.run) a.commands++; if (e.kind === 'file' && e.detail) a.files.add(e.detail); if (e.kind === 'mcp') a.connectorCalls++; if (e.failed) a.failed++;
    if (r === 'no asking') a.withoutAsking.add(e.session); if (r === 'secret') a.secrets++;
  }
  const list = [...by.values()].map(a => ({ ...a, sessions: a.sessions.size, files: a.files.size, withoutAsking: a.withoutAsking.size })).sort((x, y) => y.sessions - x.sessions);
  out(c, { from: f.from ?? null, to: f.to ?? null, agents: list }, () => {
    head(c, 'What agents did', words); const red = (n: number, k: Tint = 'red'): Cell => n ? { v: n, c: k } : 0;
    show(c, [{ h: 'Agent', grow: true }, { h: 'Sessions', right: true }, { h: 'Requests', right: true, drop: 3 }, { h: 'Commands', right: true }, { h: 'Files', right: true }, { h: 'MCP calls', right: true, drop: 2 }, { h: 'Failed', right: true, drop: 1 }, { h: 'No asking', right: true }, { h: 'Secrets', right: true }],
      list.map(a => [agentName(a.agent), a.sessions, a.requests, a.commands, a.files, a.connectorCalls, red(a.failed, 'yellow'), red(a.withoutAsking, 'yellow'), red(a.secrets)]), `Nothing recorded, ${words}.`);
    tip(c, 'No asking: sessions that ran without your approval. Secrets: steps that touched a secret file. List them with --risky.');
  });
}

function exportAll(c: Ctx, format: string) {
  const { f, words } = filterOf(c, 'all'), g = gate(c), named = c.flags.output as string | undefined, day = new Date().toISOString().slice(0, 10);
  const file = named ? resolve(named) : c.t.tty ? resolve(`kaution-audit-${day}.${format}`) : null, hash = createHash('sha256'); let fd: number | null = null, n = 0;
  if (file) try { fd = openSync(file, c.flags.force ? 'w' : 'wx', 0o600); } catch (e: any) { throw new Stop(e.code === 'EEXIST' ? `${file} is already there. Choose another name with -o, or replace it with --force.` : `Can't write ${file}: ${e.message}`); }
  const write = (x: string) => { if (!x) return; hash.update(x); if (fd !== null) writeSync(fd, x); else c.t.write(x); }, body = (l: Entry[]) => format === 'csv' ? toCsv(l).slice(toCsv([]).length) : toJsonl(l);
  try {
    if (format === 'csv') write(toCsv([]));
    let page: Entry[] = [];
    for (const e of entries(c.db, { ...f, kind: c.flags.kind ? f.kind : KINDS.join(','), order: 'asc' })) { page.push(e.kind === 'audit' ? e : g.ok(e.project, e.session) ? e : { ...e, detail: HELD, run: null }); n++; if (page.length === 1000) { write(body(page)); page = []; } }
    write(body(page));
  } catch (e) { if (fd !== null) { closeSync(fd); fd = null; unlinkSync(file!); } throw e; } finally { if (fd !== null) closeSync(fd); }
  const sha = hash.digest('hex'); seal(c.db); const chain = fingerprint(c.db);
  logAction(c.db, 'Exported the audit log', format, { entries: n, sha256: sha, chain });
  c.t.note(`${s(n, 'entry', 'entries')}, ${words}${file ? `, saved to ${file}` : ''}`); c.t.note(`File fingerprint (SHA-256): ${sha}`); c.t.note(`Audit chain fingerprint:    ${chain}`);
  c.t.note('Keep both somewhere else, such as with the person who reviews the file. They show later that nothing was changed.'); g.say();
}

function self(c: Ctx) {
  const { f, words } = filterOf(c, 'all'), n = limit(c.flags, 50), got: Entry[] = [];
  for (const e of entries(c.db, { from: f.from, to: f.to, kind: 'audit', order: 'desc' })) { if (got.length === n) break; got.push(e); } got.reverse();
  out(c, { entries: got.map(e => ({ time: new Date(e.ts).toISOString(), who: e.who, what: e.what, detail: e.detail })) }, () => { head(c, 'What was done in Kaution itself', words);
    show(c, [{ h: 'When' }, { h: 'Who', drop: 1 }, { h: 'Did' }, { h: 'What', grow: true }], got.map(e => [stamp(e.ts), e.who, e.what, e.detail]), 'Nothing yet: no review, label, name, sharing choice or export.'); });
}

async function check(c: Ctx) {
  let v; try { v = verify(c.db, c.flags.against); } catch (e: any) { if (/not a fingerprint/.test(e.message)) throw new Stop(e.message); throw e; }
  if (c.flags.accept) {
    if (v.broken !== null) throw new Stop(`The chain itself is broken at link ${v.broken}. That can't be accepted: someone changed or removed links in it.`);
    if (!v.troubles.length) throw new Stop('There is nothing to accept: no record was changed outside Kaution.');
    if (!await sure(c, `${s(v.troubles.length, 'record')} will be taken as they are now. That you accepted them stays in the chain.`, 'Accept them?')) return c.t.write('Nothing changed.\n');
    accept(c.db, v.troubles); logAction(c.db, 'Accepted records changed outside KAUTION', s(v.troubles.length, 'record')); v = verify(c.db);
  }
  const n = (w: string) => v.troubles.filter(x => x.what === w).length;
  out(c, { ...v, troubles: v.troubles.slice(0, 1000), since: v.since && new Date(v.since).toISOString() }, () => {
    const t = c.t; head(c, 'Audit chain');
    t.write(v.ok ? `${paint(t, 'Intact', 'green')}: ${s(v.records, 'record')} match ${s(v.links, 'link')}. No record was changed outside Kaution since ${stamp(v.since)}.\n` : `${paint(t, 'NOT INTACT', 'red')}\n`);
    if (v.broken !== null) t.write(`The chain is broken at link ${v.broken}: links were changed or removed.\n`);
    if (v.against === 'missing') t.write('The fingerprint you gave is not in this chain: the chain was rebuilt, cut short, or is another one.\n');
    if (v.troubles.length) {
      t.write(`${['changed', 'removed', 'added'].filter(n).map(w => `${n(w)} ${w}`).join(', ')} outside Kaution:\n`);
      show(c, [{ h: 'What happened' }, { h: 'Record' }, { h: 'Id', grow: true }], v.troubles.slice(0, 20).map(x => [{ v: x.what, c: 'red' }, SOURCE_NAMES[x.source] ?? x.source, x.record]), '');
      if (v.troubles.length > 20) tip(c, `and ${v.troubles.length - 20} more: --json`);
      tip(c, 'An older version of Kaution still running does this too: stop it, then run this again. If you know why it happened, --accept takes the records as they are now.');
    }
    if (v.against === 'found') t.write('The fingerprint you gave is in the chain: everything up to it is as it was then.\n');
    t.write(`Fingerprint: ${v.fingerprint}\n`);
    tip(c, `Keep the fingerprint somewhere else, and check it later with --against. Without that, a chain rebuilt whole is not noticed. Records from before ${stamp(v.since)} are protected from that day on, and what an agent never logged can't be known.`);
  });
  if (!v.ok) process.exitCode = 1;
}

export default [
  { name: 'audit', group: 'AUDIT', lines: [['audit [session]', 'Timeline of what agents did'], ['audit --follow', 'Watch activity live'], ['audit --summary', 'Totals of what each agent did'], ['audit --export <csv|jsonl>', 'Save the audit log to a file'], ['audit self', 'What was changed in Kaution itself'], ['audit verify', 'Check that no record was changed outside Kaution']],
    more: 'The timeline shows the last 24 hours unless you say otherwise; --summary shows 7 days, and an export everything. Built from the agents\' own logs: what an agent did not log is not shown. Sensitive values are always masked.',
    opts: { follow: { about: 'Keep watching and print new activity as it happens', short: 'f' }, summary: { about: 'Totals for each agent' }, ...PROJECT, ...AGENT, session: { value: 'id', about: 'Only this session' }, kind: { value: 'kinds', about: `One or more of ${Object.keys(WORDS).join(', ')}` },
      file: { value: 'pattern', about: 'Only steps on files like this: "src/**", "*.env"' }, command: { value: 'pattern', about: 'Only commands like this: "npm *", or any part of one' }, failed: { about: 'Only steps that failed' }, risky: { about: 'Only steps that touched secrets, instructions or config that runs code, or stopped asking' }, ...DATES, ...LIMIT,
      diff: { about: 'Show the lines changed in each file' }, export: { value: 'format', about: 'Save everything that fits to a file', of: ['csv', 'jsonl'] }, output: { value: 'file', about: 'Where to save the export', short: 'o' }, force: { about: 'Replace that file if it is there' },
      against: { value: 'fingerprint', about: 'With verify: check that a fingerprint you kept is still in the chain' }, accept: { about: 'With verify: take records changed outside Kaution as they are now' }, ...JSON_OPT },
    examples: ['kaution audit', 'kaution audit --project shop-api --since 7d --risky', 'kaution audit --command "git push*" --since 30d', 'kaution audit 3fa9c1b --diff', 'kaution audit --follow', 'kaution audit --export csv --since month -o december.csv', 'kaution audit verify'],
    exit: '0 fine, 1 "audit verify" found a problem, 2 something was typed wrong or failed.',
    run(c) {
      const [a] = c.args; if (c.args.length > 1) throw new Stop('One session at a time. See: kaution help audit');
      if (a !== 'verify' && (c.flags.against || c.flags.accept)) throw new Stop('--against and --accept go with: kaution audit verify');
      if (!c.flags.export && (c.flags.output || c.flags.force)) throw new Stop('-o and --force go with --export csv or --export jsonl.');
      if (a === 'verify') return check(c); if (a === 'self') return self(c);
      if (a) c.flags.session = a;
      if (c.flags.export) return exportAll(c, c.flags.export); if (c.flags.follow) return follow(c); if (c.flags.summary) return summary(c);
      return timeline(c, c.flags.session ? findSession(c.db, c.flags.session) : undefined);
    } },
] satisfies Command[] as Command[];
