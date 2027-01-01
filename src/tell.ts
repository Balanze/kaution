// What to say the moment it happens, and only then: an alert that needs you now (level act), not answered, from the last ten
// minutes. Called after each scan by the one program that watches (watcher.ts). Says nothing while real-time alerts are off.
// The text names what kind of thing happened, the agent and the project, and never a value, a command or a path: a
// notification can show on a locked screen.
import type { Db } from './db.ts';
import { alerts } from './alerts.ts';
import { isOn, pausedUntil } from './background.ts';
import { caseId } from './cases.ts';
import { projectName } from './names.ts';
import type { Note } from './notify.ts';
import { baseName } from './paths.ts';
import { who } from '../web/ui.js';

const RECENT = 600_000, AGAIN = 3_600_000; // the same thing done again is told again, at most once an hour

export function untold(db: Db, port: number, now = Date.now()): Note | null {
  if (!isOn(db) || pausedUntil(db, now)) return null;
  const maybe = new Set((db.prepare(`SELECT a.id FROM alerts a LEFT JOIN alerts_told t ON t.id=a.id WHERE a.level='act' AND a.state='new' AND a.last_at>?1 AND (t.id IS NULL OR a.event IS NOT NULL AND t.event IS NOT a.event AND t.at<?2)`).all(now - RECENT, now - AGAIN) as any[]).map(r => r.id));
  if (!maybe.size) return null;
  const list = alerts(db).alerts.filter((a: any) => maybe.has(a.id) && a.status === 'new' && a.level === 'act'); if (!list.length) return null;
  const agent = db.prepare('SELECT agent FROM sessions WHERE id=?'), put = db.prepare('INSERT OR REPLACE INTO alerts_told(id, event, at, text) VALUES (?, ?, ?, ?)');
  const said = list.map((a: any) => { const by = a.session_id ? (agent.get(a.session_id) as any)?.agent : null, where = a.project && !a.project.startsWith('(') ? projectName(db, a.project) ?? baseName(a.project) : null;
    const from = [by && who(by), where && `in ${where}`].filter(Boolean).join(' '), text = `${a.title}${from ? ` (${from})` : ''}`; put.run(a.id, a.event ?? null, now, text); return { a, from, text }; });
  const home = `http://localhost:${port}/#/triage`, one = said[0];
  return said.length === 1 ? { title: one.a.title, body: one.from ? `${one.from}.` : 'On this computer.', link: `${home}?id=${caseId(one.a.kind, one.a.ref)}` }
    : { title: `${said.length} things need you now`, body: [...new Set(said.map(x => x.a.title))].slice(0, 3).join('. ') + '.', link: home };
}

// ---------- For the band ----------
import type { Told } from './band-live.ts';
// Said in the last ten minutes and still waiting for your answer: first in the band
export function fresh(db: Db, now = Date.now()): Told | null {
  if (!isOn(db)) return null;
  const t = db.prepare('SELECT n, id, at, text FROM alerts_told WHERE at>? AND text IS NOT NULL ORDER BY n DESC').all(now - RECENT) as Told[]; if (!t.length) return null;
  const open = new Set(alerts(db).alerts.filter((a: any) => a.status === 'new').map((a: any) => a.id)); return t.find(x => open.has(x.id)) ?? null;
}
