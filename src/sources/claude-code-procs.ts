// Live resource usage of running Claude Code and Codex sessions and everything they spawned.
// Mac: ps, lsof and du. Windows: one PowerShell CIM query per sample (Windows has no ps or lsof), and a folder walk for du.
// shortcut: children that start and exit between samples are missed, and per-process disk
// I/O bytes aren't collected (macOS needs proc_pid_rusage via a native helper); upgrade with hooks or a Swift helper.
import { readdirSync, readFileSync } from 'node:fs';
import { opendir, lstat } from 'node:fs/promises';
import { WIN } from '../paths.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import type { Db } from '../db.ts';
import { runningRollouts } from './codex.ts';
import { turn } from '../turns.ts';

const run = promisify(execFile);

export type Proc = { pid: number; ppid: number; cpu: number; rss: number; sec: number; comm: string };
export type Live = { pid: number; sessionId: string; cwd: string };

// ps writes 12.5 as "12,5" where the system's language does
const decimal = (text: string): number => parseFloat(text.replace(',', '.'));

// ps TIME: "mm:ss.cc", "hh:mm:ss" or "d-hh:mm:ss"
export function cpuSeconds(t: string): number {
  const [d, rest] = t.includes('-') ? t.split('-') : ['0', t];
  return rest.split(':').reduce((acc, p) => acc * 60 + decimal(p), 0) + +d * 86400;
}

export function parsePs(out: string): Map<number, Proc> {
  const m = new Map<number, Proc>();
  for (const line of out.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6) continue;
    const p = { pid: +f[0], ppid: +f[1], cpu: decimal(f[2]), rss: +f[3], sec: cpuSeconds(f[4]), comm: f.slice(5).join(' ') };
    m.set(p.pid, p);
  }
  return m;
}

// Only *.json: the sibling *.key files must never be read.
export function liveSessions(claudeDir: string): Live[] {
  const dir = join(claudeDir, 'sessions');
  const out: Live[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const f of names) {
    if (!f.endsWith('.json')) continue;
    try {
      const o = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      if (o.pid && o.sessionId) out.push({ pid: o.pid, sessionId: o.sessionId, cwd: o.cwd });
    } catch { /* being written */ }
  }
  return out;
}

export function tree(procs: Map<number, Proc>, root: number): Proc[] {
  const kids = new Map<number, Proc[]>();
  for (const p of procs.values()) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)!).push(p);
  const out: Proc[] = [];
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop()!;
    const p = procs.get(pid);
    if (!p) continue;
    out.push(p);
    for (const k of kids.get(pid) ?? []) stack.push(k.pid);
  }
  return out;
}

// "/usr/local/bin/claude" or "claude.exe" → "claude"
const base = (c: string) => c.split(/[\\/]/).pop()!.replace(/\.exe$/i, '');

// Windows: one line per process, "pid,ppid,working set bytes,CPU time in 100 ns,name". The name goes last: it may hold a comma.
export const CIM = "Get-CimInstance Win32_Process | ForEach-Object { '{0},{1},{2},{3},{4}' -f $_.ProcessId,$_.ParentProcessId,$_.WorkingSetSize,($_.KernelModeTime+$_.UserModeTime),$_.Name }";
export function parseCim(out: string): Map<number, Proc> {
  const m = new Map<number, Proc>();
  for (const line of out.split(/\r?\n/)) {
    const f = line.split(','), comm = f.slice(4).join(',').trim();
    if (f.length < 5 || !/^\d+$/.test(f[0]) || !comm) continue;
    // %CPU isn't in the query: it is worked out from the CPU time used between two samples (cpuPercent)
    m.set(+f[0], { pid: +f[0], ppid: +f[1], cpu: 0, rss: Math.round(+f[2] / 1024), sec: +f[3] / 1e7, comm });
  }
  return m;
}
// Fill in %CPU from CPU seconds used since the last sample, as ps would show it.
export function cpuPercent(procs: Map<number, Proc>, seen: Map<number, number>, seconds: number): void {
  if (!seen.size || seconds <= 0) return;
  for (const p of procs.values()) {
    const before = seen.get(p.pid);
    if (before != null && p.sec >= before) p.cpu = Math.round((p.sec - before) / seconds * 1000) / 10;
  }
}
// Claude Code installed with npm runs as node.exe on Windows (only macOS and Linux show the name it gives itself).
const AGENT = WIN ? /^(claude|codex|node)$/i : /^(claude|codex)/;

export function rollup(procs: Map<number, Proc>, live: Live[]) {
  // the name check guards against a stale file whose pid now belongs to something else
  return live.filter(l => AGENT.test(base(procs.get(l.pid)?.comm ?? ''))).map(l => {
    const t = tree(procs, l.pid);
    const kids = t.slice(1);
    return {
      sessionId: l.sessionId, pids: t.map(p => p.pid),
      cpu: t.reduce((a, p) => a + p.cpu, 0), sec: Math.round(t.reduce((a, p) => a + p.sec, 0) * 100) / 100,
      rss: t.reduce((a, p) => a + p.rss, 0), children: kids.length,
      commands: [...new Set(kids.map(p => base(p.comm)))].sort().slice(0, 20).join(', '),
    };
  });
}

// CPU used since the last sample, per process: a parent's own counter loses a child's time when the child
// exits, and restarts from zero on resume. `seen` is empty on our first sample, when time used earlier is unknown.
export function cpuDelta(procs: Map<number, Proc>, pids: number[], seen: Map<number, number>): number {
  if (!seen.size) return 0;
  return pids.reduce((sum, pid) => {
    const now = procs.get(pid)!.sec, before = seen.get(pid) ?? 0;
    return sum + (now >= before ? now - before : now); // lower means the pid was reused
  }, 0);
}

