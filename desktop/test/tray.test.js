// What the panel is told, from a made-up home and a database in memory or the temp folder. Nothing of this computer is read.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb } from '../../src/db.ts';
import { entryText, keep, pause, pausedUntil } from '../../src/background.ts';
import { appExe, appLink, noteRun } from '../../src/notify.ts';
import { untold } from '../../src/tell.ts';
import { atWork, needsYou, settings, statsOf } from '../../src/tray.ts';

const db = openDb(':memory:'), NOW = Date.now(), MIN = 60_000;
after(() => db.close());
db.prepare("INSERT INTO projects(path) VALUES ('/made-up/shop')").run();
const session = (id, agent, ended, more = {}) => db.prepare('INSERT INTO sessions(id, agent, project_path, title, first_prompt, started, ended, parent_id) VALUES (?,?,?,?,?,?,?,?)')
  .run(id, agent, more.project ?? '/made-up/shop', more.title ?? null, more.prompt ?? 'Fix the checkout', ended - MIN, ended, more.parent ?? null);
const alert = (id, level, sid, at) => db.prepare("INSERT INTO alerts(id, rule, severity, title, detail, session_id, project, first_at, last_at, state, ref, level, event) VALUES (?, 'pipe_shell', 'high', 'A download was run unread', '', ?, '/made-up/shop', ?, ?, 'new', ?, ?, ?)").run(id, sid, at, at, id, level, id);

session('s1', 'claude-code', NOW - MIN, { title: 'Speed up\n the import' }); session('s2', 'brand-new-agent', NOW - 2 * MIN); session('s3', 'codex', NOW - 60 * MIN);
session('helper', 'claude-code', NOW - MIN, { parent: 's1' }); session('s4', 'codex', NOW - 3 * MIN, { project: '(unknown)', prompt: '' });
alert('a1', 'act', 's1', NOW - MIN); alert('a2', 'check', 's1', NOW - MIN); alert('a3', 'act', 's3', NOW - 60 * MIN);

describe('the tray summary', () => {
  test('says what needs you, where and in which session', () => {
    const { total, alerts } = needsYou(db, []);
    assert.equal(total, 2, 'only what needs you now'); assert.equal(alerts[0].title, 'A download was run unread');
    assert.deepEqual([alerts[0].agent, alerts[0].project, alerts[0].session.title, alerts[1].session.id], ['Claude', 'shop', 'Speed up the import', 's3']);
    assert.match(alerts[0].go, /^#\/triage\?id=[0-9a-f]{16}$/);
  });
  test('shows every agent at work, also one nobody has listed, and no helper of a session', () => {
    const { active, more } = atWork(db, NOW);
    assert.deepEqual(active.map(a => a.session.id), ['s1', 's2', 's4']); assert.equal(more, 0);
    assert.equal(active[1].project, 'shop'); assert.ok(active[1].agent); assert.equal(active[2].project, null); assert.equal(active[2].session.title, 'Untitled session');
  });
  test('names the newest session when no agent is at work', () => {
    assert.equal(atWork(db, NOW).last.session.id, 's1'); const quiet = atWork(db, NOW + 60 * MIN);
    assert.deepEqual([quiet.active.length, quiet.more, quiet.last.session.id, quiet.last.project], [0, 0, 's1', 'shop']);
    const none = openDb(':memory:'); assert.equal(atWork(none, NOW).last, null); none.close();
  });
  test('gives Home’s numbers, with Home’s colours', () => {
    const nav = { triage: { act: 2, check: 10 }, real: 0, sensitive: 5, split: { sensitive: { act: 0 } }, access: 0, score: 89 }, today = { sessions: 1, tokens: 10_900_000 };
    const s = statsOf(nav, today); assert.deepEqual([s.triage, s.sensitive, s.access, s.posture], [{ text: '12', tone: 'bad' }, { text: '5', tone: 'warn' }, { text: '0', tone: 'good' }, { text: '89', tone: 'good' }]);
    assert.deepEqual([s.sessions, s.tokens], ['1 session', '10.9M tokens']);
    assert.equal(statsOf({ ...nav, score: null }, today).posture, null, 'no score before every log is read'); assert.equal(statsOf({ ...nav, score: 30 }, today).posture.tone, 'bad');
  });
  test('a pause holds back notifications, not what needs you, and ends by itself', () => {
    keep(db, 'background', 'on'); const until = pause(db, 60, NOW);
    assert.equal(until, NOW + 60 * MIN); assert.equal(settings(db, NOW).paused, until); assert.equal(untold(db, 4747, NOW), null); assert.equal(needsYou(db, []).total, 2);
    assert.equal(pausedUntil(db, NOW + 61 * MIN), null); assert.equal(pause(db, 0, NOW), null);
    assert.match(untold(db, 4747, NOW).title, /A download was run unread/);
    for (const bad of [-1, 1.5, 'x', 9999]) assert.throws(() => pause(db, bad, NOW));
  });
  test('a notification opens the app only where the app is', () => {
    assert.equal(appLink('http://localhost:4747/#/triage?id=ab', true), 'kaution://open/#/triage?id=ab'); assert.equal(appLink('http://localhost:4747/#/triage', false), 'http://localhost:4747/#/triage');
    const yes = () => true, mac = join('Kaution.app', 'Contents', 'MacOS', 'Kaution');
    assert.equal(appExe(join('K', 'app'), 'win32', yes), join('K', 'Kaution.exe')); assert.equal(appExe(join('Kaution.app', 'Contents', 'Resources', 'app'), 'darwin', yes), mac);
    assert.equal(appExe('npm', 'win32', () => false), null); assert.equal(appExe('npm', 'linux', yes), null);
  });
  test('on a Mac the app shows the notification itself, and starts when you sign in', () => {
    const note = { title: 'A "title"', body: 'Claude in shop.', link: 'http://localhost:4747/#/triage?id=ab' }, own = noteRun(note, 'darwin', {}, '/Applications/Kaution.app/Contents/MacOS/Kaution');
    assert.deepEqual([own.args, own.env], [['--tell'], { KAUTION_TITLE: note.title, KAUTION_BODY: note.body, KAUTION_LINK: 'kaution://open/#/triage?id=ab' }]);
    assert.equal(noteRun(note, 'darwin', {}, null).file, '/usr/bin/osascript');
    const entry = entryText('darwin', '/Applications/Kaution.app/Contents/MacOS/Kaution', ['--hidden'], 'com.kaution.app');
    assert.match(entry, /<string>com\.kaution\.app<\/string>[^]*MacOS\/Kaution<\/string><string>--hidden<\/string>/); assert.doesNotMatch(entry, /Background/);
    assert.match(entryText('darwin', 'node', ['x']), /com\.kaution\.background[^]*<string>Background<\/string>/);
  });
});
