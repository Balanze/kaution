// Reading folders and settings files, each once per pass. Many readers (skills, connectors, hooks, limits, the sweep) look in the
// same folders, and asking the disk again each time was most of what a start waited for. Inside once(), the first answer
// serves the rest; outside it every call reads the disk. A pass never waits for anything, so nothing is older than the pass.
import { lstatSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, type Dirent, type Stats } from 'node:fs';
import { join } from 'node:path';

// For the log readers, which must see a log written a moment ago: read each time, never kept for the pass. A folder that is gone or
// closed to us counts as empty, so one of them never stops the reading of the rest.
export const namesIn = (dir: string): string[] => {
  try { return readdirSync(dir); } catch { return []; }
};
export function filesUnder(dir: string): string[] {
  let found: Dirent[];
  try { found = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return found.flatMap(e => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return filesUnder(path);
    return e.isFile() ? [path] : [];
  });
}
// 0 when it is gone or can't be looked at
export const sizeOf = (path: string): number => {
  try { return statSync(path).size; } catch { return 0; }
};

// Deletes a file, or a folder with everything in it; one that is not there is fine. Not rmSync: on Windows, in some versions of
// Node 24, it does nothing and says nothing when the path has a letter such as "ë". A link is deleted, never what it points to.
export function remove(path: string): void {
  try {
    if (!lstatSync(path).isDirectory()) { unlinkSync(path); return; }
    for (const name of readdirSync(path)) remove(join(path, name));
    rmdirSync(path);
  } catch (e: any) { if (e?.code !== 'ENOENT') throw e; }
}

type Pass = { dirs: Map<string, Dirent[] | null>; stats: Map<string, Stats | null>; texts: Map<string, string | null> };
let pass: Pass | null = null;
export function once<T>(look: () => T): T {
  if (pass) return look();
  pass = { dirs: new Map(), stats: new Map(), texts: new Map() };
  try { return look(); } finally { pass = null; }
}
const keep = <T>(m: Map<string, T> | undefined, k: string, read: () => T): T => {
  if (!m) return read();
  let v = m.get(k); if (v === undefined) m.set(k, v = read()); return v;
};
// null: not there, or can't be read
export const entries = (d: string): Dirent[] | null => keep(pass?.dirs, d, () => { try { return readdirSync(d, { withFileTypes: true }); } catch { return null; } });
export const statOf = (p: string): Stats | null => keep(pass?.stats, p, () => { try { return statSync(p); } catch { return null; } });
export const fileText = (f: string): string | null => keep(pass?.texts, f, () => { try { return readFileSync(f, 'utf8'); } catch { return null; } });
