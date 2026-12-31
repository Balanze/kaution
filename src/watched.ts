// The folders every agent's logs are in, so a step is seen when it is written and not at the next reading (watcher.ts): the
// agents with a reader, those that write another's logs, and new ones nobody listed. Only folders that are there.
import { watch, type FSWatcher } from 'node:fs';
import { dirname, join } from 'node:path';
import { statOf } from './disk.ts';
import type { Places } from './inventory.ts';
import { newcomers } from './newcomers.ts';
import { under } from './paths.ts';
import { ctxOf } from './sources/generic.ts';
import { CLAUDE_LIKE, PROVIDERS } from './sources/others.ts';

const LOG = /\.(?:jsonl?|ndjson|log|zstd?|db|sqlite3?|vscdb)(?:-wal)?$/i, MOST = 80;
export function logFolders(w: Places, vscodes: string[] = []): string[] {
  const c = ctxOf(w.home, w.os, w.env), out: string[] = [], add = (p: string) => { const s = statOf(p); if (s) out.push(s.isDirectory() ? p : dirname(p)); };
  for (const [p] of [...PROVIDERS, ...CLAUDE_LIKE].flatMap(a => { try { return a.roots(c); } catch { return []; } })) add(p);
  add(join(w.copilot, 'session-state')); add(join(w.gemini, 'antigravity')); add(join(w.gemini, 'antigravity-cli'));
  for (const v of vscodes) { add(join(v, 'workspaceStorage')); add(join(v, 'globalStorage', 'emptyWindowChatSessions')); }
  for (const a of newcomers(w)) { for (const d of new Set(a.logs.map(dirname))) add(d); for (const e of a.engines) add(join(e.home, e.kind === 'claude' ? 'projects' : e.kind === 'codex' ? 'sessions' : 'session-state')); }
  // one that holds another is enough; never the whole home folder
  const own = [...new Set(out)].filter(d => d !== w.home && !under(w.home, d)); return own.filter(d => !own.some(o => o !== d && under(d, o))).slice(0, MOST);
}
// Watches what is not watched yet. seen: a log there was written. which: the files that count. Safe to call again and again, as new
// agents turn up. A folder that can't be watched, or goes away while it is, is left to the reading every 30 seconds: it never throws
export function watchAll(folders: string[], seen: () => void, on: Map<string, FSWatcher | null>, which = LOG): void {
  for (const d of folders) {
    if (on.has(d)) continue;
    try { const w = watch(d, { recursive: true }, (_, f) => { if (!f || which.test(String(f))) seen(); }); w.on('error', () => { on.set(d, null); try { w.close(); } catch { /* gone */ } }); on.set(d, w); } catch { on.set(d, null); } // too many, or not allowed: the reading every 30 seconds has it
  }
}
