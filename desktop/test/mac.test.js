// Installs the built disk image on a Mac and uses the app as a person would. It turns on real-time alerts for real and writes made-up
// agents' logs in the home folder, so it runs only on a Mac that is thrown away after: one of GitHub's (.github/workflows/checks.yml).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { makeDemoHome } from './demo.ts';

const HERE = process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true', home = homedir();
const APP = '/Applications/Kaution.app', EXE = join(APP, 'Contents', 'MacOS', 'Kaution'), FILES = join(APP, 'Contents', 'Resources', 'app');
const SHOTS = join(import.meta.dirname, '..', 'out', 'shots'), URL = 'http://127.0.0.1:4747', agents = join(home, 'Library', 'LaunchAgents');
const entries = ['com.kaution.background', 'com.kaution.app'].map(id => join(agents, `${id}.plist`)), gui = `gui/${userInfo().uid}`;
const nap = ms => new Promise(r => setTimeout(r, ms));
async function until(f, what, ms = 60_000) { for (const end = Date.now() + ms; Date.now() < end; await nap(200)) { const v = await f(); if (v) return v; } throw new Error('Waited too long: ' + what); }
const run = (file, ...args) => { const r = spawnSync(file, args, { encoding: 'utf8', timeout: 60_000 }); return { ...r, said: `${r.stdout}${r.stderr}`.trim() }; };
const get = path => fetch(URL + path, { signal: AbortSignal.timeout(20_000) }).then(r => r.json()).catch(() => null);
const post = (path, body) => fetch(URL + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-kaution': '1' }, body: JSON.stringify(body), signal: AbortSignal.timeout(50_000) }).then(async r => ({ ok: r.ok, ...await r.json() }));
const meta = () => get('/api/meta');
const shot = async (name, wait = 2000) => { await nap(wait); const r = run('/usr/sbin/screencapture', '-x', join(SHOTS, `${name}.png`)); if (r.status) console.error(`no picture of ${name}: ${r.said}`); };
const start = (exe, args = []) => { const p = spawn(exe, args, { stdio: 'inherit' }); p.done = new Promise(r => p.on('exit', c => r(c))); return p; };
const ended = p => Promise.race([p.done, nap(20_000).then(() => 'still running')]);

// GitHub's Macs may have these on, which makes the panel solid and keeps the logo still
const look = () => run('osascript', '-l', 'JavaScript', '-e', `ObjC.import('AppKit'); const w = $.NSWorkspace.sharedWorkspace; JSON.stringify({ solid: w.accessibilityDisplayShouldReduceTransparency, still: w.accessibilityDisplayShouldReduceMotion })`).said;
// A real press of the mouse: in the middle of Kaution's icon, or at a place on the screen
const click = place => run('osascript', '-l', 'JavaScript', '-e', `ObjC.import('CoreGraphics'); let at = ${JSON.stringify(place ?? null)};
  if (!at) { const i = Application('System Events').processes.byName('Kaution').menuBars[1].menuBarItems[0], [x, y] = i.position(), [w, h] = i.size(); at = [x + w / 2, y + h / 2]; }
  for (const kind of [$.kCGEventMouseMoved, $.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp]) { $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), kind, $.CGPointMake(...at), $.kCGMouseButtonLeft)); delay(0.08); } at.join()`).said;
// How many windows of Kaution are on the screen, its icon left out
const windows = () => +run('osascript', '-l', 'JavaScript', '-e', `ObjC.import('CoreGraphics'); ObjC.bindFunction('CFMakeCollectable', ['id', ['void *']]);
  ObjC.deepUnwrap($.CFMakeCollectable($.CGWindowListCopyWindowInfo(1, 0))).filter(w => w.kCGWindowOwnerName === 'Kaution' && w.kCGWindowBounds.Height > 60).length`).said;
// Presses the newest notification, or one of its buttons, as a person would. Says what was there, as this differs by macOS version
const notification = button => run('osascript', '-l', 'JavaScript', '-e', `const p = Application('System Events').processes.byName('NotificationCenter'), seen = []; let done = false;
  for (const w of p.windows()) for (const e of w.entireContents()) { let acts = []; try { acts = e.actions(); } catch { continue; }
    let name = ''; try { name = [e.role(), e.name(), e.description()].join('/'); } catch { /* it has none */ }
    const said = acts.map(a => { try { return a.description() || a.name(); } catch { return '?'; } }); if (said.length) seen.push(name + ' [' + said.join(', ') + ']');
    const i = ${JSON.stringify(button)} ? said.findIndex(s => s === ${JSON.stringify(button)}) : said.findIndex((s, n) => acts[n].name() === 'AXPress');
    if (!done && i >= 0) { acts[i].perform(); done = true; } else if (!done && ${JSON.stringify(button)} && name.includes('/' + ${JSON.stringify(button)})) { e.click(); done = true; } }
  (done ? 'pressed' : 'not found') + ': ' + seen.join(' | ')`).said;
// Bright stripes behind the panel, to see how much of them comes through
function wallpaper() {
  const w = 1024, h = 768, colours = [[40, 90, 230], [240, 140, 20], [30, 170, 90], [200, 40, 160]], file = join(tmpdir(), 'stripes');
  const pixels = Buffer.alloc(w * h * 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels.set(colours[Math.floor((x + y) / 90) % 4], (y * w + x) * 3);
  writeFileSync(`${file}.ppm`, Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), pixels]));
  const made = run('sips', '-s', 'format', 'png', `${file}.ppm`, '--out', `${file}.png`), set = run('osascript', '-e', `tell application "System Events" to tell every desktop to set picture to "${file}.png"`);
  if (made.status || set.status) console.error(`no stripes: ${made.said} ${set.said}`);
}

