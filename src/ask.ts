// Questions about your agents, answered from the local database by rules: no model is asked and nothing leaves here.
// A question is matched to one of a few kinds of answer, with the time, agent and project it names as filters.
import type { Db } from './db.ts';
import { type Range } from './filters.ts';
import { usage } from './usage.ts';
import { evals } from './evals.ts';
import { search } from './search.ts';
import { AGENTS as AGENT_NAMES } from '../web/ui.js';
import { baseName } from './paths.ts';

export const SUGGESTED = ['Tokens by model this month', 'Which sessions ran without asking?', 'Top MCP connectors this week', 'Busiest day in the last 30 days',
  'Tokens by agent this month', 'Which agent fails the most steps?', 'Which agent’s work passes its tests?', 'Secrets seen this month', 'Sessions in the last 7 days'];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// "May" and "march" are also everyday words: a month only after a word like "in", beside a day or a year, or at the end
const WORDS = new Set(['march', 'may']);
function named(month: string, question: string): boolean {
  const name = `${month.slice(0, 3)}(?:${month.slice(3)})?`;
  if (!WORDS.has(month)) return new RegExp(`\\b${name}\\b`).test(question);
  return new RegExp(`\\b(?:in|during|for|of|from|since|until|by|last|early|late|mid|\\d{1,4})\\s+${name}\\b|\\b${name}\\s+(?:\\d|(?:this|last) year)|\\b${name}\\W*$`).test(question);
}
const dayName = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
// The days an answer is about, for its title: "(1 May 2026 to 31 May 2026)". The end of a range is the first moment after it
export function spanOf({ from, to }: Range): string {
  if (!from && !to) return ' (all time)';
  if (!from) return ` (until ${dayName(to! - 1)})`;
  if (!to) return ` (since ${dayName(from)})`;
  const first = dayName(from), last = dayName(to - 1);
  return first === last ? ` (${first})` : ` (${first} to ${last})`;
}
// "today", "yesterday", "this week", "last 7 days", "this month", "last month", "in March", "2026"
export function whenOf(q: string, now = Date.now()): Range {
  const s = new Date(new Date(now).setHours(0, 0, 0, 0)), D = 86_400_000, t = q.toLowerCase();
  let m: RegExpExecArray | null;
  if (/\btoday\b/.test(t)) return { from: +s };
  if (/\byesterday\b/.test(t)) return { from: +s - D, to: +s };
  if ((m = /\b(?:last|past)\s+(\d+)\s+days?\b/.exec(t))) return { from: +s - (Number(m[1]) - 1) * D };
  if (/\bthis week\b/.test(t)) return { from: +s - ((s.getDay() + 6) % 7) * D };
  if (/\blast week\b/.test(t)) { const mon = +s - ((s.getDay() + 6) % 7) * D; return { from: mon - 7 * D, to: mon }; }
  if (/\bthis month\b/.test(t)) return { from: +new Date(s.getFullYear(), s.getMonth(), 1) };
  if (/\blast month\b/.test(t)) return { from: +new Date(s.getFullYear(), s.getMonth() - 1, 1), to: +new Date(s.getFullYear(), s.getMonth(), 1) };
  const mi = MONTHS.findIndex(x => named(x, t));
  if (mi >= 0) { const y = /\b(20\d\d)\b/.exec(t)?.[1]; const yr = y ? Number(y) : mi > s.getMonth() ? s.getFullYear() - 1 : s.getFullYear(); return { from: +new Date(yr, mi, 1), to: +new Date(yr, mi + 1, 1) }; }
  if ((m = /\b(20\d\d)\b/.exec(t))) return { from: +new Date(Number(m[1]), 0, 1), to: +new Date(Number(m[1]) + 1, 0, 1) };
  if (/\bthis year\b/.test(t)) return { from: +new Date(s.getFullYear(), 0, 1) };
  return {};
}

export type Answer = { question: string; title: string; text: string; columns?: string[]; rows?: (string | number | null)[][]; chart?: 'bar' | 'line'; links?: { label: string; href: string }[]; suggested?: string[] };

