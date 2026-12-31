import type { Db } from './db.ts';
import { SECRET, SENSITIVE_PII, PII } from './detect.ts';
import { reviewsOf, dataRef, HIDDEN } from './reviews.ts';

export const SENS = ['Public', 'Internal', 'Confidential', 'Restricted'];
export const PRIV = ['None', 'PII', 'Sensitive-PII', 'Secrets'];

export function autoLabel(types: Iterable<string>): { sens: string; priv: string } {
  let sens = 1, priv = 0; // default Internal / None
  for (const t of types) {
    if (SECRET.has(t)) { sens = Math.max(sens, 3); priv = Math.max(priv, 3); }
    else if (SENSITIVE_PII.has(t)) { sens = Math.max(sens, 2); priv = Math.max(priv, 2); }
    else if (PII.has(t)) { sens = Math.max(sens, 2); priv = Math.max(priv, 1); }
  }
  return { sens: SENS[sens], priv: PRIV[priv] };
}

// Recompute 'auto' labels from findings; rows with label_source='user' are never touched.
export function recomputeLabels(db: Db): void {
  const types = new Map<string, string[]>();
  const said = reviewsOf(db, 'data');
  // Only test data you confirmed, or a value you marked a false alert, stops counting, never a guess; and not '***', which stands for any short value.
  for (const r of db.prepare(`SELECT DISTINCT f.session_id, f.type, f.masked, s.project_path FROM findings f LEFT JOIN sessions s ON s.id=f.session_id
    WHERE f.masked='***' OR NOT EXISTS (SELECT 1 FROM purposes p WHERE p.project=coalesce(s.project_path, '') AND p.type=f.type AND p.masked=f.masked AND p.purpose='test')`).all() as any[])
    if (r.masked === HIDDEN || said.get(dataRef(r.project_path, r.type, r.masked))?.verdict !== 'false') (types.get(r.session_id) ?? types.set(r.session_id, []).get(r.session_id)!).push(r.type);
  const upd = db.prepare("UPDATE sessions SET label_sens=?, label_priv=? WHERE id=? AND label_source='auto'");
  db.exec('BEGIN IMMEDIATE');
  try {
  for (const s of db.prepare('SELECT id FROM sessions').all() as any[]) {
    const l = autoLabel(types.get(s.id) ?? []);
    upd.run(l.sens, l.priv, s.id);
  }
  // project = max over its sessions (after user overrides on sessions)
  const projUpd = db.prepare("UPDATE projects SET label_sens=?, label_priv=? WHERE path=? AND label_source='auto'");
  for (const p of db.prepare('SELECT path FROM projects').all() as any[]) {
    let sens = 1, priv = 0;
    for (const s of db.prepare('SELECT label_sens, label_priv FROM sessions WHERE project_path=?').all(p.path) as any[]) {
      sens = Math.max(sens, SENS.indexOf(s.label_sens));
      priv = Math.max(priv, PRIV.indexOf(s.label_priv));
    }
    projUpd.run(SENS[sens], PRIV[priv], p.path);
  }
  db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; } // an open transaction would block every later scan
}

export function setLabel(db: Db, scope: 'session' | 'project', id: string, sens: string | null, priv: string | null): void {
  const table = scope === 'session' ? 'sessions' : 'projects';
  const key = scope === 'session' ? 'id' : 'path';
  if (sens === null) { // reset to auto
    db.prepare(`UPDATE ${table} SET label_source='auto' WHERE ${key}=?`).run(id);
  } else {
    if (!SENS.includes(sens) || !PRIV.includes(priv!)) throw new Error('bad label');
    db.prepare(`UPDATE ${table} SET label_sens=?, label_priv=?, label_source='user' WHERE ${key}=?`).run(sens, priv, id);
  }
  recomputeLabels(db);
}