describe('Kaution.app', { skip: !HERE && 'only on one of GitHub’s Macs' }, () => {
  let app, disk;
  before(() => {
    mkdirSync(SHOTS, { recursive: true }); makeDemoHome(home, 20);
    console.log(`as found: ${look()}`);
    for (const key of ['reduceTransparency', 'reduceMotion']) { const r = run('defaults', 'write', 'com.apple.universalaccess', key, '-bool', 'false'); if (r.status) console.error(r.said); }
    run('killall', 'cfprefsd'); run('killall', 'SystemUIServer'); run('killall', 'Dock'); wallpaper(); spawnSync('sleep', ['3']); console.log(`after changing them: ${look()}`);
    const out = join(import.meta.dirname, '..', 'out'), dmg = readdirSync(out).find(f => f.endsWith('.dmg'));
    disk = /\/Volumes\/.*$/m.exec(execFileSync('hdiutil', ['attach', '-nobrowse', join(out, dmg)], { encoding: 'utf8' }))[0].trim();
  });
  after(() => { app?.kill('SIGKILL'); });

  test('from the disk image, it asks to be moved first and starts nothing', async () => {
    const p = start(join(disk, 'Kaution.app', 'Contents', 'MacOS', 'Kaution')); await shot('from-disk-image', 6000);
    assert.equal(await meta(), null); p.kill('SIGKILL'); await p.done;
    execFileSync('ditto', [join(disk, 'Kaution.app'), APP]); execFileSync('hdiutil', ['detach', '-force', disk]);
  });
  test('the app is whole, and Node’s licence is with it', () => {
    const v = run('codesign', '--verify', '--deep', '--strict', APP); assert.equal(v.status, 0, v.said);
    assert.match(readFileSync(join(FILES, 'node-license.txt'), 'utf8'), /Node\.js is licensed/); assert.match(readFileSync(join(FILES, 'third-party-licenses.txt'), 'utf8'), /^tauri \d/m);
    console.log(run('codesign', '-dvv', APP).said); console.log(run('codesign', '-dvv', join(FILES, 'node')).said);
    // Only for a release: signed by Apple's rules and checked by Apple, so it opens without a warning
    if (process.env.APPLE_SIGNING_IDENTITY) { const a = run('spctl', '--assess', '--type', 'execute', '-vv', APP); console.log(a.said); assert.equal(a.status, 0, a.said); assert.match(a.said, /Notarized Developer ID/); assert.equal(run('xcrun', 'stapler', 'validate', APP).status, 0); }
    const c = run(join(FILES, 'kaution'), '--version'); assert.equal(c.status, 0, c.said); assert.match(c.said, /\d+\.\d+\.\d+/);
  });
  test('the panel has what needs you and Home’s numbers', async () => {
    app = start(EXE); await until(meta, 'the dashboard'); await until(async () => (await meta())?.reading === false, 'the logs to be read', 120_000);
    const tray = await until(async () => { const t = await get('/api/tray'); return t?.total && t.stats?.posture && t; }, 'the numbers', 90_000), nav = await get('/api/nav');
    assert.equal(tray.total, nav.triage.act); assert.equal(tray.stats.triage.text, String(nav.triage.act + nav.triage.check)); assert.ok(tray.last?.session.title);
    await shot('dashboard', 4000);
    assert.equal(await ended(start(EXE, ['--panel'])), 0); await shot('panel-light', 4000);
    run('osascript', '-e', 'tell application "System Events" to tell appearance preferences to set dark mode to true');
    assert.equal(await ended(start(EXE, ['--panel'])), 0); await shot('panel-dark', 4000);
  });
  test('a "kaution:" address opens its page', async () => { assert.equal(run('open', 'kaution://open/#/guardrails').status, 0); await shot('link', 4000); });
  test('real-time alerts start at sign-in, go on without the app, and leave nothing when turned off', async () => {
    assert.ok((await post('/api/live', { part: 'background', on: true })).ok); assert.equal((await get('/api/tray')).on, true);
    for (const f of entries) { assert.ok(existsSync(f), f); assert.equal(run('plutil', '-lint', f).status, 0); assert.match(readFileSync(f, 'utf8'), /\/Applications\/Kaution\.app\//); }
    await shot('asks-to-notify', 5000); console.log(`allowing it: ${notification('Allow')}`); await shot('allowed', 1500);
    const note = spawnSync(EXE, ['--tell'], { encoding: 'utf8', timeout: 45_000, env: { ...process.env, KAUTION_TITLE: 'A made-up alert', KAUTION_BODY: 'Claude in shop.', KAUTION_LINK: 'kaution://open/#/triage' } });
    console.log(`the app's own notification: ${note.status === 0 ? 'shown' : `not shown (${note.stderr.trim()})`}`); await shot('notification', 1500);
    if (note.status) writeFileSync(join(SHOTS, 'notification.log'), [run('sh', '-c', 'ps ax | grep -iE "notif|usernoted" | grep -v grep').said, run('log', 'show', '--last', '2m', '--style', 'compact', '--predicate', '(process CONTAINS "usernoted" OR process CONTAINS "NotificationCenter") AND eventMessage CONTAINS[c] "kaution"').said.slice(-20_000)].join('\n\n'));
    if (note.status === 0) { console.log(`a click on it: ${notification('')}`); await shot('notification-clicked', 3000); }
    const told = await post('/api/live-test', {}); assert.ok(told.ok, JSON.stringify(told));

    app.kill('SIGKILL'); await app.done; // by force: its dashboard ends too, and the background one takes over
    await until(async () => (await meta())?.background === true, 'the background one to take over', 30_000);
    app = start(EXE, ['--hidden']); await nap(4000); assert.equal((await meta()).background, true);
    for (const dark of [true, false]) {
      run('osascript', '-e', `tell application "System Events" to tell appearance preferences to set dark mode to ${dark}`);
      assert.equal(await ended(start(EXE, ['--panel'])), 0); await shot(`stripes-${dark ? 'dark' : 'light'}`, 3000); await shot(`stripes-${dark ? 'dark' : 'light'}-later`, 300);
    }
    const now = async (n, what) => { await nap(1200); assert.equal(windows(), n, what); };
    await now(1, 'the panel is open'); run('osascript', '-e', 'tell application "System Events" to key code 53'); await now(0, 'Escape closes it');
    click(); await now(1, 'a click on the icon opens it'); await shot('after-click', 300); click(); await now(0, 'another closes it');
    click(); await now(1, 'and it opens again'); click([200, 400]); await now(0, 'a click elsewhere closes it');
    app.kill('SIGKILL'); await app.done; await nap(1500); assert.equal((await meta()).background, true, 'it goes on without the app');

    await post('/api/stop', {}); await until(async () => !await meta(), 'it to stop');
    for (const f of entries) { const r = run('launchctl', 'bootstrap', gui, f); assert.equal(r.status, 0, r.said); } // as at sign-in
    await until(async () => (await meta())?.background === true, 'the sign-in entry to start it'); assert.ok(run('pgrep', '-f', `${EXE} --hidden`).said, 'the icon starts too');
    assert.ok((await post('/api/live', { part: 'background', on: false })).ok); for (const f of entries) assert.ok(!existsSync(f), f);
    for (const id of ['com.kaution.app', 'com.kaution.background']) run('launchctl', 'bootout', `${gui}/${id}`);
    await until(async () => !await meta(), 'everything to end', 20_000); assert.equal(run('pgrep', '-f', APP).said, '');
  });
});
