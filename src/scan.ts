// One scan: read what is new in every agent's logs, then refresh labels, stories and alerts. Used by `start`'s background
// thread (watcher.ts), and by the one-shot commands.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { allRead, readState, settleFindings, type Db } from './db.ts';
import { inRounds, nextStep, progress, ROUNDS, type Progress } from './rounds.ts';
import type { Dirs } from './sensitive.ts';
import { scanClaude } from './sources/claude-code.ts';
import { scanCodex } from './sources/codex.ts';
import { scanAntigravity } from './sources/antigravity.ts';
import { scanCopilot } from './sources/copilot.ts';
import { scanOthers } from './sources/others.ts';
import { scanNewcomers } from './newcomers.ts';
import { extraHomes } from './homes.ts';
import { runAlerts } from './alerts.ts';
import { readOwn } from './own-rules.ts';
import { measureKept } from './kept.ts';
import { settleGone } from './gone.ts';
import { mcpServers, placesOf, type Server } from './inventory.ts';
import { sweepAll, SWEEP_AGE } from './sweep.ts';
import { snapshotContext } from './context.ts';
import { recomputeLabels } from './labels.ts';
import { sealQuietly } from './chain.ts';
import { once } from './disk.ts';
import { step as timedStep, taken, type Step } from './timing.ts';
import { saveStories } from './story.ts';
import { vscodeUserDir, vscodeUserDirs, copilotHome } from './platform.ts';

export const DIRS: Dirs = { claude: process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), codex: process.env.CODEX_HOME ?? join(homedir(), '.codex'),
  gemini: join(homedir(), '.gemini'), copilot: copilotHome(), vscode: vscodeUserDir() };
export const VSCODES = [...new Set([DIRS.vscode, ...vscodeUserDirs()])]; // Copilot chats in VS Code, Insiders and VSCodium

// Sessions of Copilot, Codex and Claude Code started by another tool with a home of their own (homes.ts)
export const scanHomes = (db: Db, w: Parameters<typeof extraHomes>[0]) => extraHomes(w, (db.prepare("SELECT path FROM projects WHERE path NOT LIKE '(%'").all() as any[]).map(r => r.path)).map(h => h.agent === 'copilot' ? scanCopilot(db, [], h.dir) : h.agent === 'codex' ? scanCodex(db, h.dir) : scanClaude(db, h.dir));

// Once, when the dashboard starts: logs read before test results were (checks.ts) are read again for them. Ids keep everything
// else as it is. Not from an agent's own Kaution MCP, which may run while an older dashboard is still reading.
export function readChecksAgain(db: Db): void {
  if (db.prepare("SELECT 1 FROM ingest_state WHERE file='~checks:2'").get()) return;
  if (readState(db) === 'first') db.exec("INSERT OR IGNORE INTO ingest_state VALUES ('~checks:2', 1)"); // begun with this version or later, so read for them already
  else db.exec("BEGIN IMMEDIATE; DELETE FROM ingest_state; INSERT INTO ingest_state VALUES ('~checks:2', 1); COMMIT");
}

type Read = { files: number; lines: number; touched: Set<string> };
const together = (l: Read[]): Read => ({ files: l.reduce((n, r) => n + r.files, 0), lines: l.reduce((n, r) => n + r.lines, 0), touched: new Set(l.flatMap(r => [...r.touched])) });

