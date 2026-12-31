// Whether a test or a build passed, read from what it printed. The exit code alone says little: agents chain commands
// ("npm test | tail -5"), and the code is then the last command's. Unclear output is "unknown", never "passed".
// Nothing printed is kept, only the result and its counts.
import { shellFacts } from './shell.ts';

export type Outcome = { result: 'passed' | 'failed' | 'unknown'; bad: number | null; good: number | null };

const N = '(\\d[\\d,]*)';
const re = (s: string) => new RegExp(s, 'gmi');
// Lines that count: [pattern, what each group counts]. "b" failed, "g" passed.
const COUNTS: [RegExp, string][] = [
  [re(`^(?:\\S+:)?\\s*(?:ℹ|#) fail ${N}$`), 'b'], [re(`^(?:\\S+:)?\\s*(?:ℹ|#) pass ${N}$`), 'g'], // node --test
  [re(`^\\s*Tests:?\\s+.*?\\b${N} failed`), 'b'], [re(`^\\s*Tests:?\\s+.*?\\b${N} passed`), 'g'], // jest, vitest
  [re(`^\\s*Test (?:Files|Suites):?\\s+.*?\\b${N} failed`), 'b'], // a file that would not even load
  [re(`^\\s*${N} failing\\b`), 'b'], [re(`^\\s*${N} passing\\b`), 'g'], // mocha
  [re(`^=*\\s*(?:\\d+ \\w+, )*?${N} (?:failed|errors?)\\b.* in [\\d.:]+ ?s`), 'b'], [re(`^=*\\s*(?:\\d+ \\w+, )*?${N} passed\\b.* in [\\d.:]+ ?s`), 'g'], // pytest
  [re(`^\\s*${N} failed$`), 'b'], [re(`^\\s*${N} passed \\([\\d.]+m?s\\)`), 'g'], // playwright
  [re(`^\\s*${N} fail$`), 'b'], [re(`^\\s*${N} pass$`), 'g'], // bun
  [re(`\\btest result: \\w+\\. ${N} passed; ${N} failed`), 'gb'], // cargo
  [re(`\\|\\s*${N} passed.*?\\|\\s*${N} failed`), 'gb'], // deno
  [re(`^FAILED \\((?:failures|errors)=${N}`), 'b'], // unittest
  [re(`\\bFailed:\\s+${N}, Passed:\\s+${N}`), 'bg'], // dotnet
  [re(`\\bTests run: \\d+, Failures: ${N}, Errors: ${N}`), 'bb'], // maven
  [re(`\\b\\d+ examples?, ${N} failures?`), 'b'], [re(`\\b\\d+ runs, \\d+ assertions, ${N} failures, ${N} errors`), 'bb'], // rspec, minitest
  [re(`\\bExecuted \\d+ tests?, with ${N} failures?`), 'b'], [re(`tests passed, ${N} tests? failed out of`), 'b'], // swift, ctest
  [re(`^\\s*✖ \\d+ problems? \\(${N} errors?`), 'b'], // eslint
  [re(`^\\s*Found ${N} errors?\\b(?! \\(\\d+ fixed)`), 'b'], [re(`^\\s*Found \\d+ errors? \\(\\d+ fixed, ${N} remaining`), 'b'], [re(`^${N} errors?, \\d+ warnings?`), 'b'], // tsc, mypy, ruff, pyright
  [re(`^\\s*${N} Error\\(s\\)`), 'b'],
];
// Words only a failed run prints, and words only a good one does
const BAD = /^\s*✖ (?:failing tests:|.* \([\d.]+ms\)$)|\bFailed to type check\b|\berror TS\d+:|^\s*(?:---\s*)?FAIL(?::|\s|$)|\bBUILD FAIL(?:ED|URE)\b|\*\* (?:TEST|BUILD) FAILED \*\*|\btest result: FAILED|^error(?:\[E\d+\])?: (?:could not compile|test failed)|^FAILURES!|^make(?:\[\d+\])?: \*\*\* |^npm (?:ERR!|error) (?:Test failed|code ELIFECYCLE|Lifecycle script)|\bFailed to compile\b|^\s*error during build\b|^Failed!\s/m;
const GOOD = /\bBUILD SUCCESS(?:FUL)?\b|\bBuild succeeded\b|\*\* (?:TEST|BUILD) SUCCEEDED \*\*|\btest result: ok|^ok\s+\S+\s+(?:[\d.]+s|\(cached\))|^PASS$|^OK(?: \(.*\))?$|\bAll checks passed!|^Success: no issues found|\b0 errors, \d+ warnings|\b[Cc]ompiled successfully\b|^\s*✓ built in|^\s*Finished `?\w+`? .*(?:target|profile)|^Passed!\s|\b0 failures\b|\b100% tests passed\b/m;
const ZERO = /^\s*(?:Found 0 errors?|Found \d+ errors? \(\d+ fixed, 0 remaining\)|✖ \d+ problems? \(0 errors?|0 Error\(s\))/mi;

const ANSI = /\u001b\[[\d;?]*[A-Za-z]/g;
const EXIT = /(?:exit(?:ed)?(?: with)?(?: exit)?(?: code)?|return ?code|exit_code)["']?\s*[:=]?\s*(-?\d+)\b/gi;
const LATER = /\b(?:running|started|continues?) in (?:the )?background\b/i; // its result isn't in this output

const isCheck = (c: string) => shellFacts(c, null).some(f => f.op === 'check');
const lastIsOnly = (bare: string) => { const parts = bare.split(/\|\||&&|[|;&\n]/); return isCheck(parts.at(-1)!) && !parts.slice(0, -1).some(isCheck); };

// cmd: the whole command. ok: what the log says about how it ended: true for exit code 0, null when it doesn't say.
export function outcome(cmd: string, output: string, ok: boolean | null = null): Outcome {
  const text = output.slice(-400_000).replace(ANSI, '').replace(/\r\n?/g, '\n');
  let bad = 0, good = 0;
  for (const [r, what] of COUNTS) for (const m of text.matchAll(r)) [...what].forEach((k, i) => { const v = Number(m[i + 1].replace(/,/g, '')); if (k === 'b') bad += v; else good += v; });
  if (bad || BAD.test(text)) return { result: 'failed', bad: bad || null, good: good || null };
  if (good || GOOD.test(text) || ZERO.test(text)) return { result: 'passed', bad: null, good: good || null };
  if (LATER.test(text.slice(0, 600))) return { result: 'unknown', bad: null, good: null };
  if (ok === null) { const codes = [...text.matchAll(EXIT)]; if (codes.length) ok = Number(codes.at(-1)![1]) === 0; }
  // the code speaks for the test only when nothing else can set it: "a && b" passes only when both did, and in "a; b" it is b's
  const bare = cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""').replace(/\d*>&\d|&>/g, '').trim(), mixed = /\||;|\n|&(?!&)(?<!&&)/.test(bare) && !lastIsOnly(bare);
  return { result: ok === null || mixed ? 'unknown' : ok ? 'passed' : 'failed', bad: null, good: null };
}
