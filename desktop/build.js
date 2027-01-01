// Makes the Windows installer, or on a Mac the disk image. First the dashboard (this repo's src and web), built by its own script and laid
// out as the npm package is, with the Node running this, in build/app. Then the app around it (tauri/), by Tauri. --release refuses code that is not committed.
// --pack stops after the first part, which is enough for "cargo test".
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { rustLicences } from './licences.js';

const root = import.meta.dirname, app = join(root, 'app'), from = join(root, '..'), crate = join(root, 'tauri'), build = join(root, 'build'), out = join(root, 'out');
const fail = m => { console.error(m); process.exit(1); };
const mac = process.platform === 'darwin', node = mac ? 'node' : 'node.exe';
if (!mac && (process.platform !== 'win32' || process.arch !== 'x64')) fail('The Windows app is built on 64-bit Windows with an x64 Node, and the Mac app on a Mac.');
const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));

const git = (...a) => { try { return execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const commit = git('rev-parse', '--short', 'HEAD') ?? 'unknown', clean = git('status', '--porcelain') === '', changed = clean ? '' : ', with changes not committed';
// Node's own download has its LICENSE: beside node.exe, or above bin/node
const licence = [join(app, 'node-license.txt'), join(dirname(process.execPath), mac ? '..' : '.', 'LICENSE')].find(f => existsSync(f) && /Node\.js is licensed/.test(readFileSync(f, 'utf8')));
if (process.argv.includes('--release')) {
  if (!clean) fail('This repo has changes that are not committed. Commit them, then build the release.');
  if (!licence) fail('app/node-license.txt is missing: Node\'s LICENSE must go with it.');
}

// Built on a copy, so nothing is written beside the sources
const copy = join(build, 'source'), pack = join(build, 'app');
rmSync(build, { recursive: true, force: true });
for (const f of ['src', 'web', 'scripts', 'bin', 'package.json']) cpSync(join(from, f), join(copy, f), { recursive: true });
execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(copy, 'scripts', 'build.ts')], { stdio: 'inherit' });

// Laid out as the npm package is, as its files find each other by where they are
mkdirSync(pack, { recursive: true });
for (const f of ['dist', 'web', 'bin', 'package.json']) cpSync(join(copy, f), join(pack, f), { recursive: true });
copyFileSync(join(from, 'LICENSE'), join(pack, 'LICENSE'));
for (const f of mac ? ['desktop.mjs', 'kaution'] : ['desktop.mjs', 'leave.mjs', 'kaution.cmd']) copyFileSync(join(app, f), join(pack, f));
copyFileSync(process.execPath, join(pack, node));
if (mac) for (const f of [node, 'kaution']) chmodSync(join(pack, f), 0o755);
if (licence) copyFileSync(licence, join(pack, 'node-license.txt'));
else console.warn('app/node-license.txt is missing. Add Node\'s LICENSE there before you give the app to anyone.');
writeFileSync(join(pack, 'built-from.txt'), `KAUTION ${version}, commit ${commit}${changed}\nNode ${process.version} ${process.arch}\n`);
// Cargo may not be on the PATH when Rust was only just installed
const env = { ...process.env, PATH: [join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'bin'), process.env.PATH].join(delimiter) };
writeFileSync(join(pack, 'third-party-licenses.txt'), rustLicences(crate, env));
if (process.argv.includes('--pack')) process.exit();

execFileSync(process.execPath, [join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'build', '--config', JSON.stringify({ version })], { cwd: crate, env, stdio: 'inherit' });
const kind = mac ? 'dmg' : 'nsis', made = join(crate, 'target', 'release', 'bundle', kind), setup = readdirSync(made).find(f => f.includes(`_${version}_`) && f.endsWith(mac ? '.dmg' : '-setup.exe'));
if (!setup) fail(`Nothing was made in ${made}.`);
mkdirSync(out, { recursive: true });
const result = join(out, mac ? `Kaution-Mac-${process.arch === 'arm64' ? 'Apple-silicon' : 'Intel'}.dmg` : 'Kaution-Setup.exe'); copyFileSync(join(made, setup), result);
console.log(`${result}: ${(statSync(result).size / 1048576).toFixed(0)} MB, KAUTION ${version} from ${commit}${changed}`);
