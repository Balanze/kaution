// Paths as agents write them: "/Users/me/app" on a Mac, "C:\Users\me\app" (or "c:/Users/me/app") on Windows.
// Every check on a recorded path goes through here, so it works whichever machine wrote the transcript.

export const WIN = process.platform === 'win32';

// "C:\x" or "c:/x"
const DRIVE = /^[A-Za-z]:[\\/]/;
const winShaped = (p: string) => DRIVE.test(p) || p.startsWith('\\\\');

// Two lists of folders to look for programs in, as one: what is in `first`, then what only `second` has
export function joinPath(first: string | undefined, second: string | undefined, between: string): string {
  const folders = `${first ?? ''}${between}${second ?? ''}`.split(between).filter(Boolean);
  return [...new Set(folders)].join(between);
}

// The last part of a path, either separator.
export const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

// The folder a path is in.
export const dirName = (p: string) => p.replace(/[\\/]+[^\\/]*$/, '') || '/';

// One spelling per folder, so Claude's "C:\app" and VS Code's "c:\app\" are one project.
// Mac and Linux paths are left as they are.
export function normPath(p: string): string;
export function normPath(p: string | null | undefined): string | null | undefined;
export function normPath(p: string | null | undefined) {
  if (typeof p !== 'string' || !winShaped(p)) return p;
  const q = p.replace(/\//g, '\\').replace(/^([a-z]):/, (_, d) => d.toUpperCase() + ':');
  return /^[A-Z]:\\$/.test(q) ? q : q.replace(/\\+$/, '');
}

// Leaves the root ("/", "C:\") alone.
export const trimSep = (p: string) => /^([A-Za-z]:)?[\\/]$/.test(p) ? p : p.replace(/(.)[\\/]+$/, '$1');

// Is `child` inside folder `parent`? Windows paths compare without case, as Windows does.
export function under(child: string | null | undefined, parent: string | null | undefined): boolean {
  if (!child || !parent) return false;
  const w = winShaped(parent);
  const c = w ? normPath(child).toLowerCase() : child, p = w ? normPath(trimSep(parent)).toLowerCase() : trimSep(parent);
  const sep = w ? '\\' : '/';
  return c.startsWith(p.endsWith(sep) ? p : p + sep);
}

// Working files, not anyone's own
export const isTemp = (p: string) => /^(\/private)?\/(tmp|var\/folders)\/|^[A-Za-z]:[\\/](Windows[\\/])?Temp[\\/]|[\\/]AppData[\\/]Local[\\/]Temp[\\/]|[\\/]\.claude[\\/]projects[\\/].*[\\/]tool-results[\\/]/i.test(p);

// Files a test or a build has nothing to say about: writing, pictures, data and settings
const isDocs = (p: string) => /\.(md|mdx|markdown|txt|rst|adoc|csv|tsv|log|png|jpe?g|gif|webp|ico|svg|jsonl?|jsonc|toml|ya?ml|ini|cfg|conf|properties|lock|xml|plist|db|sqlite|zip|gz|class|dll|exe|pyc|map|pdf|docx?|xlsx?|pptx?)$/i.test(p) || /(^|[\\/])(LICENSE|NOTICE|\.gitignore)$/i.test(p);

// Source code: a file with an extension that is none of those. ".env" is a name, not an extension
export const isCode = (p: string) => /[^\\/.][^\\/]*\.\w+$/.test(p) && !isDocs(p) && !/(^|[\\/])\.env(\.|$)/i.test(p);

// "~" for the home folder, for display.
export const tilde = (p: string) => p.replace(/^\/Users\/[^/]+|^\/home\/[^/]+|^[A-Za-z]:[\\/]Users[\\/][^\\/]+/i, '~');

// What the dashboard calls this machine: "your Mac" stays as it was, Windows says "your PC".
export const DEVICE = process.platform === 'darwin' ? 'Mac' : WIN ? 'PC' : 'computer';

// The same folder? Windows paths compare without case.
export const samePath = (a: string, b: string) => winShaped(b) ? normPath(trimSep(a)).toLowerCase() === normPath(trimSep(b)).toLowerCase() : trimSep(a) === trimSep(b);
