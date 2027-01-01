// Runs the built Kaution.exe itself, as a person would, on made-up homes in the temp folder. Never on this computer's own data, port or
// sign-in list. Windows open for a moment. Run "npm run build" first.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeDemoHome } from './demo.ts';

const BUILT = join(import.meta.dirname, '..', 'tauri', 'target', 'release'), EXE = join(BUILT, 'Kaution.exe'), FILES = join(BUILT, 'app');
const homeAt = new Map(), homes = [], running = new Set(), nap = ms => new Promise(r => setTimeout(r, ms));
async function until(f, what, ms = 45_000) { for (const end = Date.now() + ms; Date.now() < end; await nap(150)) { const v = await f(); if (v) return v; } throw new Error('Waited too long: ' + what); }

function place(port, demo = true) {
  const home = mkdtempSync(join(tmpdir(), 'kaution-exe-')); homes.push(home); if (demo) makeDemoHome(home, 20);
  const local = join(home, 'AppData', 'Local'); mkdirSync(local, { recursive: true });
  const env = { SystemRoot: process.env.SystemRoot, SystemDrive: process.env.SystemDrive, TEMP: process.env.TEMP, TMP: process.env.TMP, HOME: home, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: join(home, 'AppData', 'Roaming'),
    ProgramFiles: join(home, 'Program Files'), CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), COPILOT_HOME: join(home, '.copilot'),
    KAUTION_DB: join(home, '.kaution', 'audit.db'), KAUTION_PORT: String(port), KAUTION_SAMPLE: '0', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' };
  homeAt.set(port, home);
  // The dashboard's own node looks for reg.exe and PowerShell in a folder that is not there, in every case: whatever a test does, it
  // can't write a sign-in entry on this computer, notify, or look at real processes. Set once node is up, as it can't start without
  env.NODE_OPTIONS = `--import=data:text/javascript,process.env.SystemRoot=${encodeURIComponent(JSON.stringify(join(home, 'none')))}`; env.PATH = join(home, 'none');
  return { home, env, port };
}
function start(file, args, env) {
  const p = spawn(file, args, { env, stdio: 'ignore' }); running.add(p); p.done = new Promise(r => p.on('exit', c => { running.delete(p); r(c); })); return p;
}
const ended = (p, ms = 20_000) => Promise.race([p.done, nap(ms).then(() => 'still running')]);
const get = (port, path) => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(20_000) }).then(r => r.json()).catch(() => null);
const meta = port => get(port, '/api/meta');
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const close = p => until(() => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${p.pid}).CloseMainWindow()`], { encoding: 'utf8' }).stdout.trim() === 'True', 'the window to close');

// A page of the app, asked of the page itself: the panel, or the dashboard's window
// The window's own browser picks a free port to be asked on, and writes it in its folder
async function pages(port) {
  try {
    const chosen = readFileSync(join(homeAt.get(port), '.kaution', 'window', 'EBWebView', 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const all = await fetch(`http://127.0.0.1:${chosen}/json`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json());
    return all.filter(x => x.type === 'page');
  } catch {
    return []; // not open yet, or closed
  }
}
const isPanel = x => x.url.includes('panel.html');
async function page(port, pick, what) {
  const t = await until(async () => (await pages(port)).find(pick), what).catch(async e => {
    const open = (await pages(port)).map(x => x.url).join(', ') || 'none';
    throw new Error(`${e.message}. Pages open: ${open}. Dashboard: ${JSON.stringify(await meta(port))}`);
  });
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }); let n = 0; const wait = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); wait.get(d.id)?.(d.result); };
  const ask = (method, params = {}) => new Promise(r => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const run = async e => (await ask('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, userGesture: true }))?.result?.value;
  return { run, text: () => run('document.body.innerText'), press: words => run(`[...document.querySelectorAll('button')].find(b => b.innerText.includes(${JSON.stringify(words)})).click()`), end: () => ws.close(),
    shot: async file => writeFileSync(file, Buffer.from((await ask('Page.captureScreenshot')).data, 'base64')) };
}
const panel = port => page(port, isPanel, 'the panel');
// The window first holds the page shown while Kaution starts, which may ask the app things. The dashboard may not, so wait until it is there
async function dashboard(port) {
  const ours = `http://localhost:${port}`, w = await page(port, x => x.url.startsWith(`${ours}/`), 'the dashboard in its window');
  await until(() => w.run(`location.origin === ${JSON.stringify(ours)} && document.readyState === 'complete'`), 'the dashboard to be loaded'); return w;
}
after(async () => {
  for (const p of running) p.kill();
  await nap(2500);
  for (const h of homes) try { rmSync(h, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { console.error('left behind: ' + h); }
});

describe('Kaution.exe', { concurrency: true, skip: process.platform !== 'win32' && 'only on Windows' }, () => {
  test('the panel says what needs you, with project and session, and one click opens it', async () => {
    const h = place(4811), app = start(EXE, [], h.env), w = await dashboard(h.port); await until(() => w.run(`document.querySelector('main')?.innerText.length > 200`), 'Home');
    await until(async () => (await meta(h.port))?.reading === false, 'the logs to be read');
    const tray = await until(async () => { const t = await get(h.port, '/api/tray'); return t?.total && t; }, 'something that needs you'), one = tray.alerts.find(a => a.session && a.project);
    assert.equal(tray.total, (await get(h.port, '/api/nav')).triage.act, 'the same number as Triage'); assert.ok(one, 'an alert with its project and session');
    const p = await panel(h.port), words = await until(async () => { const t = await p.text(); return t.includes('need') && t; }, 'the panel to be drawn');
    for (const said of [one.title, one.project, `Session: ${one.session.title}`]) assert.ok(words.includes(said), said);
    if (process.env.KAUTION_SHOTS) await p.shot(join(process.env.KAUTION_SHOTS, 'panel.png'));

    await p.press(one.title); await until(() => w.run(`location.hash === ${JSON.stringify(one.go)}`), 'the case to open');
    await until(() => w.run(`document.querySelector('main').innerText.includes(${JSON.stringify(one.title)})`), 'the case to be shown');
    if (process.env.KAUTION_SHOTS) { await nap(1500); await w.shot(join(process.env.KAUTION_SHOTS, 'case.png')); }
    w.end(); p.end(); app.kill();
  });

  test('the dashboard’s window gets nothing of the app, and shows nothing else', async () => {
    const h = place(4812, false), app = start(EXE, [], h.env), w = await dashboard(h.port); await until(() => w.run(`!!document.querySelector('main')`), 'Home');
    for (const [name, args] of [['now', {}], ['act', { what: 'hide' }], ['fit', { height: 90 }], ['plugin:event|emit', { event: 'now', payload: {} }]])
      assert.match(String(await w.run(`(async () => { try { await (window.__TAURI_INTERNALS__?.invoke(${JSON.stringify(name)}, ${JSON.stringify(args)}) ?? Promise.reject('not there')); return 'allowed'; } catch (e) { return 'refused: ' + e; } })()`)), /^refused/, name);
    await w.run(`window.open('file:///C:/Windows/win.ini'); location.href = 'file:///C:/Windows/win.ini'; 1`); await nap(700);
    assert.equal((await pages(h.port)).filter(x => !isPanel(x)).length, 1); assert.equal(await w.run('location.origin'), `http://localhost:${h.port}`);

    // a notification's address, as Windows hands it over: a second start that only tells the first
    assert.equal(await ended(start(EXE, ['kaution://open/#/guardrails'], h.env)), 0); await until(() => w.run(`location.hash === '#/guardrails'`), 'the place it names');
    assert.equal(await ended(start(EXE, ['kaution://open/#/a"<b'], h.env)), 0); await until(() => w.run(`location.hash === '#/'`), 'Home, for one that names no page');

    // closing the window leaves the icon and the watching; opening again brings it back where it was
    w.end(); await close(app); await until(async () => !(await pages(h.port)).some(x => !isPanel(x)), 'the window to go'); await nap(500); assert.ok(alive(app.pid)); assert.ok(await meta(h.port));
    assert.match(readFileSync(join(h.home, '.kaution', 'window.txt'), 'utf8'), /^-?\d+ -?\d+ \d+ \d+ [01]$/);
    assert.equal(await ended(start(EXE, [], h.env)), 0); (await dashboard(h.port)).end();
    // ended by force it still leaves nothing running
    app.kill(); await until(async () => !await meta(h.port), 'the dashboard to stop', 10_000);
  });

  test('pausing, and what it says when nothing is watching', async () => {
    const h = place(4813, false), app = start(EXE, ['--hidden'], h.env), p = await panel(h.port);
    await until(async () => /Nothing needs you/.test(await p.text()), 'the calm panel', 60_000); assert.equal((await pages(h.port)).length, 1, 'no window at sign-in');
    const db = new DatabaseSync(h.env.KAUTION_DB); db.prepare("INSERT OR REPLACE INTO settings VALUES ('background', 'on')").run();
    await until(async () => /Pause 1 hour/.test(await p.text()), 'the pause button'); await p.press('Pause 1 hour');
    await until(async () => /Notifications are paused until/.test(await p.text()), 'the pause'); const left = (await get(h.port, '/api/tray')).paused - Date.now(); assert.ok(left > 58 * 60_000 && left <= 3_600_000);
    await p.press('Resume'); await until(async () => /Watching your agents/.test(await p.text()), 'it to go on'); assert.equal((await get(h.port, '/api/tray')).paused, null); db.close();
    p.end(); app.kill();
  });

  test('a background one goes on when the app ends, and the app says when it is gone', async () => {
    const h = place(4814, false), first = start(EXE, ['--hidden'], h.env); await until(() => meta(h.port), 'the dashboard', 60_000); first.kill(); await until(async () => !await meta(h.port), 'it to stop');
    const db = new DatabaseSync(h.env.KAUTION_DB); db.prepare("INSERT OR REPLACE INTO settings VALUES ('background', 'on')").run(); db.close();
    const back = start(join(FILES, 'node.exe'), ['--disable-warning=ExperimentalWarning', join(FILES, 'dist', 'at-signin.js')], h.env); assert.equal((await until(() => meta(h.port), 'the background one')).background, true);
    const app = start(EXE, [], h.env); (await dashboard(h.port)).end(); const p = await panel(h.port); await until(async () => /Watching your agents/.test(await p.text()), 'the panel');
    p.end(); app.kill(); await app.done; await nap(1000); assert.ok(alive(back.pid)); assert.equal((await meta(h.port)).background, true);
    const again = start(EXE, ['--hidden'], h.env), q = await panel(h.port); await until(async () => /Watching your agents/.test(await q.text()), 'the panel again'); back.kill();
    await until(async () => /isn’t watching/.test(await q.text()), 'it to say so'); await q.press('Start watching'); await until(async () => /Watching your agents/.test(await q.text()), 'it to start again'); q.end(); again.kill();
  });

  test('says why when the dashboard can’t start', async () => {
    const h = place(4815, false), other = createServer((q, r) => { r.statusCode = 404; r.end(); }); await new Promise(r => other.listen(h.port, '127.0.0.1', r));
    const app = start(EXE, [], h.env), w = await page(h.port, x => !isPanel(x), 'the window'); await until(async () => /could not start[^]*Port 4815 is already in use/.test(await w.text()), 'the reason');
    w.end(); app.kill(); other.close();
  });
});

test('the program files hold no test data, types or source maps', { skip: process.platform !== 'win32' && 'only on Windows' }, () => {
  const r = spawnSync(process.execPath, ['-e', `const{readdirSync}=require('fs');console.log(readdirSync(process.argv[1],{recursive:true}).join('\\n'))`, FILES], { encoding: 'utf8' }).stdout.split(/\r?\n/).filter(Boolean);
  assert.ok(existsSync(join(FILES, 'dist', 'tray.js'))); assert.deepEqual(r.filter(f => /\.map$|demo|\.test\./.test(f) || f.endsWith('.ts') && !/claude-band/.test(f)), []);
});
