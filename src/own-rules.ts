// The files that are meant to give agents orders: a project's rules and memory, and skills. Orders are normal there, so only what
// no honest one needs is looked for: hiding a step from you, unseen characters, asking to be copied on, sending keys (inject.ts, own).
// Kept in `heard` beside the rest, with the file's mark, so each is read again only when it changed. Never above "check".
import type { Db } from './db.ts';
import { entries, statOf } from './disk.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash, hear, pack, SIGNS, unpack } from './inject.ts';
import { baseName, dirName } from './paths.ts';
import type { Judged } from './levels.ts';

const RULES = /\.(?:md|mdc|txt)$|\.(?:cursorrules|windsurfrules|clinerules)$/i, BIG = 400_000;
const FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'CONVENTIONS.md', '.cursorrules', '.windsurfrules', '.clinerules', '.github/copilot-instructions.md'], FOLDERS = ['.cursor/rules', '.windsurf/rules', '.clinerules', '.agents/rules', '.agent/rules', '.claude/rules', '.github/instructions'], LOOKED = new WeakMap<Db, number>();
// Raise it when what counts in these files changes (inject.ts), so files that did not change are read again
const READ = 'r2 ';
type Put = (path: string, project: string | null, mark: string, text: () => string | null) => void;
// skills: the SKILL.md files there are now; without them (nobody looked) what was found in skills stays as it was
export function readOwn(db: Db, skills?: string[]): void {
  const had = new Map((db.prepare("SELECT ref, names FROM heard WHERE ref LIKE 'own:%' OR ref LIKE 'skill:%'").all() as any[]).map(r => [r.ref as string, r.names as string])), now = new Set<string>();
  const put = db.prepare('INSERT OR REPLACE INTO heard VALUES (?, NULL, ?, ?, 0, ?, ?, ?)'), drop = db.prepare('DELETE FROM heard WHERE ref=?');
  const one = (as: string): Put => (path, project, of, text) => {
    const mark = READ + of;
    const ref = `${as}:${path}`; now.add(ref); if (had.get(ref)?.split('\n')[0] === mark) return;
    const t = text(); if (t == null) return; const h = hear(t, { own: true }), folder = as === 'skill' ? `${baseName(dirName(path))}/${baseName(path)}` : baseName(path);
    put.run(ref, 'rules', folder, pack(h.signs), `${mark}\n${project ?? ''}`, +h.partial);
  };
  const own = one('own'), skill = one('skill');
  for (const v of db.prepare('SELECT path, project_path project, hash FROM context_versions c WHERE content IS NOT NULL AND id=(SELECT max(id) FROM context_versions x WHERE x.path=c.path)').all() as any[])
    if (RULES.test(v.path)) own(v.path, v.project, v.hash, () => (db.prepare('SELECT content FROM context_versions WHERE path=? AND hash=? ORDER BY id DESC LIMIT 1').get(v.path, v.hash) as any)?.content ?? null);
  // Rules files of agents whose settings are not followed over time (context.ts), looked for now and then
  const wide = !!skills && Date.now() - (LOOKED.get(db) ?? 0) > 25_000; if (wide) LOOKED.set(db, Date.now());
  if (wide) for (const { path: d } of db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]) {
    if (!statOf(d)?.isDirectory()) continue;
    for (const f of [...FILES.map(n => join(d, n)), ...FOLDERS.flatMap(n => (entries(join(d, n)) ?? []).filter(e => e.isFile()).map(e => join(d, n, e.name)))]) {
      const s = RULES.test(f) && !now.has(`own:${f}`) ? statOf(f) : null; if (s?.isFile()) own(f, d, `${s.size}:${Math.floor(s.mtimeMs)}`, () => { try { return s.size > BIG ? null : readFileSync(f, 'utf8'); } catch { return null; } });
    }
  }
  for (const p of skills ?? []) if (/\.md$/i.test(p)) { const s = statOf(p); if (s?.isFile()) skill(p, null, `${s.size}:${Math.floor(s.mtimeMs)}`, () => { try { return s.size > BIG ? null : readFileSync(p, 'utf8'); } catch { return null; } }); }
  for (const ref of had.keys()) if (!now.has(ref) && (ref.startsWith('own:') ? wide : skills)) drop.run(ref);
}
export type Own = Judged & { path: string; name: string; project: string | null };
export function ownRules(db: Db, off: ReadonlySet<string>): Own[] {
  const quiet = new Set((db.prepare('SELECT project, name FROM unflagged').all() as any[]).map(q => `${q.project}\n${q.name}`));
  return (db.prepare("SELECT ref, name, signs, names FROM heard WHERE signs<>'' AND (ref LIKE 'own:%' OR ref LIKE 'skill:%')").all() as any[]).flatMap(r => {
    const project = String(r.names).split('\n')[1] || null, signs = unpack(r.signs).filter(s => !off.has(s.id)), strong = signs.find(s => s.strong && !s.quoted), path = String(r.ref).replace(/^(own|skill):/, ''), at = project === '*' ? null : project;
    if (!strong) return []; const hushed = quiet.has(`${at ?? ''}\nthe instructions in ${r.name}`);
    return [{ path, name: r.name, project: at, level: hushed ? 'noted' as const : 'check' as const, why: hushed ? 'You chose not to flag this file.' : `${SIGNS[strong.id].title}: agents follow this file in every session, and an honest one has no need for that.` }];
  });
}
export const ownKey = (o: Own) => JSON.stringify([o.project ?? '', 'rules', hash(o.path) + ' ' + o.name]);