export function ask(db: Db, question: string, base: Range = {}, now = Date.now()): Answer {
  const q = question.trim().slice(0, 300), t = q.toLowerCase(), when = whenOf(q, now);
  const agent = Object.entries(AGENT_NAMES).find(([id, n]) => new RegExp(`\\b(${id}|${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\b`).test(t))?.[0];
  const projects = (db.prepare('SELECT path FROM projects').all() as any[]).map(r => r.path as string);
  const project = projects.find(p => t.includes(baseName(p).toLowerCase()) && baseName(p).length > 2);
  const r: Range = { ...base, ...when, ...(agent ? { agent } : {}), ...(project ? { project } : {}) };
  const span = spanOf(r);
  const nf = (x: number) => x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(Math.round(x));
  const done = (a: Omit<Answer, 'question' | 'suggested'>): Answer => ({ question: q, ...a, suggested: SUGGESTED.filter(s => s.toLowerCase() !== t).slice(0, 4) });
  const clause = (alias = 's', ts = `${alias}.started`) => { const w: string[] = [], a: any[] = []; if (r.from) { w.push(`${ts}>=?`); a.push(r.from); } if (r.to) { w.push(`${ts}<?`); a.push(r.to); } if (r.agent) { w.push(`${alias}.agent=?`); a.push(r.agent); } if (r.project) { w.push(`${alias}.project_path=?`); a.push(r.project); } return [w.length ? ' AND ' + w.join(' AND ') : '', a] as const; };

  if (/\b(tokens?|usage|used)\b/.test(t)) {
    const u = usage(db, r, now), by = /agent/.test(t) ? u.byAgent : /project/.test(t) ? u.byProject : /day|daily/.test(t) ? null : u.byModel;
    if (!by) return done({ title: `Tokens by day${span}`, text: `${nf(u.total.tokens)} tokens over ${u.activeDays} active days.`, columns: ['Day', 'Tokens'], rows: u.days.map(d => [d.day, d.tokens]), chart: 'line', links: [{ label: 'Token usage', href: '#/usage' }] });
    return done({ title: `Tokens by ${by === u.byAgent ? 'agent' : by === u.byProject ? 'project' : 'model'}${span}`, text: `${nf(u.total.tokens)} tokens in all; ${Math.round(u.total.cacheHit * 100)}% re-read from cache.`,
      columns: ['', 'Tokens', 'Sessions'], rows: by.slice(0, 15).map(x => [AGENT_NAMES[x.key] ?? (by === u.byProject ? baseName(x.key) : x.key), x.tokens, x.sessions]), chart: 'bar', links: [{ label: 'Token usage', href: '#/usage' }] });
  }
  if (/without asking|auto.?approve|bypass|yolo|no.?asking|permission/.test(t)) {
    const [w, a] = clause();
    const rows = (db.prepare(`SELECT s.id, s.agent, s.project_path, coalesce(s.title, s.first_prompt) title, s.ai_title, e.target, e.ts FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='mode' AND (e.tool LIKE 'bypassPermissions%' OR e.tool LIKE 'never|danger-full-access%')${w} ORDER BY e.ts DESC LIMIT 50`).all(...a) as any[]);
    return done({ title: `Sessions that ran without asking${span}`, text: rows.length ? `${rows.length} switch${rows.length > 1 ? 'es' : ''} to a setting where tools run without your approval.` : 'None found.',
      columns: ['When', 'Agent', 'Project', 'Session'], rows: rows.map(x => [new Date(x.ts).toISOString().slice(0, 16).replace('T', ' '), AGENT_NAMES[x.agent] ?? x.agent, baseName(x.project_path ?? ''), x.ai_title ?? x.title ?? x.id]),
      links: rows.slice(0, 5).map(x => ({ label: x.ai_title ?? x.title ?? 'session', href: `#/s/${encodeURIComponent(x.id)}` })) });
  }
  if (/\bmcp\b|connector|server/.test(t)) {
    const [w, a] = clause('s', 'e.ts');
    const rows = (db.prepare(`SELECT CASE WHEN e.tool LIKE 'mcp\\_\\_%' ESCAPE '\\' THEN substr(e.tool, 6, instr(substr(e.tool, 6), '__') - 1) ELSE substr(e.tool, 1, instr(e.tool, '__') - 1) END server, count(*) n, count(DISTINCT s.id) sessions, max(e.ts) last
      FROM events e JOIN sessions s ON s.id=e.session_id WHERE e.kind='tool' AND e.tool LIKE '%\\_\\_%' ESCAPE '\\'${w} GROUP BY 1 ORDER BY n DESC LIMIT 20`).all(...a) as any[]).filter(x => x.server);
    return done({ title: `MCP connectors by calls${span}`, text: rows.length ? `${rows.length} connector${rows.length > 1 ? 's' : ''} called.` : 'No MCP calls recorded.', columns: ['Connector', 'Calls', 'Sessions'], rows: rows.map(x => [x.server, x.n, x.sessions]), chart: 'bar', links: [{ label: 'MCP connectors', href: '#/mcp' }] });
  }
  if (/busiest|most active|which day/.test(t)) {
    const u = usage(db, r, now), top = [...u.days].sort((a, b) => b.tokens - a.tokens).slice(0, 10);
    return done({ title: `Busiest days${span}`, text: top[0] ? `${top[0].day} used the most: ${nf(top[0].tokens)} tokens in ${top[0].sessions} sessions.` : 'No activity recorded.', columns: ['Day', 'Tokens', 'Sessions'], rows: top.map(d => [d.day, d.tokens, d.sessions]), chart: 'bar' });
  }
  if (/quality|hold up|tests? pass|pass(ed|es)? (its |the |their )?(last )?(tests?|builds?)|untested|still there|redone|best agent|best model/.test(t)) {
    const e = evals(db, r, now), by = /model/.test(t) ? e.byModel : /project/.test(t) ? e.byProject : e.byAgent, p = (a: number, b: number) => b ? Math.round(a / b * 100) : null, n = e.all.tests, known = n.passed + n.failed;
    return done({ title: `Did the work hold up?${span}`, text: known ? `${n.passed} of ${known} sessions with a result passed their last test or build. ${n.untested} were not tested after their last change.` : 'No test or build results recorded.',
      columns: ['', 'Passed last test %', 'With a result', 'Lines still there %', 'Files redone %'], rows: by.slice(0, 12).map(x => [AGENT_NAMES[x.key] ?? (by === e.byProject ? baseName(x.key) : x.key), p(x.tests.passed, x.tests.passed + x.tests.failed), x.tests.passed + x.tests.failed, p(x.lines.kept, x.lines.added), p(x.files.redone, x.files.all)]), links: [{ label: 'Performance', href: '#/evals' }] });
  }
  if (/fail|error|broke|retr/.test(t)) {
    const e = evals(db, r), by = /model/.test(t) ? e.byModel : /project/.test(t) ? e.byProject : e.byAgent;
    const list = [...by].sort((a, b) => b.failRate - a.failRate);
    return done({ title: `Failed steps${span}`, text: list[0] ? `${AGENT_NAMES[list[0].key] ?? list[0].key} failed ${Math.round(list[0].failRate * 100)}% of its ${list[0].toolCalls} steps.` : 'No steps recorded.',
      columns: ['', 'Failed %', 'Steps', 'Retries'], rows: list.slice(0, 12).map(x => [AGENT_NAMES[x.key] ?? (by === e.byProject ? baseName(x.key) : x.key), Math.round(x.failRate * 1000) / 10, x.toolCalls, x.retries]), chart: 'bar', links: [{ label: 'Performance', href: '#/evals' }] });
  }
  if (/secret|password|key|token leak|pii|sensitive|email/.test(t)) {
    const [w, a] = clause();
    const rows = db.prepare(`SELECT f.type, count(DISTINCT f.masked) n, count(DISTINCT s.id) sessions FROM findings f JOIN sessions s ON s.id=f.session_id
      WHERE NOT EXISTS (SELECT 1 FROM reviews v WHERE v.kind='data' AND v.verdict='false' AND v.ref=json_array(coalesce(s.project_path, ''), f.type, f.masked))${w} GROUP BY 1 ORDER BY n DESC`).all(...a) as any[];
    return done({ title: `Sensitive data seen${span}`, text: rows.length ? `${rows.reduce((x, y) => x + y.n, 0)} distinct values of ${rows.length} kinds.` : 'Nothing sensitive seen.', columns: ['Kind', 'Values', 'Sessions'], rows: rows.map(x => [x.type.replace(/_/g, ' '), x.n, x.sessions]), links: [{ label: 'Sensitive data', href: '#/sensitive' }] });
  }
  if (/\bmodel/.test(t)) {
    const u = usage(db, r, now);
    return done({ title: `Models used${span}`, text: `${u.byModel.length} model${u.byModel.length === 1 ? '' : 's'}.`, columns: ['Model', 'Tokens', 'Sessions'], rows: u.byModel.map(x => [x.key, x.tokens, x.sessions]), chart: 'bar' });
  }
  if (/session|how many|count/.test(t) || when.from || agent || project) {
    const [w, a] = clause();
    const rows = db.prepare(`SELECT s.id, s.agent, s.project_path, coalesce(s.ai_title, s.title, s.first_prompt) title, s.started FROM sessions s WHERE s.started IS NOT NULL${w} ORDER BY s.started DESC LIMIT 100`).all(...a) as any[];
    return done({ title: `Sessions${span}`, text: `${rows.length}${rows.length === 100 ? '+' : ''} session${rows.length === 1 ? '' : 's'}${agent ? ` with ${AGENT_NAMES[agent]}` : ''}${project ? ` in ${baseName(project)}` : ''}.`,
      columns: ['Started', 'Agent', 'Project', 'Session'], rows: rows.slice(0, 30).map(x => [new Date(x.started).toISOString().slice(0, 16).replace('T', ' '), AGENT_NAMES[x.agent] ?? x.agent, baseName(x.project_path ?? ''), String(x.title ?? '').slice(0, 80)]),
      links: rows.slice(0, 5).map(x => ({ label: String(x.title ?? 'session').slice(0, 60), href: `#/s/${encodeURIComponent(x.id)}` })) });
  }
  // anything else: what the search finds
  const found = search(db, { q, kind: 'all', sort: 'best', limit: 10, ...r } as any) as any;
  const hits: any[] = [...(found.projects ?? []), ...(found.sessions ?? [])].slice(0, 10);
  return done({ title: 'Closest matches', text: hits.length ? `No ready answer for that; these match it best.` : `No ready answer for that. Try one of these.`,
    columns: ['Match', 'Kind'], rows: hits.map(h => [h.title ?? h.name ?? h.path ?? h.id, h.path && !h.agent ? 'project' : 'session']),
    links: hits.map(h => ({ label: String(h.title ?? h.name ?? h.id).slice(0, 60), href: h.agent ? `#/s/${encodeURIComponent(h.id)}` : `#/p/${encodeURIComponent(h.path)}` })) });
}
