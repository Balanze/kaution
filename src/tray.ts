// What the desktop app shows beside the clock: what needs you now, and which agents are at work, each with its project and session.
// The same cases as Triage, so the two never disagree. It is for your own screen; a notification, which can show on a locked one, says less (tell.ts).
import type { Db } from './db.ts';
import { isOn, pausedUntil } from './background.ts';
import { cases } from './cases.ts';
import { redact } from './detect.ts';
import { projectName } from './names.ts';
import { baseName } from './paths.ts';
import { band, count, num, who } from '../web/ui.js';

const SHOWN = 3;
// At work: something was written to its log this recently. Every agent's log has that, listed or not
const AT_WORK = 300_000;

export type Session = { id: string; title: string; last: number | null };
export type Row = { title: string; agent: string | null; project: string | null; session: Session | null; at: number | null; go: string };
type Work = Omit<Row, 'title'>;
export type Count = { text: string; tone: 'good' | 'warn' | 'bad' };
export type Stats = { triage: Count; sensitive: Count; access: Count; posture: Count | null; sessions: string; tokens: string };
// last: the newest session, for when no agent is at work. stats: null until they are first worked out
export type Tray = { on: boolean; paused: number | null; reading: boolean; total: number; alerts: Row[]; active: Work[]; more: number; last: Work | null; stats: Stats | null };

const TITLE = `SELECT s.id, s.agent, s.project_path project, s.ended last,
  coalesce(r.name, nullif(json_extract(t.json, '$.title'), ''), nullif(s.title, ''), nullif(s.ai_title, ''), s.first_prompt, '') title
  FROM sessions s LEFT JOIN stories t ON t.session_id=s.id LEFT JOIN renames r ON r.kind='session' AND r.id=s.id`;

const named = (s: any): Session => ({ id: s.id, title: redact(s.title).replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled session', last: s.last });
// "(unknown)" and the like stand for no project
const projectOf = (db: Db, path: string | null) => path && !path.startsWith('(') ? projectName(db, path) ?? baseName(path) : null;

export function needsYou(db: Db, checks: Parameters<typeof cases>[1]): Pick<Tray, 'total' | 'alerts'> {
  const open = cases(db, checks).cases.filter(c => c.level === 'act' && c.status === 'new').sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
  const session = db.prepare(`${TITLE} WHERE s.id=?`);
  const alerts = open.slice(0, SHOWN).map(c => {
    const s = c.session ? session.get(c.session) as any : null, agent = s?.agent ?? c.agent;
    return { title: c.title, agent: agent ? who(agent) : null, project: c.projects[0]?.name ?? projectOf(db, s?.project ?? null), session: s ? named(s) : null, at: c.last, go: `#/triage?id=${c.id}` };
  });
  return { total: open.length, alerts };
}

export function atWork(db: Db, now = Date.now()): Pick<Tray, 'active' | 'more' | 'last'> {
  const row = (s: any): Work => ({ agent: who(s.agent), project: projectOf(db, s.project), session: named(s), at: s.last, go: `#/s/${encodeURIComponent(s.id)}` });
  // a helper an agent started is part of the session that started it
  const rows = db.prepare(`${TITLE} WHERE s.ended>? AND s.parent_id IS NULL ORDER BY s.ended DESC`).all(now - AT_WORK) as any[];
  const last = rows[0] ?? db.prepare(`${TITLE} WHERE s.ended IS NOT NULL AND s.parent_id IS NULL ORDER BY s.ended DESC LIMIT 1`).get();
  const active = rows.slice(0, SHOWN).map(row);
  return { active, more: rows.length - active.length, last: last ? row(last) : null };
}

// Home's four cards, from the same answer (nav in server.ts) and with the same colours (cardsOf in web/pages/home.js), and today's use
export function statsOf(nav: any, today: { sessions: number; tokens: number }): Stats {
  const { act, check } = nav.triage, tone = nav.score == null ? null : band(nav.score)[0];
  const open = (n: number, bad: boolean): Count => ({ text: num(n), tone: bad ? 'bad' : n ? 'warn' : 'good' });
  return {
    triage: open(act + check, !!(act || nav.real)), sensitive: open(nav.sensitive, !!nav.split.sensitive.act), access: open(nav.access, false),
    posture: tone && { text: String(nav.score), tone: tone === 'good' ? 'good' : tone === 'warning' ? 'warn' : 'bad' },
    sessions: count(today.sessions, 'session'), tokens: `${num(today.tokens)} tokens`,
  };
}

export const settings = (db: Db, now = Date.now()): Pick<Tray, 'on' | 'paused'> => ({ on: isOn(db), paused: pausedUntil(db, now) });