export type Scanned = { files: number; lines: number; ctx: number; ms: number; steps?: Step[] };
// servers: the connectors set up now, for the alert rules; read from disk unless the caller has them
// One pass over the disk (disk.ts): looking for new agents, reading their logs and listing what is set up go through the same folders
// skills: the SKILL.md files there are, when the caller has looked
export const scan = (db: Db, servers?: () => Server[], skills?: () => string[] | undefined): Scanned => once(() => scanAll(db, servers, skills));
// The first reading, and the one an update asks for: every log, the newest first (rounds.ts). each: after every round but the
// last, when what was read so far can be shown. rounds: only so many of them; the next reading goes on from there.
export function scanRounds(db: Db, o: { servers?: () => Server[]; skills?: () => string[] | undefined; say?: (p: Progress) => void; each?: (p: Progress) => void; rounds?: number } = {}): Scanned & { progress: Progress } {
  const first = readState(db) === 'first', t = Date.now(), out: Scanned[] = [];
  return once(() => inRounds(o.say ?? null, round => {
    for (const [i, r] of ROUNDS.slice(0, o.rounds ?? ROUNDS.length).entries()) {
      round(r, () => out.push(scanAll(db, i ? o.servers : () => [], o.skills, i < ROUNDS.length - 1 ? { alerts: first } : undefined)));
      if (i < ROUNDS.length - 1) o.each?.(progress());
    }
    const steps = new Map<string, number>(); for (const s of out) for (const [n, ms] of s.steps ?? []) steps.set(n, (steps.get(n) ?? 0) + ms);
    return { files: out.at(-1)!.files, lines: out.reduce((n, s) => n + s.lines, 0), ctx: out.reduce((n, s) => n + s.ctx, 0), ms: Date.now() - t, steps: [...steps], progress: progress() };
  }));
}
// part: a round with more to come. What depends on every log waits for the last: which sessions are gone, which old findings are
// no longer there. alerts: raise what is found already, when nothing was recorded before that a half reading could put wrong
function scanAll(db: Db, servers: () => Server[] = () => mcpServers(db, placesOf(), undefined, sweepAll(db, placesOf(), SWEEP_AGE)), skills: () => string[] | undefined = () => undefined, part?: { alerts: boolean }): Scanned {
  const t = Date.now(); taken(); const step = <T>(name: string, work: () => T): T => { nextStep(); return timedStep(name, work); };
  // One agent's logs failing as a whole must not stop the others'. What depends on every log then waits for a scan where all were read
  let whole = true;
  const logs = (name: string, work: () => Read): Read => { try { return step(name, work); } catch (e) { whole = false; console.error(`${name} could not be read:`, e); return { files: 0, lines: 0, touched: new Set() }; } };
  const fresh = logs('Agents with no reader of their own', () => scanNewcomers(db, placesOf())); // first: Copilot's own reader has the last word on its app's project names
  const all = [fresh, logs('Claude Code logs', () => scanClaude(db, DIRS.claude)), logs('Codex logs', () => scanCodex(db, DIRS.codex)), logs('Antigravity logs', () => scanAntigravity(db, DIRS.gemini)), logs('Copilot logs', () => scanCopilot(db, VSCODES, DIRS.copilot)),
    logs('Logs of other agents', () => scanOthers(db)), logs('Agents started by other tools', () => together(scanHomes(db, placesOf())))];
  const touched = new Set(all.flatMap(a => [...a.touched])), sum = (ctx: number): Scanned => ({ files: all.reduce((n, a) => n + a.files, 0), lines: all.reduce((n, a) => n + a.lines, 0), ctx, ms: Date.now() - t, steps: taken() });
  if (part) {
    step('Labels', () => recomputeLabels(db)); step('Session summaries', () => saveStories(db, touched));
    if (part.alerts) try { step('Alerts', () => runAlerts(db, servers())); } catch (e) { console.error('alerts failed:', e); }
    return sum(0);
  }
  if (whole) step('Findings', () => settleFindings(db));
  const ctx = step('Instruction files', () => snapshotContext(db, DIRS.claude, DIRS.codex, { gemini: DIRS.gemini, copilot: DIRS.copilot }));
  step('Labels', () => recomputeLabels(db)); // cheap; also picks up findings from late context attribution
  try { step('Lines still in your files', () => measureKept(db)); } catch (e) { console.error('measuring what was kept failed:', e); }
  if (whole) try { step('Deleted sessions', () => settleGone(db, DIRS.claude)); } catch (e) { console.error('looking for deleted sessions failed:', e); }
  step('Session summaries', () => saveStories(db, touched));
  try { const now = servers(); try { step('Rules files and skills', () => readOwn(db, skills())); } catch (e) { console.error('reading rules files failed:', e); } step('Alerts', () => runAlerts(db, now)); } catch (e) { console.error('alerts failed:', e); }
  step('Audit chain', () => sealQuietly(db)); // everything just recorded joins the audit chain
  if (whole) allRead(db);
  return sum(ctx);
}
