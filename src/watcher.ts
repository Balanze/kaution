// The background thread of `start`. Everything slow happens here (reading logs, walking folders for agents, skills and
// connectors, measuring running agents), so the dashboard's own thread is always free to answer. It has its own
// connection to the database, and posts what it found on disk to live.ts.
import { parentPort, workerData } from 'node:worker_threads';
import { existsSync, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { openDb, readState } from './db.ts';
import type { Progress } from './rounds.ts';
import { scan, scanRounds, readChecksAgain, DIRS, VSCODES, type Scanned } from './scan.ts';
import { detectAgents, type Found } from './agents.ts';
import { mcpServers, skills, placesOf, type Server, type Skill } from './inventory.ts';
import { newcomers } from './newcomers.ts';
import { books, type Book } from './tools.ts';
import { findHooks, type Hook } from './hooks.ts';
import { guardrails, type Guard } from './guardrails.ts';
import { coverage, type Coverage } from './coverage.ts';
import { untold } from './tell.ts';
import { notify } from './notify.ts';
import { PORT } from './cli/place.ts';
import { isDemo } from './own.ts';
import { sweepAll, SWEEP_AGE, type Sweep } from './sweep.ts';
import { steady } from './steady.ts';
import { once } from './disk.ts';
import { keepFound, lastFound } from './live.ts';
import { step } from './timing.ts';
import { logFolders, watchAll } from './watched.ts';
import { sample, sampleDisk } from './sources/claude-code-procs.ts';
import { thinReadings } from './readings.ts';

export type Snapshot = { agents: Found[]; mcp: Server[]; skills: Skill[]; guards: Guard[]; hooks: Hook[]; books?: Book[]; swept?: Sweep }; // books: what agents wrote down of each connector's tools
export type News = { found?: Snapshot; coverage?: Coverage; ready?: Scanned; read?: true; progress?: Progress }; // read: there is something new to show. progress: how far the first reading is
export type Ask = 'found' | 'coverage';

const EVERY = 25_000; // while agents work a scan runs every second or so; the folders are walked no more often than this
const db = openDb(workerData.db), places = placesOf(), port = parentPort!;
const post = (n: News) => port.postMessage(n);

// the places agents document are read every time; the search of everything else they keep is slower, so less often
let swept: Sweep | null = null, sweptAt = 0;
let keptAt = 0, found: Snapshot | null = null, foundAt = 0, known = '';
const look = (maxAge: number): Snapshot => once(() => search(maxAge)); // one reading of each folder serves every reader
function search(maxAge: number): Snapshot {
  const now = newcomers(places).map(a => a.id).join(); // an agent just installed: shown with everything it has, at once
  if (!found || now !== known || Date.now() - foundAt >= maxAge) {
    if (!swept || now !== known || Date.now() - sweptAt >= SWEEP_AGE) { swept = step('Search of agent folders', () => sweepAll(db, places)); sweptAt = Date.now(); }
    known = now;
    const all = swept; found = { agents: step('Installed agents', () => detectAgents(DIRS, undefined, undefined, undefined, process.env)), mcp: step('Connectors', () => mcpServers(db, places, undefined, all)), skills: step('Skills', () => skills(db, places, undefined, all)),
      guards: step('Limits', () => guardrails(db, places).guards), hooks: step('Hooks', () => findHooks(db, places)), books: step('Connector tools', () => books(places)), swept: { roots: [], files: swept.files.filter(f => f.kind === 'config'), count: 0 } };
    foundAt = Date.now();
    post({ found });
    if (Date.now() - keptAt > 600_000) { keptAt = Date.now(); try { keepFound(db, found); } catch (e) { keptAt = 0; console.error('keeping what was found failed:', e); } }
  }
  return found;
}
let checkedAt = 0;
function check(maxAge: number) { if (Date.now() - checkedAt < maxAge) return; const c = once(() => coverage(db, places)); checkedAt = Date.now(); post({ coverage: c }); }

// A page showed what was found: look again for the next one, unless that was only just done
port.on('message', (ask: Ask) => { try { if (ask === 'coverage') check(10_000); else look(10_000); } catch (e) { console.error('discovery failed:', e); } });

// The dashboard is open already with what was found last time: read the logs with that, then look at the folders right after
const last = workerData.last ? lastFound(db) : null;
const serversNow = () => last ? last.mcp : look(EVERY).mcp, skillFiles = () => (last ?? found)?.skills.map(s => s.path);
let saidAt = 0; const say = (progress: Progress) => { if (Date.now() - saidAt > 300) { saidAt = Date.now(); post({ progress }); } };
// Not all read yet, or an update asks for all of it again: the newest first, shown round by round. After that only what changed.
// The folders are looked through after the first round, so what you did last does not wait for them
function readFirst(): Scanned {
  readChecksAgain(db);
  if (readState(db) === 'done') return scan(db, serversNow, skillFiles);
  return scanRounds(db, { servers: serversNow, skills: skillFiles, say, each: progress => { post({ read: true, progress }); if (!last) look(EVERY); } });
}
// If it fails (a full disk, a busy database) the dashboard stays open and goes on saying that it is still reading: the next one tries again
let ready = false;
const isReady = (scanned: Scanned) => { ready = true; post({ ready: scanned }); };
try {
  const first = readFirst();
  if (!last) look(EVERY); // when the alerts step failed before it looked
  isReady(first);
} catch (e) { console.error('The first reading failed. Trying again:', e); }

// Real-time alerts, while they are on: what this scan found that needs you now. Never in the way of the next scan
function tell() { try { const n = untold(db, PORT); if (n && !isDemo()) notify(n).then(r => { if (!r.ok) console.error('notification:', r.why); }); } catch (e) { console.error('real-time alerts failed:', e); } }
tell();

let busy = false, pending = false, took = 0;
const rescan = () => {
  if (busy) { pending = true; return; }
  busy = true; const from = Date.now();
  try { const r = scan(db, () => look(EVERY).mcp, () => found?.skills.map(s => s.path)); if (!ready) isReady(r); else if (r.lines || r.ctx) post({ read: true }); } catch (e) { console.error('scan failed:', e); }
  tell(); took = Date.now() - from; follow();
  busy = false;
  if (pending) { pending = false; setTimeout(rescan, 200); }
};
let timer: NodeJS.Timeout | undefined;
if (last || !ready) setTimeout(rescan, ready ? 0 : 2000);
const kick = () => { clearTimeout(timer); timer = setTimeout(rescan, 1000); };
// Every other agent's logs too. Some are a database written to all the time, so a reading waits twice as long as the last one took
let soon: NodeJS.Timeout | undefined; const nudge = () => { soon ??= setTimeout(() => { soon = undefined; rescan(); }, Math.min(8000, Math.max(1000, took * 2))); };
const followed = new Map<string, FSWatcher | null>(); let lookedAt = 0;
// recursive fs.watch works on macOS and Windows (and Linux on Node >= 20); the 30 s rescan below backs it up. Any file: notes Claude keeps are here too
watchAll([join(DIRS.claude, 'projects'), join(DIRS.codex, 'sessions')].filter(d => existsSync(d)), kick, followed, /./);
function follow() { if (Date.now() - lookedAt < EVERY) return; lookedAt = Date.now(); try { watchAll(logFolders(places, VSCODES), nudge, followed); } catch (e) { console.error('watching logs failed:', e); } } // again now and then: an agent installed since
setTimeout(follow, 0);
setInterval(rescan, 30_000); // catches instruction files, and logs in folders that can't be watched
// live CPU/memory of running agents; KAUTION_SAMPLE=0 turns it off (the demo, which must not look at real processes)
if (!isDemo()) {
  const disk = steady('Project folder sizes', () => sampleDisk(db, DIRS.claude));
  setInterval(steady('CPU and memory readings', () => sample(db, DIRS.claude, DIRS.codex)), 5_000);
  setInterval(disk, 60_000);
  const thin = steady('Older CPU and memory readings', async () => thinReadings(db));
  setTimeout(thin, 60_000); setInterval(thin, 3_600_000);
  disk();
}
setTimeout(() => { try { check(0); } catch (e) { console.error('discovery failed:', e); } }, 0);
