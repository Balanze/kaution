// One feed, oldest to newest or the other way: what agents did (requests, tool calls, file changes, permission
// changes, MCP calls), what they read through KAUTION's connector, and what was done in KAUTION itself. All masked.
import type { Db } from './db.ts';
import { redact } from './detect.ts';
import { type Range, where } from './filters.ts';
import { actionOf } from './access.ts';
import { who as nameOf } from '../web/ui.js';

// Where what you do comes from: the dashboard, unless the command line says otherwise
let via: 'cli' | null = null;
export const fromCli = () => { via = 'cli'; };
export function logAction(db: Db, action: string, target: string, detail: unknown = null) {
  db.prepare('INSERT INTO audit_actions(ts, action, target, detail, via) VALUES (?, ?, ?, ?, ?)').run(Date.now(), action, redact(String(target ?? '')).slice(0, 500), detail == null ? null : redact(JSON.stringify(detail)).slice(0, 2000), via);
}

// id: the record it comes from, "<table>:<id>". run: the command, for a call that ran one. via: dashboard or command line, for what you did in KAUTION
export type Entry = { ts: number; kind: string; who: string; session: string | null; project: string | null; what: string; detail: string | null; id: string; failed: boolean; run: string | null; diff?: string | null };
export const KINDS = ['prompt', 'tool', 'mcp', 'file', 'mode', 'decision', 'memory_update', 'memory_read', 'audit'];
// whoHas, whatHas: text in that column of the page, as it is shown there
// files, commands: patterns with * and ?. ids: only these records (what an access review is about). diff: file changes carry their lines
export type AuditFilter = Range & { kind?: string; q?: string; whoHas?: string; whatHas?: string; before?: number; order?: 'asc' | 'desc'; session?: string; files?: string; commands?: string; failed?: boolean; only?: (e: Entry) => boolean; diff?: boolean };

const glob = (p: string) => new RegExp('^' + p.replace(/\\/g, '/').split(/(\*\*|\*|\?)/).map(x => x === '**' || x === '*' ? '[^]*' : x === '?' ? '[^]' : x.replace(/[.+^${}()|[\]]/g, '\\$&')).join('') + '$', 'i');
const fits = (p: string) => { const whole = glob(p), end = glob('*/' + p); return (s: string | null) => { const x = (s ?? '').replace(/\\/g, '/'); return whole.test(x) || end.test(x); }; };

