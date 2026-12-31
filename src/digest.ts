// The few fields of every session's story that lists and totals need. A story can be large, and Home, Projects and Token usage
// each read all of them to use a title and some counts. They are read once here, and again only when that story was rebuilt.
import type { Db } from './db.ts';

export type Digest = { title: string | null; goal: string | null; result: string | null; effort: Record<string, any>; chapters: { start: number | null; working: number }[]; files: string[] };
type Kept = { mark: string; d: Digest };
const known = new WeakMap<Db, Map<string, Kept>>();

export function digests(db: Db): Map<string, Digest> {
  const had = known.get(db) ?? new Map<string, Kept>(), now = new Map<string, Kept>(), out = new Map<string, Digest>(), read = db.prepare('SELECT json FROM stories WHERE session_id=?');
  // octet_length is known without reading the text
  for (const r of db.prepare("SELECT session_id id, rowid || ':' || coalesce(built_at, 0) || ':' || coalesce(octet_length(json), 0) mark FROM stories").all() as any[]) {
    let k = had.get(r.id);
    if (k?.mark !== r.mark) {
      const s = JSON.parse((read.get(r.id) as any)?.json ?? '{}');
      k = { mark: r.mark, d: { title: s.title ?? null, goal: s.goal ?? null, result: s.result ?? null, effort: s.effort ?? {}, chapters: (s.chapters ?? []).map((c: any) => ({ start: c.start ?? null, working: c.working ?? 0 })),
        files: [...new Set<string>((s.files ?? []).map((f: any) => f.path).filter((p: any) => p != null))] } };
    }
    now.set(r.id, k!); out.set(r.id, k!.d);
  }
  known.set(db, now); return out;
}
