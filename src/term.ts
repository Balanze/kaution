// What the command line draws with: colour, tables, wrapping and the name. Every list goes through table(), so all commands
// look alike. In a terminal it is a bordered table that fits the window; piped, it is tab-separated lines with no colour.
// What is shown comes from agents' logs, so control characters are always taken out: they could move the cursor or hide text.
import { own } from './own.ts';

export type Tint = 'red' | 'yellow' | 'green' | 'cyan' | 'dim' | 'bold';
export type Cell = string | number | null | undefined | { v: string | number | null | undefined; c?: Tint };
// keep: the higher, the sooner a column goes when the window is narrow; none stays. grow: the text that may be cut with …
// end: when cut, keep the end, which is what tells one file path from another
export type Col = { h: string; right?: boolean; drop?: number; grow?: boolean; end?: boolean };
export type Term = { tty: boolean; color: boolean; unicode: boolean; width: number; write: (s: string) => void; note: (s: string) => void };

const CODE: Record<Tint, string> = { red: '91', yellow: '33', green: '32', cyan: '36', dim: '90', bold: '1' };
type Env = Record<string, string | undefined>;
type Out = { isTTY?: boolean; columns?: number; write: (s: string) => unknown };

export function terminal(out: Out = process.stdout, err: Out = process.stderr, env: Env = process.env, os: NodeJS.Platform = process.platform): Term {
  const tty = !!out.isTTY, said = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  const color = env.NO_COLOR ? false : env.FORCE_COLOR ? env.FORCE_COLOR !== '0' : tty && env.TERM !== 'dumb';
  return { tty, color, unicode: os === 'win32' || (os === 'darwin' && !said) || /utf-?8/i.test(said), width: Math.max(20, out.columns || 80),
    write: s => { out.write(s); }, note: s => { err.write(s + '\n'); } };
}

// One line of plain text: no control characters, and none that change the direction text runs in
export const clean = (s: unknown) => String(s ?? '').replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-_])/g, '').replace(/[\r\n\t\v\f\u2028\u2029]+/g, ' ')
  .replace(/[\x00-\x1f\x7f-\x9f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
export const paint = (t: Term, s: string, c?: Tint) => t.color && c && s ? `\x1b[${CODE[c]}m${s}\x1b[0m` : s;

// How many columns a text takes: most East Asian characters and emoji take two, marks that join the one before take none
const wide = (c: number) => c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd));
const size = (ch: string) => /^[\p{Mn}\p{Me}\u200d\ufe0f]$/u.test(ch) ? 0 : wide(ch.codePointAt(0)!) ? 2 : 1;
export const len = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s.length : [...s].reduce((n, c) => n + size(c), 0);
export function fit(s: string, n: number, more = '…'): string {
  if (len(s) <= n) return s;
  let out = '', w = 0; const room = n - len(more); if (room <= 0) return more.slice(0, n);
  for (const c of s) { if (w + size(c) > room) break; out += c; w += size(c); }
  return out.trimEnd() + more;
}
const fitEnd = (s: string, n: number, more: string) => len(s) <= n ? s : more + [...fit([...s].reverse().join(''), n - len(more), '')].reverse().join('');
const pad = (s: string, n: number, right = false) => { const gap = ' '.repeat(Math.max(0, n - len(s))); return right ? gap + s : s + gap; };
export function wrap(s: string, n: number): string[] {
  const out: string[] = []; let line = '';
  for (const w of clean(s).split(' ').filter(Boolean)) {
    if (line && len(line) + 1 + len(w) > n) { out.push(line); line = ''; }
    line = line ? `${line} ${w}` : w;
  }
  return line || !out.length ? [...out, line] : out;
}

const BOX = { on: ['┌┬┐', '├┼┤', '└┴┘', '─', '│'], off: ['+++', '+++', '+++', '-', '|'] };
const cellOf = (c: Cell, dash: string) => { const o = c !== null && typeof c === 'object' ? c : { v: c }; return { s: o.v == null || o.v === '' ? dash : clean(o.v), c: o.v == null || o.v === '' ? undefined : (o as { c?: Tint }).c }; };