const seen = new Map<number, number>();

// One Codex process can serve many sessions, so its usage belongs to one only while that is the only one in a turn.
// `open`: the files each process has open, as `lsof -Fpn` prints them.
export function codexLive(running: { path: string; sessionId: string }[], open: string): Live[] {
  const held = new Map<number, Set<string>>();
  let pid = 0;
  for (const l of open.split('\n')) {
    if (l[0] === 'p') pid = +l.slice(1);
    const r = l[0] === 'n' && running.find(x => x.path === l.slice(1));
    if (r) (held.get(pid) ?? held.set(pid, new Set()).get(pid)!).add(r.sessionId);
  }
  return [...held].filter(([, s]) => s.size === 1).map(([pid, [sessionId]]) => ({ pid, sessionId, cwd: '' }));
}

// Windows has no lsof: a Codex process is known to serve a session only when one Codex runs and one session is in a turn.
export function codexAlone(running: { sessionId: string }[], procs: Map<number, Proc>): Live[] {
  const codex = (p?: Proc) => !!p && base(p.comm).toLowerCase() === 'codex';
  const top = [...procs.values()].filter(p => codex(p) && !codex(procs.get(p.ppid))); // npm's codex.exe runs under node
  return running.length === 1 && top.length === 1 ? [{ pid: top[0].pid, sessionId: running[0].sessionId, cwd: '' }] : [];
}

async function liveCodex(db: Db, codexDir: string, procs: Map<number, Proc>): Promise<Live[]> {
  const running = runningRollouts(codexDir);
  const pids = [...procs.values()].filter(p => base(p.comm).toLowerCase() === 'codex').map(p => p.pid);
  if (!running.length || !pids.length) return [];
  const cwd = db.prepare('SELECT project_path FROM sessions WHERE id=?');
  if (WIN) return codexAlone(running, procs).map(l => ({ ...l, cwd: (cwd.get(l.sessionId) as any)?.project_path }));
  // lsof exits 1 when any of the processes has just gone, and still prints the rest
  const { stdout } = await run('lsof', ['-a', '-p', pids.join(','), '-Fpn'], { maxBuffer: 16 << 20, timeout: 4000 }).catch(e => ({ stdout: e.stdout ?? '' }));
  return codexLive(running, stdout).map(l => ({ ...l, cwd: (cwd.get(l.sessionId) as any)?.project_path }));
}

let codexNow: Live[] = [];
let lastAt = 0;

const SLOWEST = 20_000; // a busy computer can take many seconds to list its programs; watcher.ts never runs two at once
async function processes(): Promise<Map<number, Proc>> {
  if (!WIN) return parsePs((await run('ps', ['-axo', 'pid,ppid,%cpu,rss,time,comm'], { maxBuffer: 16 << 20, timeout: SLOWEST, env: { ...process.env, LC_ALL: 'C' } })).stdout);
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CIM], { maxBuffer: 16 << 20, timeout: SLOWEST, windowsHide: true });
  return parseCim(stdout);
}

export async function sample(db: Db, claudeDir: string, codexDir: string): Promise<number> {
  const procs = await processes();
  const ins = db.prepare('INSERT INTO resource_samples VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const now = Date.now();
  if (WIN) cpuPercent(procs, seen, (now - lastAt) / 1000);
  lastAt = now;
  codexNow = await liveCodex(db, codexDir, procs);
  const live = [...liveSessions(claudeDir), ...codexNow];
  const rows = rollup(procs, live);
  // all or none: when the database is busy the next reading covers this one's CPU time too (seen stays as it was)
  if (rows.length) turn(db, () => { for (const r of rows) ins.run(r.sessionId, now, r.cpu, r.sec, r.rss, r.children, r.commands, cpuDelta(procs, r.pids, seen)); });
  seen.clear();
  for (const p of procs.values()) seen.set(p.pid, p.sec);
  return rows.length;
}

// Project folder size per live session: first value is the baseline, then updated.
export async function sampleDisk(db: Db, claudeDir: string): Promise<void> {
  const upd = db.prepare('UPDATE sessions SET du_start_kb=coalesce(du_start_kb, ?1), du_last_kb=?1 WHERE id=?2');
  const ensure = db.prepare('INSERT OR IGNORE INTO sessions(id, project_path) VALUES (?, ?)');
  for (const l of [...liveSessions(claudeDir), ...codexNow]) {
    if (!l.cwd) continue;
    try {
      const kb = WIN ? await folderKb(l.cwd, Date.now() + 30_000) : parseInt((await run('du', ['-sk', l.cwd], { timeout: 30_000 })).stdout);
      ensure.run(l.sessionId, l.cwd);
      upd.run(kb, l.sessionId);
    } catch { /* unreadable dir or timeout: skip this round */ }
  }
}

// du -sk for Windows: the size of the files in a folder, in KB. Links and junctions aren't followed
// (pnpm and worktrees use them), and it gives up at `deadline`, as du would on its timeout.
export async function folderKb(dir: string, deadline = Infinity): Promise<number> {
  let bytes = 0;
  const stack = [dir];
  while (stack.length) {
    if (Date.now() > deadline) throw new Error('timed out');
    const d = stack.pop()!;
    let it;
    try { it = await opendir(d); } catch { continue; } // no access: skipped, as du skips it
    for await (const e of it) {
      const p = join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) try { bytes += (await lstat(p)).size; } catch { /* gone */ }
    }
  }
  return Math.ceil(bytes / 1024);
}
