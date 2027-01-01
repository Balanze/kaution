// Real-time alerts: KAUTION kept running in the background, and started when you sign in. One switch for all of it. While it is
// off nothing is told as it happens (tell.ts), even with the dashboard open.
// npm only puts files on the computer, so the system's own sign-in list starts it: Run in the registry on Windows,
// LaunchAgents on a Mac, autostart on Linux. That entry is ours alone, and off takes it away.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remove } from './disk.ts';
import type { Db } from './db.ts';
import { starter } from './band.ts';
import { isDemo } from './own.ts';
import { appExe, named, regRun } from './notify.ts';

// ---------- Kept answers ----------
export const setting = (db: Db, key: string): string | null => (db.prepare('SELECT value FROM settings WHERE key=?').get(key) as any)?.value ?? null;
export const keep = (db: Db, key: string, value: string) => { db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(key, value); };
export const isOn = (db: Db) => setting(db, 'background') === 'on';
// Notifications can be held back for a while. Everything is still watched and recorded, and shown where you look
export const pausedUntil = (db: Db, now = Date.now()): number | null => { const until = Number(setting(db, 'paused_until')); return until > now ? until : null; };
export const MAX_PAUSE = 24 * 60;
export function pause(db: Db, minutes: unknown, now = Date.now()): number | null {
  const m = Number(minutes); if (!Number.isInteger(m) || m < 0 || m > MAX_PAUSE) throw new Error(`Notifications can be paused for up to ${MAX_PAUSE} minutes.`);
  keep(db, 'paused_until', String(m ? now + m * 60_000 : 0)); return pausedUntil(db, now);
}

