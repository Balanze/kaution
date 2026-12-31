// The filters every list and chart takes: a time range, an agent, a project, a label. One parser, one SQL clause.
export type Range = { from?: number; to?: number; agent?: string; project?: string; label?: string; projects?: string[] }; // projects: only these, when set

const DAY = 86_400_000;
const start = (t: number) => new Date(new Date(t).setHours(0, 0, 0, 0));
// range: today, 7d, 30d, month, 6m, all; or from/to as YYYY-MM-DD (to is inclusive)
export function rangeOf(q: (k: string) => string, now = Date.now()): Range {
  const day = (v: string, next = false) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined; const d = new Date(v + 'T00:00'); if (next) d.setDate(d.getDate() + 1); return +d; };
  let from = day(q('from')), to = day(q('to'), true);
  const r = q('range');
  if (!from && r && r !== 'all') {
    const s = start(now);
    if (r === 'today') from = +s;
    else if (r === 'month') from = +new Date(s.getFullYear(), s.getMonth(), 1);
    else if (/^\d+d$/.test(r)) from = +s - (parseInt(r) - 1) * DAY;
    else if (/^\d+m$/.test(r)) from = +new Date(s.getFullYear(), s.getMonth() - parseInt(r) + 1, 1);
  }
  return { from, to, agent: q('agent') || undefined, project: q('project') || undefined, label: q('label') || undefined };
}

// A WHERE clause on sessions (alias s) and a time column, with its values.
export function where(r: Range, ts = 's.started', s = 's'): [string, any[]] {
  const w: string[] = [], a: any[] = [];
  if (r.from != null) { w.push(`${ts} >= ?`); a.push(r.from); }
  if (r.to != null) { w.push(`${ts} < ?`); a.push(r.to); }
  if (r.agent) { w.push(`${s}.agent = ?`); a.push(r.agent); }
  if (r.project) { w.push(`${s}.project_path = ?`); a.push(r.project); }
  if (r.projects) { w.push(`${s}.project_path IN (SELECT value FROM json_each(?))`); a.push(JSON.stringify(r.projects)); }
  if (r.label) { w.push(`coalesce(${s}.label_sens, 'Internal') = ?`); a.push(r.label); }
  return [w.length ? 'WHERE ' + w.join(' AND ') : '', a];
}
export const and = (clause: string, more: string) => clause ? `${clause} AND ${more}` : `WHERE ${more}`;
