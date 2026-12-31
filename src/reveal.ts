// Shows the real value behind a masked item, when asked. KAUTION never stored it, so it is read again from where it was
// found, sent to the page once, and not kept. Takes an item, never a path: only places a finding already names are opened.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import type { Db } from './db.ts';
import { redact, spots } from './detect.ts';
import { sensitive, NEVER, MAX_BYTES } from './sensitive.ts';
import { strings } from './sources/writer.ts';

export type Seen = { value: string; before: string; after: string; file?: string; line?: number; session?: string; title?: string; agent?: string };
const MAX = 10, AROUND = 90;

// Each place a masked value is at in a text, with the words around it. Anything else sensitive in those words stays masked.
export function around(text: string, type: string, masked: string): { raw: string; before: string; after: string; line: number }[] {
  return spots(text, type, masked).map(({ raw, index }) => {
    const before = text.slice(Math.max(0, index - 4000), index), after = text.slice(index + raw.length, index + raw.length + 4000), gap = '\u0000';
    const [a, b = ''] = redact(before + gap + after).split(gap);
    return { raw, before: a, after: b, line: text.slice(0, index).split('\n').length };
  });
}
const inText = (text: string, type: string, masked: string): Seen[] => around(text, type, masked).map(({ raw, before, after, line }) => ({ value: raw, before: before.slice(-AROUND), after: after.slice(0, AROUND), line }));

// ---------- Looking in an agent's log (also for one chapter of a session, chapter.ts) ----------
const logFiles = (db: Db) => (db.prepare('SELECT file FROM ingest_state').all() as any[]).map(r => r.file as string).filter(f => !NEVER.test(f) && existsSync(f));
export const logsOf = (db: Db, session: string) => logFiles(db).filter(f => f.includes(session)); // every agent names its log after the session
export const linesOf = (file: string) => createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
// What a finding's step is called in the log. It is in the line it came from, which keeps a huge log quick to search.
export const refIds = (ref: string, session: string) => [ref.replace(/^(old|history):/, '').replace(session + ':', '').replace(/:(ctx|\d+)$/, '')].filter(x => x.length > 5);
// The texts of the smallest records that carry an id, so one step's words are not taken for another's. given: what the step was
// asked to do, not what it returned. A line that names it only as where it came from (its parent) is not it.
export function parts(o: any, id: string): { text: string; given: boolean }[] {
  const out: { text: string; given: boolean }[] = [];
  const texts = (v: any, given: boolean) => { if (typeof v === 'string') out.push({ text: v, given }); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) texts(x, given || /^(input|arguments|args|command|toolInput|parameters)$/i.test(k)); };
  const look = (v: any): boolean => {
    if (!v || typeof v !== 'object') return false;
    let deeper = false, own = false;
    for (const [k, x] of Object.entries(v)) {
      if (k === id || k.endsWith(':' + id)) { texts(x, false); deeper = true; } // kept under its id
      else if (typeof x === 'string') own ||= x === id && !/parent|source/i.test(k); else deeper = look(x) || deeper;
    }
    if (own) texts(v, false);
    return deeper || own;
  };
  look(o); return out;
}

export async function reveal(db: Db, project: string | null, type: string, masked: string): Promise<Seen[]> {
  const item = sensitive(db, { project: project || undefined, check: true }).find(i => (i.project ?? '') === (project ?? '') && i.type === type && i.masked === masked);
  if (!item) throw new Error('That item is not in the audit log.');
  const vague = masked.startsWith('***'); // such a mask can stand for several values, so keep looking after the first
  const out: Seen[] = [], known = new Set<string>();
  const add = (list: Seen[], from: object) => { for (const s of list) if (out.length < MAX && !known.has(s.value)) { known.add(s.value); out.push({ ...s, ...from }); } };

  for (const f of item.files) if (f.state === 'there') try { add(inText(readFileSync(f.path, 'utf8'), type, masked), { file: f.path }); } catch { /* gone since the check */ }

  // Then the logs
  const refs = db.prepare(`SELECT f.ref, f.field FROM findings f JOIN sessions s ON s.id=f.session_id WHERE f.session_id=? AND f.type=? AND f.masked=? AND coalesce(s.project_path, '')=?`);
  const logs = logFiles(db);
  for (const sid of new Set(item.uses.map((u: any) => u.session)) as Set<string>) {
    if (out.length && !vague) break; // found
    const use = item.uses.find((u: any) => u.session === sid), from = { session: sid, title: use.title, agent: use.agent, line: undefined };
    const mine = refs.all(sid, type, masked, project ?? '') as any[];
    const ids = mine.flatMap(r => refIds(String(r.ref), sid));
    for (const f of logs.filter(f => f.includes(sid) || (mine.some(r => r.field === 'history') && basename(f) === 'history.jsonl'))) {
      const read = async (wanted: (l: string) => boolean) => {
        for await (const l of linesOf(f)) {
          if (!wanted(l)) continue;
          let o: any; try { o = JSON.parse(l); } catch { o = l; }
          for (const t of strings(o)) add(inText(t, type, masked), from);
          if (out.length >= MAX) break;
        }
      };
      const had = out.length;
      if (ids.length && f.endsWith('.jsonl')) await read(l => ids.some(i => l.includes(i)));
      if (out.length === had && !(out.length && !vague) && statSync(f).size < 50 * MAX_BYTES) await read(() => true);
    }
    for (const r of mine) if (r.field === 'context') // an earlier version of a notes file, kept here
      for (const v of db.prepare("SELECT content, path FROM context_versions WHERE 'ctx:' || hash = ? AND content IS NOT NULL").all(r.ref) as any[]) add(inText(v.content, type, masked), { file: v.path, line: undefined });
  }
  return out;
}