// ---------- The sign-in entry ----------
type Env = Record<string, string | undefined>;
export type Sys = { os: NodeJS.Platform; home: string; env: Env; reg: (args: string[]) => void; has: (args: string[]) => boolean };
export const system = (): Sys => ({ os: process.platform, home: homedir(), env: process.env, reg: regRun, has: a => spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), a, { windowsHide: true, stdio: 'ignore' }).status === 0 });
const ENTRY = fileURLToPath(new URL('./at-signin.ts', import.meta.url)), RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', ID = 'com.kaution.background', APP_ID = 'com.kaution.app';
// What is run: node, a file of ours, and the file that keeps what was set by hand (another database, port or agent folder) and your PATH
export const signin = (dbFile: string) => { const l = starter(); return { node: l.command, args: [ENTRY, join(dirname(dbFile), 'background.json')], env: l.env }; };
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), quoted = (s: string) => `"${s.replace(/([\\"`$])/g, '\\$1')}"`.replace(/%/g, '%%').replace(/\\/g, '\\\\');
export const entryFile = (s: Sys) => s.os === 'win32' ? null : s.os === 'darwin' ? join(s.home, 'Library', 'LaunchAgents', `${ID}.plist`) : join(s.env.XDG_CONFIG_HOME || join(s.home, '.config'), 'autostart', 'kaution.desktop');
export function entryText(os: NodeJS.Platform, node: string, args: string[], id = ID): string {
  const all = [node, ...args];
  if (os === 'win32') return `conhost.exe --headless ${all.map(w => `"${w}"`).join(' ')}`; // headless: a program for the terminal, with no window
  if (os === 'darwin') return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${id}</string>\n<key>ProgramArguments</key><array>${all.map(w => `<string>${xml(w)}</string>`).join('')}</array>\n<key>RunAtLoad</key><true/>\n${id === ID ? '<key>ProcessType</key><string>Background</string>\n' : ''}</dict></plist>\n`;
  return `[Desktop Entry]\nType=Application\nName=KAUTION\nComment=Real-time alerts about your coding agents\nExec=${all.map(quoted).join(' ')}\nTerminal=false\nNoDisplay=true\n`;
}
// The desktop app's icon starts with the watching, so the two go on and off together
const APP_RUN = 'KAUTION app';
export const appFile = (s: Sys) => s.os === 'darwin' ? join(s.home, 'Library', 'LaunchAgents', `${APP_ID}.plist`) : null;
export const hasEntry = (s: Sys) => { const f = entryFile(s); return f ? existsSync(f) : s.has(['query', RUN, '/v', 'KAUTION']); };
function addEntry(s: Sys, dbFile: string) {
  const { node, args, env } = signin(dbFile), f = entryFile(s), app = appExe(), af = appFile(s), text = entryText(s.os, node, args);
  // The system starts it with a short PATH of its own, on a Mac without Homebrew's folder: agents found by their program would go missing
  const PATH = s.env.PATH ?? s.env.Path, kept = PATH ? { ...env, PATH } : env;
  mkdirSync(dirname(dbFile), { recursive: true }); writeFileSync(args[1], JSON.stringify({ env: kept }, null, 2));
  if (f) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); if (af && app) writeFileSync(af, entryText(s.os, app, ['--hidden'], APP_ID)); } else { s.reg(['add', RUN, '/v', 'KAUTION', '/t', 'REG_SZ', '/d', text, '/f']); s.reg(named.args); if (app) s.reg(['add', RUN, '/v', APP_RUN, '/t', 'REG_SZ', '/d', `"${app}" --hidden`, '/f']); }
}
function dropEntry(s: Sys, dbFile: string) {
  const f = entryFile(s), af = appFile(s); if (f) { remove(f); if (af) remove(af); }
  else { if (hasEntry(s)) s.reg(['delete', RUN, '/v', 'KAUTION', '/f']); if (s.has(['query', RUN, '/v', APP_RUN])) s.reg(['delete', RUN, '/v', APP_RUN, '/f']); if (s.has(['query', named.undo[1]])) s.reg(named.undo); }
  remove(join(dirname(dbFile), 'background.json'));
}

// ---------- The running one ----------
// background: true in the program the entry starts (at-signin.ts). taken: what it does when the port went to another meanwhile
export const role: { background: boolean; taken?: () => Promise<never> } = { background: false };
// Which code this is: the version, and the newest change to it, so an update or a pulled clone is told apart
const here = dirname(fileURLToPath(import.meta.url));
export const stamp = (() => { let made: string | null = null; return () => made ??= (() => { let at = 0; for (const f of readdirSync(here, { recursive: true }) as string[]) if (/\.(ts|js|json)$/.test(f)) at = Math.max(at, statSync(join(here, f)).mtimeMs); let v = ''; try { v = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version; } catch { /* the time will do */ } return `${v}:${Math.floor(at)}`; })(); })();
export type Up = { background: boolean; stamp: string | null } | null;
export const running = (port: number, wait = 1500): Promise<Up> => fetch(`http://127.0.0.1:${port}/api/meta`, { signal: AbortSignal.timeout(wait) }).then(async r => { const m = r.ok ? await r.json() as any : null; return m?.device ? { background: !!m.background, stamp: m.stamp ?? null } : null; }).catch(() => null);
const nap = (ms: number) => new Promise(r => setTimeout(r, ms));
// Asked over its own address. Only one that says it is ours and in the background is, so nothing else is ever stopped
export async function stop(port: number): Promise<boolean> {
  if (!(await running(port))?.background) return false;
  await fetch(`http://127.0.0.1:${port}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-kaution': '1' }, body: '{}', signal: AbortSignal.timeout(3000) }).catch(() => null);
  for (let i = 0; i < 40; i++) { if (!(await running(port, 500))) return true; await nap(100); }
  return false;
}
export type Start = (node: string, args: string[], env: Record<string, string>) => void;
const launchIt: Start = (node, args, env) => { const p = spawn(node, args, { env: { ...process.env, ...env }, detached: true, stdio: 'ignore', windowsHide: true, cwd: homedir() }); p.on('error', () => {}); p.unref(); };

// The made-up demo and the tests must never reach this computer's own sign-in list
const real = (env: Env) => { if (isDemo(env)) throw new Error('Real-time alerts can’t be turned on or off here: this is a demo.'); };
export async function turnOn(db: Db, dbFile: string, port: number, s = system(), start = launchIt): Promise<void> {
  if (s.env === process.env) real(s.env);
  addEntry(s, dbFile);
  // what is there already is not news: only what happens from now on is told
  if (!isOn(db)) db.prepare("INSERT OR IGNORE INTO alerts_told(id, event, at) SELECT id, event, ? FROM alerts").run(Date.now());
  keep(db, 'background', 'on');
  if (!(await running(port))?.background) { const { node, args, env } = signin(dbFile); start(node, args, env); }
}
// stopIt: false from the dashboard, which may be this very program and would close under the person using it
export async function turnOff(db: Db, dbFile: string, port: number, s = system(), stopIt = true): Promise<void> {
  if (s.env === process.env) real(s.env);
  keep(db, 'background', 'off'); dropEntry(s, dbFile); if (stopIt) await stop(port);
}
// When a person runs kaution: a background one that ended is started again, and one from before an update is replaced
export async function refresh(db: Db, dbFile: string, port: number, start = launchIt, s = system()): Promise<'same' | 'started' | 'updated'> {
  if (!isOn(db) || isDemo(s.env)) return 'same';
  const up = await running(port), { node, args, env } = signin(dbFile); if (up && (!up.background || up.stamp === stamp())) return 'same';
  if (up && !await stop(port)) return 'same';
  addEntry(s, dbFile); start(node, args, env); return up ? 'updated' : 'started';
}
