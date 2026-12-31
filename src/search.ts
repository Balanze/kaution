// Search across every project and session, and the MCP connectors, skills and alerts: words are matched to the closest ones recorded (whole word, start of a
// word, inside a word, or one or two letters off), weighted by where they were found, and filtered. Everything
// searched is the masked text already stored, so a search can never find or show a real secret.
import type { Db } from './db.ts';
import { baseName } from './paths.ts';

export const KINDS = ['all', 'projects', 'sessions', 'mcp', 'skills', 'alerts'] as const;
type Kind = typeof KINDS[number];
export type Filters = { q?: string; agent?: string; label?: string; project?: string; from?: number; to?: number; kind?: Kind; sort?: 'best' | 'newest' | 'oldest'; limit?: number };

// Where a word was found, how much that counts, and what the result says it matched.
const FIELDS = { title: [6, 'title'], project: [4, 'project'], goal: [3, 'first request'], prompt: [2.5, 'a request'], file: [2, 'a file'],
  result: [2, 'result'], command: [1.2, 'a command or tool'], reply: [1, 'a reply'], model: [1, 'model'] } as const;
type Field = keyof typeof FIELDS;
const MAX_TEXT = 60_000; // per field per session: enough to find it, not the whole log

const STOP = new Set('a an and are as at be but by for from has have i in into is it its me my of on or our so that the this to was we were with you your can could would should will do does did not no yes please'.split(' '));

// Lower-case words and numbers, any script. "README.md" → readme, md.
export const words = (t: string): string[] => (t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
// Crude endings, so "policies" finds "policy" and "fixing" finds "fix". Only for comparing, never shown.
export const stem = (w: string) => w.length > 4 ? w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '') : w;

// How close a recorded word is to one you typed: 1 the same, then start of it, inside it, a letter or two off. 0: no match.
export function closeness(typed: string, seen: string): number {
  if (typed === seen) return 1;
  const a = stem(typed), b = stem(seen);
  if (a === b) return 0.95;
  // a short word only finds words it starts that are not much longer: "app" finds "apps", not "application"
  if (typed.length >= 2 && seen.startsWith(typed) && (typed.length >= 4 || seen.length - typed.length <= 3)) return 0.8 - Math.min(0.2, (seen.length - typed.length) * 0.02);
  if (typed.length >= 4 && seen.includes(typed)) return 0.55;
  if (typed.length >= 4 && Math.abs(typed.length - seen.length) <= 2) {
    const max = typed.length >= 8 ? 2 : 1, d = distance(a, b, max);
    if (d === 1) return 0.6;
    if (d === 2 && max === 2) return 0.45;
  }
  return 0;
}

// Edit distance (a swapped pair of letters counts as one), giving up past `max`.
export function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [], prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
      low = Math.min(low, cur[j]);
    }
    if (low > max) return max + 1;
    before = prev; prev = cur;
  }
  return prev[b.length];
}

// What you typed: words, "exact phrases" and -words to leave out.
export function parse(q: string): { terms: string[]; phrases: string[]; not: string[] } {
  const phrases = [...q.matchAll(/"([^"]+)"/g)].map(m => m[1].toLowerCase().trim()).filter(Boolean);
  const rest = q.replace(/"[^"]*"/g, ' ');
  const not = [...rest.matchAll(/(?:^|\s)-([\p{L}\p{N}]+)/gu)].map(m => m[1].toLowerCase());
  const terms = [...new Set([...words(rest.replace(/(?:^|\s)-[\p{L}\p{N}]+/gu, ' ')), ...phrases.flatMap(words)].filter(w => !STOP.has(w) || w.length > 3))];
  return { terms, phrases, not };
}

type Doc = { gone: boolean; id: string; project: string | null; agent: string; started: number; ended: number; label_sens: string | null; label_priv: string | null;
  title: string; recorded: string; goal: string; result: string; model: string;
  text: Record<Field, string>; vocab: Map<string, Map<Field, number>> };

// The searchable form of every session. Only sessions that changed since (a new story, a rename) are read again; the rest is kept.
type Index = { key: string; docs: Doc[]; projects: Map<string, { name: string; path: string }>; vocab: string[] };
const kept = new WeakMap<Db, { index?: Index; docs: Map<string, { mark: string; doc: Doc | null }> }>();
const keptFor = (db: Db) => kept.get(db) ?? kept.set(db, { docs: new Map() }).get(db)!;

const namesOf = (db: Db) => new Map((db.prepare(`SELECT p.path, coalesce(r.name, n.name) name FROM projects p LEFT JOIN renames r ON r.kind='project' AND r.id=p.path
  LEFT JOIN project_names n ON n.path=p.path`).all() as any[]).map(r => [r.path as string, { path: r.path as string, name: (r.name ?? baseName(r.path)) as string }]));
