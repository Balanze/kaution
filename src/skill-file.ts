// One skill in full, for the Skill library: its file as text, what its heading block sets, and what else is in its folder.
// The caller only passes a skill the library lists, so no other file on this computer can be asked for.
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { redact } from './detect.ts';
import { front, type Skill } from './inventory.ts';
import { isDir, walk } from './sources/generic.ts';

const MAX = 200_000, FILES = 200;
export type SkillFile = { text: string; cut: boolean; sets: [string, string][]; files: string[]; more: number; folder: string; members?: { name: string; about: string; path: string }[]; error?: string };
export function skillFile(s: Skill): SkillFile {
  const folder = isDir(s.path) ? s.path : dirname(s.path), all = walk(folder, () => true, 4).filter(f => f !== s.path), out = { files: all.slice(0, FILES), more: Math.max(0, all.length - FILES), folder };
  if (s.pack) { // many skills in one: named, each opened on its own
    const head = (f: string) => { try { return front(readFileSync(f, 'utf8').slice(0, 8000)); } catch { return {} as Record<string, string>; } };
    const l = walk(folder, n => n === 'SKILL.md', 6);
    return { text: '', cut: false, sets: [], ...out, files: [], more: 0, members: l.slice(0, 1000).map(f => { const h = head(f); return { name: redact(h.name || basename(dirname(f))), about: redact(h.description ?? '').slice(0, 300), path: f }; }) };
  }
  let t = '', error: string | undefined;
  try { if (statSync(s.path).size > 8 << 20) error = 'This file is too big to show here. Open it in your editor.'; else t = readFileSync(s.path, 'utf8').replace(/^\uFEFF/, ''); } catch { error = 'This file could not be read. It may have just been moved or removed.'; }
  const sets = Object.entries(front(t.slice(0, 8000))).filter(([k, v]) => k !== 'name' && k !== 'description' && v).map(([k, v]) => [k, redact(v).slice(0, 1000)] as [string, string]);
  const body = t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  return { text: redact(body.slice(0, MAX)), cut: body.length > MAX, sets, ...out, files: out.files.map(f => join(folder, relative(folder, f))), ...(error ? { error } : {}) };
}
