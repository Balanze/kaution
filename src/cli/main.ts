// Runs one command: finds it, reads its options, reads new agent activity, answers, and says how it went by the exit code
// (0 fine, 1 a check failed, 2 typed wrong or failed). The answer goes to stdout, everything about it to stderr.
import { sweepAll } from '../sweep.ts';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { openDb, readState, type Db } from '../db.ts';
import type { Progress } from '../rounds.ts';
import { api } from '../server.ts';
import { scan, scanRounds, DIRS } from '../scan.ts';
import { sealQuietly } from '../chain.ts';
import { fromCli } from '../auditlog.ts';
import { detectAgents } from '../agents.ts';
import { mcpServers, placesOf, skills } from '../inventory.ts';
import { guardrails } from '../guardrails.ts';
import { findHooks } from '../hooks.ts';
import { coverage } from '../coverage.ts';
import { command } from '../platform.ts';
import type { Live } from '../live.ts';
import { once } from '../disk.ts';
import type { Snapshot } from '../watcher.ts';
import { paint, terminal, type Term } from '../term.ts';
import { closest, parse, Stop, terminalAsk, type Command, type Ctx } from './kit.ts';
import { commandHelp, helpJson, mainHelp } from './help.ts';
import { DB, PORT } from './place.ts';
import start from './start.ts';
import observe from './observe.ts';
import audit from './audit.ts';
import govern from './govern.ts';
import measure from './measure.ts';
import share from './share.ts';
import band from './band.ts';
import background from './background.ts';
import askFirst from './ask-first.ts';

export const COMMANDS: Command[] = [...start, ...background, ...band, ...askFirst, ...observe, ...audit, ...govern, ...measure, ...share];
const version = () => JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version as string;

// What is on disk is looked up once for a command, however often it is asked about
function lookOnce(db: Db): Live {
  const places = placesOf(); let kept: Snapshot | null = null;
  const both = () => { const swept = sweepAll(db, places); return { mcp: mcpServers(db, places, undefined, swept), skills: skills(db, places, undefined, swept) }; }; // one walk for both
  return { found: () => kept ??= once(() => ({ agents: detectAgents(DIRS, undefined, undefined, undefined, process.env), ...both(), guards: guardrails(db, places).guards, hooks: findHooks(db, places) })), coverage: async () => coverage(db, places) };
}
// The browser, never through a shell. Without one, the address is on the screen.
function browse(url: string) {
  const [file, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] as const : process.platform === 'darwin' ? ['open', [url]] as const : [command('xdg-open').file, [url]] as const;
  const p = spawn(file, args, { stdio: 'ignore', detached: true }); p.on('error', () => console.error(`Open ${url} in your browser.`)); p.unref();
}

const ALONE = new Set(['open', 'start', 'scan']); // these read by themselves, or have nothing to answer
export async function run(argv: string[], given: Partial<Ctx> & { t?: Term } = {}): Promise<number> {
  const color = !argv.includes('--no-color'), base = given.t ?? terminal(), t = color ? base : { ...base, color: false }, first = argv[0] ?? '';
  const fail = (m: string) => { t.note(`${paint(t, 'Error:', 'red')} ${m}`); return 2; };
  const find = (n: string) => COMMANDS.find(c => c.name === n), unknown = (n: string) => { const near = closest(n, COMMANDS.filter(c => c.name).map(c => c.name)); return fail(`"${n}" is not a command.${near ? ` Did you mean "kaution ${near}"?` : ''} See: kaution --help`); };
  if (['--version', '-v', 'version'].includes(first)) { t.write(version() + '\n'); return 0; }
  if (['help', '--help', '-h'].includes(first)) {
    const n = argv.slice(1).find(a => !a.startsWith('-'));
    if (!n) { t.write(argv.includes('--json') ? JSON.stringify({ version: version(), commands: helpJson(COMMANDS) }, null, 2) + '\n' : mainHelp(t, COMMANDS)); return 0; }
    const c = find(n); if (!c) return unknown(n); t.write(commandHelp(t, c)); return 0;
  }
  const cmd = find(first.startsWith('-') ? '' : first); if (!cmd) return unknown(first);
  let db: Db | null = null, stays = false, part: Progress | null = null;
  try {
    const { args, flags } = parse(cmd.name, cmd.name ? argv.slice(1) : argv, cmd.opts ?? {});
    if (flags.help) { t.write(cmd.name ? commandHelp(t, cmd) : mainHelp(t, COMMANDS)); return 0; }
    // An agent starts the connector with "mcp" and talks to it over stdin; a person typing it wants to know how it stands
    const serve = cmd.name === 'mcp' && (args[0] === 'serve' && args.length === 1 || !args.length && argv.length === 1 && !process.stdin.isTTY && !given.t);
    if (serve) args[0] = 'serve';
    const quiet = /^(band|background|ask-first)$/.test(cmd.name) && (args.length > 0 || cmd.name !== 'band'), draws = quiet && cmd.name === 'band' && /^(serve|watch)$/.test(args[0]); // turning something on or off has nothing to read
    const mine = db = given.db ?? openDb(DB), live = lookOnce(mine), read = () => {
      const seen = t.tty && process.stderr.isTTY; if (seen) process.stderr.write('\rReading new activity…');
      // The first time a person asks only for the overview, the newest logs answer it. Every other command, and every script, waits for all of them
      const short = !cmd.name && t.tty && !flags.json, servers = () => live.found().mcp, skills = () => live.found().skills.map(s => s.path); let at = 0;
      const say = (p: Progress) => { if (seen && Date.now() - at > 200) { at = Date.now(); process.stderr.write(`\rFirst reading of your agents’ logs, newest first: ${p.read}${p.round ? ` of ${p.total}` : ''}…`); } };
      try {
        if (readState(mine) !== 'first') scan(mine, servers, skills);
        else { const r = scanRounds(mine, { servers, skills, say, ...(short ? { rounds: 1 } : {}) }); if (short) part = r.progress.read < r.progress.total ? r.progress : (scan(mine, servers, skills), null); }
      } catch (e: any) { t.note(`New activity could not be read (${e.message}). This answer may miss the latest.`); } finally { if (t.tty && process.stderr.isTTY) process.stderr.write('\r\x1b[K'); }
    };
    if (cmd.name !== 'open' && cmd.name !== 'start') fromCli(); // what is done in a dashboard started here is done in the dashboard
    const c: Ctx = { t, args, flags, db: mine, api: given.api ?? api(mine, DIRS, live), person: !!(process.stdin.isTTY || process.stdout.isTTY), asks: !!(process.stdin.isTTY && process.stderr.isTTY), port: PORT, version: version(), ask: terminalAsk, scan: read, browse, ...given, ...{ t, args, flags } } as Ctx;
    if (!serve && !flags['no-scan'] && !quiet && !ALONE.has(cmd.name)) { c.scan(); c.part = part; }
    process.exitCode = undefined;
    await cmd.run(c);
    if (serve || draws || cmd.name === 'open' || cmd.name === 'start') { stays = true; return -1; } // still running
    sealQuietly(mine);
    const code = Number(process.exitCode ?? 0); process.exitCode = undefined; return code;
  } catch (e: any) {
    if (e instanceof Stop) return fail(e.message);
    if (/database is locked/.test(e?.message ?? '')) return fail('Kaution\'s database is busy. Try again in a moment.');
    console.error(e); return 2;
  } finally { if (db && !given.db && !stays) try { db.close(); } catch { /* it ends with the program */ } } // closed, its journal is folded in, and the next command opens it at once
}