// width: how wide to draw it at least, so tables under each other line up
export function table(t: Term, cols: Col[], rows: Cell[][], { full = false } = {}): string {
  const dash = t.tty ? t.unicode ? '–' : '-' : '', cells = rows.map(r => cols.map((_, i) => cellOf(r[i], dash)));
  if (!t.tty) return [cols.map(c => c.h).join('\t'), ...cells.map(r => r.map(c => c.s).join('\t'))].join('\n') + '\n';
  if (t.width < 50) return cells.map(r => r.map((c, i) => `${paint(t, cols[i].h + ':', 'dim')} ${paint(t, c.s, c.c)}`).join('\n')).join('\n\n') + '\n';
  const more = t.unicode ? '…' : '...', natural = cols.map((c, i) => Math.max(len(c.h), ...cells.map(r => len(r[i].s))));
  const least = cols.map((c, i) => c.grow ? Math.min(natural[i], Math.max(len(c.h), 12)) : natural[i]);
  let at = cols.map((_, i) => i).filter(i => !cols[i].drop || !cells.length || cells.some(r => r[i].s !== dash)); // one with nothing in it says nothing
  const total = (w: number[]) => at.reduce((n, i) => n + w[i] + 3, 1), room = Math.min(t.width, 160);
  while (total(least) > room) { const go = at.filter(i => cols[i].drop).sort((a, b) => cols[b].drop! - cols[a].drop!)[0]; if (go === undefined) break; at = at.filter(i => i !== go); }
  const w = [...natural];
  while (total(w) > room) { const i = at.filter(i => w[i] > (cols[i].grow ? least[i] : 6)).sort((a, b) => +!!cols[b].grow - +!!cols[a].grow || w[b] - w[a])[0]; if (i === undefined) break; w[i]--; }
  if (full) { const spare = Math.min(room, 78) - total(w); if (spare > 0) { const i = at.find(i => cols[i].grow) ?? at.at(-1)!; w[i] += spare; } }
  const [top, mid, end, dashLine, bar] = t.unicode ? BOX.on : BOX.off, edge = (s: string) => paint(t, s, 'dim');
  const rule = (k: string) => edge(k[0] + at.map(i => dashLine.repeat(w[i] + 2)).join(k[1]) + k[2]);
  const line = (r: { s: string; c?: Tint }[]) => edge(bar) + at.map(i => ` ${paint(t, pad((cols[i].end ? fitEnd : fit)(r[i].s, w[i], more), w[i], cols[i].right), r[i].c)} `).join(edge(bar)) + edge(bar);
  return [rule(top), line(cols.map(c => ({ s: c.h, c: 'bold' as const }))), rule(mid), ...cells.map(line), rule(end)].join('\n') + '\n';
}

// The name: the "i" is a red "!". Always, as the brand has it on alert; without colour it still reads Kaut!on.
export const name = (t: Term) => t.color ? `\x1b[1mKaut\x1b[0m${paint(t, '!', 'red')}\x1b[1mon\x1b[0m` : 'Kaut!on';
// Large, on the opening screen and help: what is before the "!", the "!", and what is after it. It blinks, unless KAUTION_STILL=1
export const LOGO_ROWS = [['██ ▄█▀  ▄█▀▀█▄  ██  ██  ▀▀██▀▀  ', '██', '  ▄█▀▀█▄  ██▄ ██'], ['████    ██▄▄██  ██  ██    ██    ', '██', '  ██  ██  ██▀███'], ['██ ▀█▄  ██  ██  ▀█▄▄█▀    ██    ', '▄▄', '  ▀█▄▄█▀  ██  ██']] as const;
export const LOGO_AT = LOGO_ROWS[0][0].length; // the column of the "!"
export const logo = (t: Term, blinks = own(process.env, 'STILL') !== '1') => t.tty && t.unicode && t.width >= 54 ? LOGO_ROWS.map(([a, i, b]) => a + (t.color ? `\x1b[${blinks ? '5;' : ''}91m${i}\x1b[0m` : i) + b).join('\n') + '\n' : name(t) + '\n';

export const ago = (at: number | null | undefined, now = Date.now()) => {
  if (!at) return null;
  const m = Math.max(0, Math.round((now - at) / 60_000));
  return m < 1 ? 'now' : m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
export const stamp = (at: number | null | undefined) => { if (!at) return null; const d = new Date(at), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