// Every entry that fits, one at a time, in order: each table is read in time order and the next one overall is taken. Nothing
// is held back or cut short, so a search looks at every record and an export is complete.
export function* entries(db: Db, r: AuditFilter = {}): Generator<Entry> {
  const kinds = r.kind ? new Set(r.kind.split(',')) : new Set(KINDS), up = r.order === 'asc', from: Iterator<Entry>[] = [];
  const read = (sql: string, args: any[], use: (x: any) => Entry) => { from.push((function* () { for (const x of db.prepare(sql).iterate(...args) as any) yield use(x); })()); };
  const [w0, a0] = where(r, 'x.ts'), more = (w: string, ...l: string[]) => { const all = ['x.ts IS NOT NULL', ...(r.before ? [`x.ts < ${Number(r.before)}`] : []), ...l]; return (w ? w + ' AND ' : 'WHERE ') + all.join(' AND '); };
  const w = (...l: string[]) => more(w0, ...(r.session ? ['s.id = ?'] : []), ...l), a = r.session ? [...a0, r.session] : a0, ord = `ORDER BY x.ts ${up ? 'ASC' : 'DESC'}, x.rowid ${up ? 'ASC' : 'DESC'}`;
  const ev = [...kinds].filter(k => ['prompt', 'tool', 'mcp', 'mode', 'decision', 'memory_update'].includes(k));
  if (ev.length) {
    const want = [...new Set(ev.map(k => k === 'mcp' ? 'tool' : k))], mcp = kinds.has('mcp'), tool = kinds.has('tool');
    read(`SELECT x.uuid id, x.ts, x.kind, x.tool, x.target, x.detail, x.failed, s.id sid, s.agent, s.project_path FROM events x JOIN sessions s ON s.id=x.session_id ${w(`x.kind IN (${want.map(() => '?').join(',')})`, ...(mcp && !tool ? ["(x.kind != 'tool' OR x.tool LIKE '%\\_\\_%' ESCAPE '\\')"] : []))} ${ord}`, [...a, ...want], e => {
      const isMcp = e.kind === 'tool' && /^mcp__|__/.test(e.tool ?? '');
      return { id: 'events:' + e.id, ts: e.ts, kind: isMcp ? 'mcp' : e.kind, who: e.agent, session: e.sid, project: e.project_path, failed: !!e.failed, run: e.kind === 'tool' && !isMcp && e.target && actionOf(e.tool ?? '') === 'run' ? e.target : null,
        what: e.kind === 'prompt' ? 'Asked' : e.kind === 'tool' ? `${e.tool}${e.failed ? ' (failed)' : ''}` : e.kind === 'mode' ? `Permission setting: ${e.target ?? e.tool}` : e.kind === 'decision' ? `Decision: ${e.tool}` : 'Instructions changed',
        detail: e.kind === 'prompt' ? (e.detail ?? '').slice(0, 400) : e.target ?? null };
    });
  }
  if (kinds.has('file')) {
    read(`SELECT x.uuid id, x.ts, x.path, x.op${r.diff ? ', x.diff' : ''}, s.id sid, s.agent, s.project_path FROM file_changes x JOIN sessions s ON s.id=x.session_id ${w()} ${ord}`, a, c =>
      ({ id: 'file_changes:' + c.id, ts: c.ts, kind: 'file', who: c.agent, session: c.sid, project: c.project_path, failed: false, run: null, what: c.op === 'add' ? 'Created a file' : c.op === 'delete' ? 'Deleted a file' : 'Changed a file', detail: c.path, ...(r.diff ? { diff: c.diff } : {}) }));
    read(`SELECT x.uuid id, x.n, x.ts, x.what, s.id sid, s.agent, s.project_path FROM shell_facts x JOIN sessions s ON s.id=x.session_id ${w("x.op='write'")} ${ord}`, a, c =>
      ({ id: `shell_facts:${c.id}#${c.n}`, ts: c.ts, kind: 'file', who: c.agent, session: c.sid, project: c.project_path, failed: false, run: null, what: 'Wrote a file with a command', detail: c.what }));
  }
  if (kinds.has('memory_read') && !r.agent && !r.label) {
    const [mw, ma] = where({ from: r.from, to: r.to }, 'x.ts'), l = [...(r.project ? ['x.project=?'] : []), ...(r.projects ? ['x.project IN (SELECT value FROM json_each(?))'] : []), ...(r.session ? ['x.session_id=?'] : [])];
    read(`SELECT x.rowid id, x.* FROM memory_reads x ${more(mw, ...l)} ${ord}`, [...ma, ...(r.project ? [r.project] : []), ...(r.projects ? [JSON.stringify(r.projects)] : []), ...(r.session ? [r.session] : [])], m =>
      ({ id: 'memory_reads:' + m.id, ts: m.ts, kind: 'memory_read', who: m.client ?? 'an agent', session: m.session_id, project: m.project, failed: false, run: null, what: `Read KAUTION's records (${m.tool})`, detail: `${m.bytes} bytes` }));
  }
  if (kinds.has('audit') && !r.agent && !r.project && !r.projects && !r.label && !r.session) {
    const [aw, aa] = where({ from: r.from, to: r.to }, 'x.ts');
    read(`SELECT x.* FROM audit_actions x ${more(aw)} ${ord}`, aa, x =>
      ({ id: 'audit_actions:' + x.id, ts: x.ts, kind: 'audit', who: x.via === 'cli' ? 'you, on the command line' : 'you, in KAUTION', session: null, project: null, failed: false, run: null, what: x.action, detail: [x.target, x.detail].filter(Boolean).join(' ') || null }));
  }
  const q = r.q?.toLowerCase(), file = r.files ? fits(r.files) : null, command = r.commands ? glob(r.commands) : null, inside = r.commands ? glob(`*${r.commands}*`) : null;
  const has = (want: string | undefined, text: () => string) => !want || text().toLowerCase().includes(want.toLowerCase());
  const ok = (e: Entry) => has(r.whoHas, () => e.kind === 'audit' || e.kind === 'memory_read' ? e.who : nameOf(e.who)) && has(r.whatHas, () => `${e.what} ${e.detail ?? ''}`) && (!q || `${e.what} ${e.detail ?? ''} ${e.who} ${e.project ?? ''}`.toLowerCase().includes(q)) && (!r.failed || e.failed) && (!file || (e.kind === 'file' || !e.run && e.kind === 'tool') && file(e.detail))
    && (!command || !!e.run && (command.test(e.run) || !/[*?]/.test(r.commands!) && inside!.test(e.run))) && (!r.only || r.only(e));
  const next = from.map(i => i.next());
  try {
    for (;;) {
      let k = -1;
      for (let i = 0; i < next.length; i++) if (!next[i].done && (k < 0 || (up ? next[i].value.ts < next[k].value.ts : next[i].value.ts > next[k].value.ts))) k = i;
      if (k < 0) return;
      const e = next[k].value as Entry; next[k] = from[k].next();
      if (ok(e)) yield e;
    }
  } finally { for (const i of from) i.return?.(); }
}

// One page. Entries of the very same moment stay together, so asking for the ones `before` the last never skips any.
export function auditLog(db: Db, r: AuditFilter & { limit?: number } = {}): { entries: Entry[]; more: boolean } {
  const limit = r.limit ?? 200, out: Entry[] = [];
  for (const e of entries(db, r)) {
    if (out.length >= limit && e.ts !== out.at(-1)!.ts) return { entries: out, more: true };
    out.push(e);
  }
  return { entries: out, more: false };
}

// Spreadsheets run a cell that starts with one of these as a formula, and the words here come from what agents read and ran. An
// apostrophe in front makes it plain text
const FORMULA = /^[=+\-@\t\r]/;
function cell(value: unknown): string {
  const text = value == null ? '' : String(value), safe = FORMULA.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export const toCsv = (l: Entry[]) => ['time,kind,who,session,project,what,detail', ...l.map(e => [new Date(e.ts).toISOString(), e.kind, e.who, e.session, e.project, e.what, e.detail].map(cell).join(','))].join('\n') + '\n';
export const toJsonl = (l: Entry[]) => l.map(({ run: _, ...e }) => JSON.stringify({ ...e, time: new Date(e.ts).toISOString() })).join('\n') + '\n';