const listed = (db: Db) => db.prepare(`SELECT s.id, s.project_path project, s.agent, s.started, s.ended, s.model, s.label_sens, s.label_priv, s.id IN (SELECT session_id FROM sessions_gone) gone, r.name renamed, t.built_at, length(t.json) size
  FROM sessions s JOIN stories t ON t.session_id=s.id LEFT JOIN renames r ON r.kind='session' AND r.id=s.id`).all() as any[];

function docOf(db: Db, s: any, names: ReturnType<typeof namesOf>): Doc | null {
  const { docs } = keptFor(db), p = s.project ? names.get(s.project) : null;
  const mark = JSON.stringify([s.built_at, s.size, s.renamed, s.project, p?.name, s.agent, s.model, s.started, s.ended]), old = docs.get(s.id);
  if (old?.mark === mark) { if (old.doc) { old.doc.label_sens = s.label_sens; old.doc.label_priv = s.label_priv; old.doc.gone = !!s.gone; } return old.doc; }
  const st = JSON.parse((db.prepare('SELECT json FROM stories WHERE session_id=?').get(s.id) as any).json);
  let doc: Doc | null = null;
  if (st.chapters?.length) { // opened and closed without a request: not listed anywhere
    const cut = (sql: string) => (db.prepare(sql).all(s.id) as any[]).map(r => r.t).join('\n').slice(0, MAX_TEXT);
    const t: Record<Field, string> = {
      title: [s.renamed, st.title].filter(Boolean).join('\n'), project: p ? `${p.name}\n${p.path}` : '', goal: st.goal ?? '', result: st.result ?? '',
      prompt: cut("SELECT detail t FROM events WHERE session_id=? AND kind IN ('prompt', 'old-prompt') AND detail IS NOT NULL ORDER BY rowid"),
      reply: cut("SELECT detail t FROM events WHERE session_id=? AND kind='reply' AND detail IS NOT NULL ORDER BY ts DESC"),
      command: cut("SELECT coalesce(tool, '') || ' ' || coalesce(target, '') t FROM events WHERE session_id=? AND kind='tool' ORDER BY rowid"),
      file: (st.files ?? []).map((f: any) => f.path).join('\n').slice(0, MAX_TEXT), model: `${s.model ?? ''} ${s.agent}`,
    };
    const vocab = new Map<string, Map<Field, number>>();
    for (const f of Object.keys(t) as Field[]) for (const w of words(t[f])) { const m = vocab.get(w) ?? vocab.set(w, new Map()).get(w)!; m.set(f, (m.get(f) ?? 0) + 1); }
    doc = { gone: !!s.gone, id: s.id, project: s.project, agent: s.agent, started: s.started ?? 0, ended: s.ended ?? 0, label_sens: s.label_sens, label_priv: s.label_priv,
      title: s.renamed ?? st.title ?? '', recorded: st.title ?? '', goal: st.goal ?? '', result: st.result ?? '', model: s.model ?? '', text: t, vocab };
  }
  docs.set(s.id, { mark, doc });
  return doc;
}

function index(db: Db): Index {
  const mine = keptFor(db);
  const key = JSON.stringify(db.prepare(`SELECT (SELECT count(*) || ':' || coalesce(max(built_at), 0) FROM stories) s, (SELECT count(*) || ':' || coalesce(max(at), 0) FROM renames) r,
    (SELECT count(*) FROM project_names) n, (SELECT count(*) FROM projects) p,
    (SELECT group_concat(label_sens || label_priv) FROM sessions) l`).get());
  if (mine.index?.key === key) return mine.index;
  const names = namesOf(db), rows = listed(db), here = new Set(rows.map(s => s.id));
  for (const id of mine.docs.keys()) if (!here.has(id)) mine.docs.delete(id);
  const docs = rows.map(s => docOf(db, s, names)).filter(d => d != null);
  const all = new Set<string>(); for (const d of docs) for (const w of d.vocab.keys()) all.add(w);
  return (mine.index = { key, docs, projects: names, vocab: [...all] });
}

// Gets the index ready ahead of the first search, one session at a time, so the dashboard keeps answering meanwhile.
export async function warm(db: Db): Promise<void> {
  const names = namesOf(db);
  for (const s of listed(db)) { docOf(db, s, names); await new Promise(r => setImmediate(r)); }
  index(db);
}

// For each typed word, the recorded words close to it, best first. Shared by every session, so it is worked out once.
function expand(terms: string[], vocab: string[]): Map<string, [string, number][]> {
  const out = new Map<string, [string, number][]>();
  for (const t of terms) out.set(t, vocab.map(w => [w, closeness(t, w)] as [string, number]).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).slice(0, 40));
  return out;
}

