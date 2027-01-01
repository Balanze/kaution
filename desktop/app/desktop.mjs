// What the app runs to have a dashboard to show. With real-time alerts on, the background one does the watching, so that one is
// started, or replaced when it is from before an update. Else it is "kaution open", unchanged, and it ends with the app.
// The address is not opened in the browser: the app asks the port itself.
import { isOn, refresh, running } from './dist/background.js';
import { run } from './dist/cli/main.js';
import { DB, PORT } from './dist/cli/place.js';
import { openDb } from './dist/db.js';
import { isDemo } from './dist/own.js';

async function inBackground() {
  if (isDemo()) return false;
  const db = openDb(DB);
  try {
    if (!isOn(db)) return false;
    const up = await running(PORT);
    if (up && !up.background) return true; // open in a terminal: it is shown as it is
    await refresh(db, DB, PORT);
  } finally { db.close(); }
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise(r => setTimeout(r, 300))) if (await running(PORT)) return true;
  return false; // it did not start, so it runs here
}

if (!await inBackground()) {
  if (process.platform !== 'win32') process.stdin.on('end', () => process.exit()).resume(); // its input is the app's: it ends when the app does
  const code = await run(['open', '--no-color'], { browse: () => {} });
  if (code >= 0) process.exitCode = code; // below 0: the dashboard, still running
}
