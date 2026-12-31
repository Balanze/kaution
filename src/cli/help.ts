// Help, made from the same list of commands that runs them, so it can't fall behind.
import { clean, len, logo, name, paint, wrap, type Term } from '../term.ts';
import { COMMON, type Command } from './kit.ts';

const GROUPS = ['START', 'OBSERVE', 'AUDIT', 'GOVERN', 'MEASURE', 'SHARE'] as const;
const SAYS = 'See and govern what AI coding agents do on this computer.';
const full = (g: string) => g === 'SHARE' ? 'SHARE (Kaution MCP)' : g;

// Two columns; in a narrow window what it does goes under how to type it
function pairs(t: Term, list: [string, string][], at: number): string {
  const w = Math.min(t.width, 100);
  if (w < at + 28) return list.map(([a, b]) => `  ${paint(t, a, 'cyan')}\n${wrap(b, Math.max(16, w - 6)).map(l => `      ${l}\n`).join('')}`).join('');
  return list.map(([a, b]) => { const l = wrap(b, w - at - 2), long = len(a) > at - 4; return `  ${paint(t, a, 'cyan')}${long ? '\n' + ' '.repeat(at) : ' '.repeat(at - 2 - len(a))}${l.join('\n' + ' '.repeat(at))}\n`; }).join('');
}

export function mainHelp(t: Term, all: Command[]): string {
  const out = [t.tty ? `\n${logo(t)}` : '', `${t.width >= 72 ? `${name(t)}   ${SAYS}` : `${name(t)}\n${wrap(SAYS, t.width - 1).join('\n')}`}\n\nUsage: kaution [command] [options]\n`];
  for (const g of GROUPS) out.push(`\n${paint(t, full(g), 'bold')}\n${pairs(t, all.filter(c => c.group === g).flatMap(c => c.lines).map(([a, b]) => [a || 'kaution', b]), 32)}`);
  out.push(`\n${paint(t, 'OPTIONS (where they apply)', 'bold')}\n${pairs(t, [['--project <name>', 'Only this project; "." is this folder'], ['--agent <name>', 'Only this agent'], ['--since <when>', 'From a date or a time back: 2026-12-01, today, 7d, month, all'], ['--until <date>', 'Up to and including a date'], ['--limit <n>', 'How many to show'], ['--json', 'The answer as JSON, for scripts'], ['--no-color', 'No colour'], ['-h, --help', 'Help for any command'], ['-v, --version', 'The version']], 32)}`);
  out.push(`\n${wrap('Run "kaution help <command>" for its options and examples.', Math.min(t.width, 100)).join('\n')}\n`);
  return out.join('');
}
export function commandHelp(t: Term, c: Command): string {
  const opts = { ...(c.opts ?? {}), ...COMMON }, title = (x: string) => `\n${paint(t, x, 'bold')}\n`, w = Math.min(t.width, 100);
  return [`${name(t)} ${c.name}\n`, title('USAGE'), pairs(t, c.lines.map(([a, b]) => [`kaution ${a}`.trim(), b]), 40), c.more ? '\n' + wrap(c.more, w).join('\n') + '\n' : '',
    title('OPTIONS'), pairs(t, Object.entries(opts).map(([k, o]) => [`${o.short ? `-${o.short}, ` : ''}--${k}${o.value ? ` <${o.value}>` : ''}`, o.about + (o.of && !o.of.some(x => o.about.includes(x)) ? `: ${o.of.join(', ')}` : '')]), 32),
    title('EXAMPLES'), c.examples.map(e => `  ${paint(t, clean(e), 'cyan')}\n`).join(''), title('EXIT CODE'), `  ${c.exit ?? '0 fine, 2 something was typed wrong or failed.'}\n`].join('');
}
export const helpJson = (all: Command[]) => all.filter(c => c.group).map(c => ({ command: c.name || 'kaution', group: c.group, usage: c.lines.map(([a, b]) => ({ type: `kaution ${a}`.trim(), does: b })), more: c.more ?? null, options: Object.entries(c.opts ?? {}).map(([k, o]) => ({ name: `--${k}`, short: o.short ? `-${o.short}` : null, value: o.value ?? null, oneOf: o.of ?? null, does: o.about })), examples: c.examples }));
