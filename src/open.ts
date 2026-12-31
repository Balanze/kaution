// Opens a folder or file named on a page, on this computer: a folder in the file manager, a text file in the text editor,
// anything else picked out in its folder. Nothing is ever run: a script opens as text, and a program is only shown.
import { spawn } from 'node:child_process';
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, win32 } from 'node:path';

export type Opened = { ok: true; how: 'folder' | 'file' | 'shown'; path: string };
export type Runner = (file: string, args: string[], verbatim: boolean) => void;
const start: Runner = (file, args, verbatim) => { const p = spawn(file, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: verbatim }); p.on('error', () => {}); p.unref(); };

// Text, by its first 8 KB: no zero bytes, unless it says it is UTF-16.
function isText(path: string): boolean {
  const b = Buffer.alloc(8192), f = openSync(path, 'r');
  try { const n = readSync(f, b, 0, b.length, 0), h = b.subarray(0, n); return (n > 1 && ((h[0] === 0xff && h[1] === 0xfe) || (h[0] === 0xfe && h[1] === 0xff))) || !h.includes(0); } finally { closeSync(f); }
}

export function openPath(asked: unknown, { home = homedir(), os = process.platform as NodeJS.Platform, run = start } = {}): Opened {
  if (typeof asked !== 'string' || !asked || asked.length > 2000 || /[\0-\x1f"]/.test(asked)) throw new Error('That is not a path.');
  const win = os === 'win32', given = asked.replace(/^~(?=$|[\\/])/, () => home), local = (p: string) => win ? /^[A-Za-z]:[\\/](?!.*:)/.test(p) : p.startsWith('/'); // no network or device paths, no hidden streams
  if (!local(given)) throw new Error('Only a full path on this computer can be opened.');
  let path: string, st;
  try { path = realpathSync(given); st = statSync(path); }
  catch (e: any) { throw new Error(e.code === 'EACCES' || e.code === 'EPERM' ? 'This computer does not allow opening that.' : 'It is not there any more: moved, renamed or deleted.'); }
  if (!local(path)) throw new Error('It leads to somewhere outside this computer.'); // a link to a network folder
  const folder = st.isDirectory();
  if (!folder && !st.isFile()) throw new Error('That is not a file or folder.');
  let text = false; if (!folder) try { text = isText(path); } catch { throw new Error('This computer does not allow opening that.'); }
  // a "folder" with an extension can be an app (Mac) or a shell object (Windows): shown, not opened
  const how: Opened['how'] = folder ? (/[^\\/]\.(app|bundle|pkg|mpkg|workflow|prefPane|\{[^}]*\})[\\/]?$/i.test(path) ? 'shown' : 'folder') : text ? 'file' : 'shown';
  if (win) {
    const root = process.env.SystemRoot || 'C:\\Windows', p = win32.normalize(path), explorer = win32.join(root, 'explorer.exe');
    if (how === 'file') run(win32.join(root, 'System32', 'notepad.exe'), [`"${p}"`], true);
    else run(explorer, how === 'folder' ? [`"${p}"`] : [`/select,"${p}"`], true);
  } else if (os === 'darwin') run('/usr/bin/open', how === 'file' ? ['-t', path] : how === 'folder' ? [path] : ['-R', path], false);
  else if (how === 'file' && !(st.mode & 0o111) && !/\.desktop$/i.test(path)) run('xdg-open', [path], false);
  else { run('xdg-open', [how === 'folder' ? path : dirname(path)], false); if (how === 'file') return { ok: true, how: 'shown', path }; }
  return { ok: true, how, path };
}
