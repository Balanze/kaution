// Installs the built Windows installer as a person would, tries what it put there, and removes it again. It writes to this account's
// programs and sign-in list, so it runs only on a computer that is thrown away after: one of GitHub's (.github/workflows/checks.yml).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HERE = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
const SETUP = join(import.meta.dirname, '..', 'out', 'Kaution-Setup.exe');
const PLACE = join(process.env.LOCALAPPDATA ?? '', 'Kaution');
const LINK = 'HKCU\\Software\\Classes\\kaution\\shell\\open\\command';
const nap = ms => new Promise(r => setTimeout(r, ms));

function run(file, ...args) {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 180_000, shell: file.endsWith('.cmd') });
  return { status: r.status, said: `${r.stdout}${r.stderr}${r.error ?? ''}`.trim() };
}

describe('Kaution-Setup.exe', { skip: !HERE && 'only on one of GitHub’s Windows computers' }, () => {
  test('it installs for this person only, and what it installs works', () => {
    const installed = run(SETUP, '/S');
    assert.equal(installed.status, 0, installed.said);
    assert.ok(existsSync(join(PLACE, 'Kaution.exe')));

    const version = run(join(PLACE, 'app', 'kaution.cmd'), '--version');
    assert.equal(version.status, 0, version.said);
    assert.match(version.said, /\d+\.\d+\.\d+/);

    assert.match(readFileSync(join(PLACE, 'app', 'node-license.txt'), 'utf8'), /Node\.js is licensed/);
    assert.match(readFileSync(join(PLACE, 'app', 'third-party-licenses.txt'), 'utf8'), /^tauri \d/m);
    assert.match(run('reg.exe', 'query', LINK, '/ve').said, /Kaution\.exe/, 'a notification can open its case');
  });

  test('installing again over it works', () => {
    const again = run(SETUP, '/S');
    assert.equal(again.status, 0, again.said);
    assert.equal(run(join(PLACE, 'app', 'kaution.cmd'), '--version').status, 0);
  });

  test('removing it leaves nothing of the app', async () => {
    const removed = run(join(PLACE, 'uninstall.exe'), '/S');
    assert.equal(removed.status, 0, removed.said);
    // The uninstaller goes on from a copy of itself, after the first one has ended
    for (let i = 0; i < 60 && existsSync(PLACE); i++) await nap(500);
    assert.ok(!existsSync(PLACE), 'its folder is gone');
    assert.notEqual(run('reg.exe', 'query', LINK, '/ve').status, 0, 'its address is gone');
  });
});
