// Run by the uninstaller, before the files go: stops the background Kaution and takes its sign-in entries away. Only those that start
// these very files: the npm package may have its own. Your records and choices stay, so installing again goes on as it was.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { stop } from './dist/background.js';
import { PORT } from './dist/cli/place.js';

const reg = (...a) => spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), a, { encoding: 'utf8', windowsHide: true }).stdout ?? '';
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', home = join(import.meta.dirname, '..').toLowerCase();
const ours = ['KAUTION', 'KAUTION app'].filter(name => reg('query', RUN, '/v', name).toLowerCase().includes(home + '\\'));
for (const name of ours) reg('delete', RUN, '/v', name, '/f');
if (ours.includes('KAUTION')) {
  reg('delete', 'HKCU\\Software\\Classes\\AppUserModelId\\KAUTION', '/f');
  await stop(PORT);
}