// A short piece of text around the first word that matched.
function snippet(text: string, hits: string[], size = 220): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const h of hits) { const m = new RegExp(`(?<![\\p{L}\\p{N}])${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').exec(lower); if (m && (at < 0 || m.index < at)) at = m.index; }
  if (at < 0) return text.slice(0, size).replace(/\s+/g, ' ').trim();
  const start = Math.max(0, at - Math.floor(size / 3)), end = Math.min(text.length, start + size);
  return (start ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
}

export function search(db: Db, f: Filters): any {
  const { docs, projects: names, vocab } = index(db);
  const { terms, phrases, not } = parse(f.q ?? '');
  const near = expand(terms, vocab);
  const picked = docs.filter(d => (!f.agent || d.agent === f.agent) && (!f.label || d.label_sens === f.label || d.label_priv === f.label)
    && (!f.project || d.project === f.project) && (f.from == null || d.ended >= f.from) && (f.to == null || d.started < f.to));
  const scored: any[] = [];
  for (const d of picked) {
    if (not.some(w => d.vocab.has(w))) continue;
    const all = Object.values(d.text).join('\n').toLowerCase();
    if (phrases.some(p => !all.includes(p))) continue;
    let score = 0, found = 0; const hits: string[] = [], where = new Map<Field, number>(), close: [string, string][] = [];
    for (const t of terms) {
      let best = 0, bestWord = '', bestField: Field | null = null;
      for (const [w, c] of near.get(t) ?? []) {
        const at = d.vocab.get(w);
        if (!at) continue;
        for (const [field, n] of at) {
          const v = c * FIELDS[field][0] * (1 + Math.log(n) * 0.3);
          if (v > best) { best = v; bestWord = w; bestField = field; }
        }
        hits.push(w);
      }
      if (!bestField) continue;
      found++; score += best;
      where.set(bestField, (where.get(bestField) ?? 0) + best);
      if (bestWord !== t && stem(bestWord) !== stem(t)) close.push([t, bestWord]);
    }
    if (terms.length && !found) continue;
    const q = (f.q ?? '').toLowerCase().replace(/"/g, '').trim();
    if (q.length > 3 && (d.title.toLowerCase().includes(q) || d.goal.toLowerCase().includes(q))) score += 8; // the words as typed, together
    score += phrases.length * 6;
    const covered = terms.length ? found / terms.length : 1;
    const top = [...where.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
    const field: Field = top[0] ?? 'goal', shown = field === 'title' || field === 'model' || field === 'project' ? (d.goal ? 'goal' : field) : field;
    scored.push({
      type: 'session', gone: d.gone, id: d.id, title: d.title, recorded: d.title !== d.recorded ? d.recorded : null, agent: d.agent, project: d.project,
      projectName: d.project ? names.get(d.project)?.name ?? null : null, started: d.started, ended: d.ended, label_sens: d.label_sens, label_priv: d.label_priv,
      score: terms.length || phrases.length ? score * (0.35 + 0.65 * covered ** 2) : d.ended, covered, found, of: terms.length,
      matched: top.map(k => FIELDS[k][1]), close: close.slice(0, 4), hits: [...new Set([...hits, ...phrases.flatMap(words)])].slice(0, 30),
      snippet: snippet(d.text[shown] || d.goal || d.result, [...new Set(hits)]), snippetFrom: FIELDS[shown][1],
    });
  }
  const order = f.sort === 'newest' ? (a: any, b: any) => b.ended - a.ended : f.sort === 'oldest' ? (a: any, b: any) => a.started - b.started
    : (a: any, b: any) => b.score - a.score || b.ended - a.ended;
  // the closest first; ones far weaker than the best match are noise, not "close"
  const best = Math.max(0, ...scored.map(s => s.score));
  if (terms.length) for (let i = scored.length - 1; i >= 0; i--) if (scored[i].score < best * 0.12) scored.splice(i, 1);
  scored.sort(order);

  // A project matches through its name and its sessions: the best of them counts most, the rest a little.
  const byProject = new Map<string, any[]>();
  for (const s of scored) if (s.project) (byProject.get(s.project) ?? byProject.set(s.project, []).get(s.project)!).push(s);
  const projects: any[] = [];
  for (const [path, list] of byProject) {
    const p = names.get(path) ?? { path, name: baseName(path) };
    const own = terms.reduce((a, t) => a + Math.max(0, ...words(p.name + ' ' + baseName(path)).map(w => closeness(t, w))), 0) * FIELDS.project[0];
    const sorted = list.toSorted((a, b) => b.score - a.score);
    projects.push({ type: 'project', path, name: p.name, sessions: list.length, agents: [...new Set(list.map(s => s.agent))], last: Math.max(...list.map(s => s.ended)),
      score: own + sorted[0].score + sorted.slice(1, 6).reduce((a, s) => a + s.score * 0.15, 0), covered: Math.max(...list.map(s => s.covered)),
      top: sorted.slice(0, 3).map(s => ({ id: s.id, title: s.title })), hits: [...new Set(sorted.flatMap(s => s.hits))].slice(0, 30) });
  }
  projects.sort(f.sort === 'newest' ? (a, b) => b.last - a.last : f.sort === 'oldest' ? (a, b) => a.last - b.last : (a, b) => b.score - a.score || b.last - a.last);

  const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
  // words that matched nothing at all, and the closest recorded word to each: "Did you mean"
  const missing = terms.filter(t => !scored.some(s => s.found && s.hits.some((h: string) => closeness(t, h) > 0)));
  const suggest = missing.map(t => [t, vocab.reduce((b, w) => { const c = closeness(t, w) || (t.length >= 4 && distance(t, w, 3) <= 3 ? 0.2 : 0); return c > b[1] ? [w, c] : b; }, ['', 0] as [string, number])[0]] as [string, string]).filter(([, w]) => w);
  return {
    q: f.q ?? '', terms, phrases, not, total: { sessions: scored.length, projects: projects.length },
    sessions: !f.kind || f.kind === 'all' || f.kind === 'sessions' ? scored.slice(0, limit) : [], projects: !f.kind || f.kind === 'all' || f.kind === 'projects' ? projects.slice(0, limit) : [], suggest,
  };
}

// Connectors, skills and alerts, matched the same way. name counts most, then text (what it is or found), then extra (where
// it comes from). Several with the same key (one skill in two folders) come back once, with how many there are.
export type Item = { key: string; name: string; text: string; extra: string; agents: string[]; project: string | null; at: number | null; [k: string]: any };
export function searchItems(items: Item[], f: Filters): { total: number; list: any[] } {
  const { terms, phrases, not } = parse(f.q ?? ''), out = new Map<string, any>();
  for (const { text, extra, agents, ...x } of items) {
    if ((f.agent && !agents.includes(f.agent)) || (f.project && x.project !== f.project) || (f.from != null && !(x.at! >= f.from)) || (f.to != null && !(x.at != null && x.at < f.to))) continue;
    const fields: [string, number][] = [[x.name, 6], [text, 2], [extra, 1]], all = fields.map(p => p[0]).join('\n').toLowerCase(), seen = fields.map(p => new Set(words(p[0])));
    if (phrases.some(p => !all.includes(p)) || not.some(w => seen.some(s => s.has(w)))) continue;
    let score = 0, found = 0; const hits: string[] = phrases.flatMap(words);
    for (const t of terms) {
      let best = 0;
      seen.forEach((s, i) => { for (const w of s) { const c = closeness(t, w); if (c) { hits.push(w); best = Math.max(best, c * fields[i][1]); } } });
      if (best) { found++; score += best; }
    }
    const covered = terms.length ? found / terms.length : 1;
    if (covered < 0.5) continue;
    const r = { ...x, line: snippet(text, hits, 180), hits: [...new Set(hits)].slice(0, 30), score: score * (0.35 + 0.65 * covered ** 2), count: 1 }, old = out.get(x.key);
    if (!old) out.set(x.key, r);
    else { const n = old.count + 1; if (r.score > old.score) out.set(x.key, r); out.get(x.key).count = n; }
  }
  const best = Math.max(0, ...[...out.values()].map(r => r.score)), list = [...out.values()].filter(r => r.score >= best * 0.12);
  list.sort(f.sort === 'newest' ? (a, b) => (b.at ?? 0) - (a.at ?? 0) : f.sort === 'oldest' ? (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) : (a, b) => b.score - a.score || (b.at ?? 0) - (a.at ?? 0) || a.name.localeCompare(b.name));
  return { total: list.length, list: list.slice(0, Math.min(Math.max(f.limit ?? 50, 1), 500)) };
}

// Filters from a URL's query: ?q=&agent=&label=&project=&from=YYYY-MM-DD&to=YYYY-MM-DD&kind=&sort=
export function filtersOf(q: (k: string) => string): Filters {
  const day = (v: string, next = false) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined; const d = new Date(v + 'T00:00'); if (next) d.setDate(d.getDate() + 1); return +d; };
  const kind = q('kind'), sort = q('sort');
  return { q: q('q').slice(0, 300), agent: q('agent') || undefined, label: q('label') || undefined, project: q('project') || undefined,
    from: day(q('from')), to: day(q('to'), true), kind: KINDS.find(k => k === kind) ?? 'all',
    sort: sort === 'newest' || sort === 'oldest' ? sort : 'best', limit: Number(q('limit')) || undefined };
}
