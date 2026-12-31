// What the system starts when you sign in (background.ts): the dashboard and the watching, with no window. When KAUTION is open in
// a terminal it waits for that one to end and takes over, so there is always one and never two.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { joinPath } from './paths.ts';

const kept = process.argv[2];
if (kept) try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(kept, 'utf8')).env ?? {})) process.env[k] = k === 'PATH' ? joinPath(process.env.PATH, String(v), delimiter) : String(v); } catch { process.exit(0); } // turned off, or KAUTION's folder is gone: nothing to do
// There is no window to say what went wrong in, so the last of it is kept beside the database
const said: string[] = [], note = (...a: unknown[]) => { said.push(`${new Date().toISOString()} ${a.map(x => x instanceof Error ? x.stack : String(x)).join(' ')}`); if (said.length > 200) said.shift(); if (kept) try { writeFileSync(join(dirname(kept), 'background.log'), said.join('\n') + '\n'); } catch { /* no room, or no right to */ } };
console.error = note; process.on('uncaughtException', e => { note(e); process.exit(1); });

// only now, as these look at the variables set above when they are loaded
const { role, running, isOn } = await import('./background.ts'), { DB, PORT } = await import('./cli/place.ts'), { openDb } = await import('./db.ts'), { run } = await import('./cli/main.ts');
role.background = true;
// Both can start at the same moment, as at the first start, and the other had the port first. A new one of this waits for it, as
// this one is already watching and there must be one that does. Anything else on that port is not waited for
role.taken = async () => {
  if (await running(PORT)) spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  else note(`Port ${PORT} is used by another program, so KAUTION can't run in the background. KAUTION_PORT sets another.`);
  process.exit(0);
};
for (;;) { const up = await running(PORT); if (!up) break; if (up.background) process.exit(0); await new Promise(r => setTimeout(r, 5000)); }
{ const db = openDb(DB), on = isOn(db); db.close(); if (!on) process.exit(0); }
await run(['start', '--no-color']);
