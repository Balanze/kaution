// Which parts of the prompt injection rules you muted, kept beside the database in a small file too: the hook that asks first
// (ask-first.ts) must be quick, so it reads this and never the database.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Db } from './db.ts';
import { DEEDS } from './after.ts';
import { SIGNS } from './inject.ts';
import { dataFile } from './own.ts';

export const INJECTION = 'injection';
export const isPart = (id: string) => id in SIGNS || id in DEEDS;
export function mutedParts(db: Db): Set<string> {
  return new Set((db.prepare('SELECT rule FROM alert_rules WHERE muted=1').all() as any[]).map(r => r.rule as string).filter(r => isPart(r) || r === INJECTION));
}
export const mutedFile = (dbFile = dataFile()) => join(dirname(dbFile), 'muted-rules.json');
export function keepMuted(db: Db): void {
  const file = (db.prepare('PRAGMA database_list').all() as any[]).find(d => d.name === 'main')?.file; if (!file) return; // in memory: a test
  const f = mutedFile(file), text = JSON.stringify([...mutedParts(db)].sort()); let was = '[]'; try { was = readFileSync(f, 'utf8'); } catch { /* none yet */ }
  if (was !== text) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
}
export function readMuted(dbFile?: string): Set<string> { try { const l = JSON.parse(readFileSync(mutedFile(dbFile), 'utf8')); return new Set(Array.isArray(l) ? l.map(String) : []); } catch { return new Set(); } }
