// What a shell command did to files, and which tests or builds it ran, worked out from its text. Agents often write files
// with "cat > a.ts <<'E'" instead of an edit tool, and no log says so. bash, PowerShell and cmd, on any system. It only
// names a path it is sure of: one with a variable or a wildcard in it is left out.
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { normPath } from './paths.ts';

export type Fact = { op: 'write' | 'delete' | 'check'; what: string };
type Part = { words: string[]; out: string[]; body: string; fed?: boolean } | '(' | ')'; // fed: it reads what the one before printed

const WINDOWS = /^([A-Za-z]:[\\/]|\\\\)/;

// Splits a command line into simple commands: words with quotes taken off, and the files output is sent to.
export function split(text: string, bodies: string[]): Part[] {
  const parts: Part[] = [];
  let words: string[] = [], out: string[] = [], body = '', cur: string | null = null, next: 'out' | 'skip' | null = null, fed = false;
  const word = () => { if (cur === null) return; if (next === 'out') out.push(cur); else if (next !== 'skip') words.push(cur); cur = null; next = null; };
  const end = () => { word(); if (words.length || out.length) { parts.push(fed ? { words, out, body, fed } : { words, out, body }); fed = false; } words = []; out = []; body = ''; next = null; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\u0000') { body += bodies[text.charCodeAt(++i) - 1] ?? ''; continue; } // where a here-document stood
    if (c === "'") { const e = text.indexOf("'", i + 1), to = e < 0 ? text.length : e; cur = (cur ?? '') + text.slice(i + 1, to); i = to; continue; }
    if (c === '"') {
      cur ??= '';
      for (i++; i < text.length && text[i] !== '"'; i++) { if ((text[i] === '\\' || text[i] === '`') && /["\\`$]/.test(text[i + 1] ?? '')) i++; cur += text[i]; }
      continue;
    }
    if (c === '\\' || c === '`') {
      const n = text[i + 1] ?? '';
      if (n === '\n') { i++; continue; }
      if (/[\s'"$&;|<>()#*?!]/.test(n)) { cur = (cur ?? '') + n; i++; continue; }
      cur = (cur ?? '') + c; continue; // a Windows path
    }
    if (c === '\n') { end(); continue; }
    if (/\s/.test(c)) { word(); continue; }
    if (c === '#' && cur === null) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue; }
    if (c === '&' && text[i + 1] === '>') { word(); continue; } // &> sends both
    if (c === '>' && !/[=-]$/.test(cur ?? '')) {
      let quiet = false;
      if (cur !== null && /^(\d|\*)$/.test(cur)) { quiet = cur === '2'; cur = null; }
      word();
      while (text[i + 1] === '>' || text[i + 1] === '|') i++;
      if (text[i + 1] === '&') { i++; while (/[\w-]/.test(text[i + 1] ?? '')) i++; continue; } // 2>&1
      next = quiet ? 'skip' : 'out'; continue;
    }
    if (c === '<') { word(); while (text[i + 1] === '<') i++; next = 'skip'; continue; }
    if (c === ';' || c === '|' || c === '&') { end(); fed = c === '|' && text[i + 1] !== '|' && text[i - 1] !== '|'; continue; }
    if (c === '(' || c === ')') { end(); parts.push(c); continue; }
    cur = (cur ?? '') + c;
  }
  end();
  return parts;
}

// Takes out text that is data, not commands: here-documents, and PowerShell's @' … '@
export function lift(cmd: string): { text: string; bodies: string[] } {
  const bodies: string[] = [], out: string[] = [], lines = cmd.replace(/\r\n/g, '\n').replace(/\u0000/g, '').replace(/@(['"])\n[\s\S]*?\n\1@/g, "''").split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i], m: RegExpMatchArray | null;
    while ((m = line.match(/(?<!<)<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/))) {
      const from = i + 1; let to = from;
      while (to < lines.length && lines[to].trim() !== m[2]) to++;
      bodies.push(lines.slice(from, to).join('\n')); i = to; // no end: the command was cut short, so all of the rest is data
      line = line.slice(0, m.index) + '\u0000' + String.fromCharCode(bodies.length) + line.slice(m.index! + m[0].length);
    }
    out.push(line);
  }
  return { text: out.join('\n'), bodies };
}

function resolve(raw: string, dir: string | null, windows: boolean): string | null {
  let p = raw.trim();
  if (!p || p.length > 400 || /[$`*?{}<>|"\n%]|^[-&]/.test(p) || /^(nul|con|\/dev\/.*|\.{1,2}[\\/]?|~[\\/]?)$/i.test(p)) return null;
  if (/^~[\\/]/.test(p)) p = homedir() + p.slice(1);
  if (windows && /^\/[A-Za-z]\//.test(p)) p = `${p[1]}:${p.slice(2)}`; // Git Bash's /c/app
  if (WINDOWS.test(p)) return normPath(win32.normalize(p));
  if (p[0] === '/') return p.replace(/(.)\/+$/, '$1');
  if (!dir) return null;
  return WINDOWS.test(dir) ? normPath(win32.resolve(dir, p)) : dir[0] === '/' ? posix.resolve(dir, p) : null;
}

const CHECKS = [/^(npm|pnpm|yarn|bun)(\.cmd)? (-\S+ )*(run |run-script )?(-\S+ )*(test|tests|build|lint|typecheck|type-check|check|verify|e2e)(?=$|[\s:-])/, /^((npx|bunx|pnpm exec|yarn|pnpm) (-\S+ )*)?(tsc|vitest|jest|mocha|eslint|playwright test|cypress run|biome|prettier --check)(?=$|\s)/,
  /^node .*--test(?=$|\s)/, /^((uv|poetry|pdm) run )?((python[\d.]*|py) -m )?(pytest|unittest|mypy|ruff|tox|nox|pyright)(?=$|\s)/, /^(go|cargo|dotnet|swift|deno) (test|build|check|clippy|vet|lint)(?=$|\s)/,
  /^(\.[\\/])?(gradle|gradlew|mvn|mvnw)(\.bat|\.cmd)? .*\b(test|build|check|verify|package)\b/, /^(make|just|rake|composer) (\S+ )*(test|tests|check|build|lint)(?=$|\s)/, /^(bundle exec )?(rspec|phpunit|ctest|xcodebuild|msbuild)(?=$|\s)/];
const LEAD = /^(\{|\}|if|then|do|else|elif|while|!|sudo|time|env|command|exec|nohup|call|[A-Za-z_]\w*=.*)$/;
const TAKES = /^-(value|encoding|itemtype|inputobject|width|name|delimiter|erroraction|ea|filter|include|exclude|stream|destination|path|literalpath|filepath|outfile)$/i;
// Files a script given on the command line writes, when it names them outright
const WRITES = [/\b(?:write|append)File(?:Sync)?\(\s*(['"`])([^'"`$\n]+)\1/g, /\bcreateWriteStream\(\s*(['"`])([^'"`$\n]+)\1/g, /\bopen\(\s*r?(['"])([^'"\n]+)\1\s*,\s*(?:mode\s*=\s*)?['"][wax]/g, /\bPath\(\s*r?(['"])([^'"\n]+)\1\s*\)\.write_(?:text|bytes)\(/g];

// typed: told of each file as it was written in the command, also one whose full path can't be worked out
export function shellFacts(cmd: string, cwd: string | null, depth = 0, typed: (op: 'write' | 'delete', p: string) => void = () => {}): Fact[] {
  const facts: Fact[] = [], windows = WINDOWS.test(cwd ?? ''), { text, bodies } = lift(cmd), kept: (string | null)[] = [];
  let dir = cwd;
  const add = (op: 'write' | 'delete', p: string | undefined) => { if (p) typed(op, p); const what = p === undefined ? null : resolve(p, dir, windows); if (what) facts.push({ op, what }); };
  const run = (words: string[], body: string): void => {
    while (words.length && LEAD.test(words[0])) words = words.slice(1);
    if (!words.length) return;
    const name = words[0].split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat)$/, ''), args = words.slice(1).filter(Boolean), line = words.join(' ');
    if (CHECKS.some(re => re.test(line) || re.test([name, ...args].join(' ')))) facts.push({ op: 'check', what: line.replace(/\s+/g, ' ').slice(0, 160) });
    // PowerShell names its arguments; everywhere else what isn't a flag is a file
    const named = (...keys: string[]) => { const i = args.findIndex(a => keys.includes(a.toLowerCase())); return i < 0 ? undefined : args[i + 1]; };
    const files = args.filter((a, i) => !/^-/.test(a) && !TAKES.test(args[i - 1] ?? ''));
    switch (name) {
      case 'cd': case 'chdir': case 'pushd': case 'set-location': case 'sl': case 'push-location': {
        const to = named('-path', '-literalpath') ?? files.find(f => f.toLowerCase() !== '/d');
        if (to === '.') return;
        dir = to === undefined ? null : /^\.\.([\\/]\.\.)*[\\/]?$/.test(to) && dir ? (WINDOWS.test(dir) ? win32 : posix).resolve(dir, to) : resolve(to, dir, windows); return;
      }
      case 'popd': case 'pop-location': dir = null; return;
      case 'bash': case 'sh': case 'zsh': case 'dash': case 'powershell': case 'pwsh': case 'cmd': {
        const i = args.findIndex(a => /^(-\w*c|-command|\/c)$/i.test(a)); if (i < 0 || depth > 2) return;
        const rest = args.slice(i + 1);
        if (rest.length === 1) facts.push(...shellFacts(rest[0], dir, depth + 1, typed)); else run(rest, body); return;
      }
      case 'tee': case 'touch': files.forEach(f => add('write', f)); return;
      case 'tee-object': case 'set-content': case 'add-content': case 'out-file': case 'export-csv': case 'sc': case 'ac':
        (named('-path', '-literalpath', '-filepath') ?? files[0] ?? '').split(',').forEach(f => add('write', f)); return;
      case 'new-item': case 'ni': {
        if (!/^file$/i.test(named('-itemtype', '-type') ?? '')) return;
        const at = named('-path') ?? files.find(f => !/^file$/i.test(f)), own = named('-name'); add('write', own ? (at ? `${at}/${own}` : own) : at); return;
      }
      case 'curl': case 'wget': case 'invoke-webrequest': case 'iwr': { const i = args.findIndex(a => (name === 'wget' ? /^(-O|--output-document)$/ : /^(-o|--output|-outfile)$/i).test(a) && a !== (name === 'curl' ? '-O' : '')); if (i >= 0) add('write', args[i + 1]); return; }
      case 'sed': case 'gsed': case 'perl': {
        if (!args.some(a => (name === 'perl' ? /^-\w*i/ : /^(-i|-[nErsz]+i|--in-place)/).test(a))) return;
        const e = args.some(a => /^(-\w*e|--expression.*|-f)$/.test(a)), l = args.filter((a, i) => !/^-/.test(a) && !/^(-\w*e|-f)$/.test(args[i - 1] ?? ''));
        l.slice(e ? 0 : 1).forEach(f => add('write', f)); return;
      }
      case 'cp': case 'copy': case 'copy-item': case 'cpi': case 'mv': case 'move': case 'move-item': case 'mi': {
        const to = named('-destination') ?? files.at(-1), from = [named('-path', '-literalpath'), ...(named('-destination') === undefined ? files.slice(0, -1) : files)].filter((x): x is string => !!x);
        if (!to || !from.length) return;
        const moves = /^m/.test(name), base = (f: string) => f.split(/[\\/]/).filter(Boolean).pop() ?? f;
        if (moves) from.forEach(f => add('delete', f));
        if (args.some(a => /^(-\w*[rRa]\w*|--recursive|--archive|-recurse)$/.test(a) && !/^-(path|destination|literalpath|force)$/i.test(a))) { typed('write', `${to.replace(/[\\/]$/, '')}/`); return; } // a whole folder: its files aren't named
        const into = from.length > 1 || /[\\/]$|^\.{1,2}$/.test(to) || (!/\.[\w-]+$/.test(base(to)) && /\.\w+$/.test(base(from[0])));
        if (into) from.forEach(f => add('write', `${to.replace(/[\\/]$/, '')}/${base(f)}`)); else add('write', to);
        return;
      }
      case 'rm': case 'del': case 'erase': case 'unlink': case 'rmdir': case 'rd': case 'remove-item': case 'ri':
        [named('-path', '-literalpath'), ...files].filter((x): x is string => !!x).flatMap(f => f.split(',')).forEach(f => add('delete', f)); return;
    }
    if (/^(node|deno|bun|python[\d.]*|py|ruby|tsx)$/.test(name)) for (const code of [body, ...args.filter(a => /[(\n]/.test(a))]) for (const re of WRITES) for (const m of code.matchAll(re)) add('write', m[2]);
  };
  for (const p of split(text, bodies)) {
    if (p === '(') { kept.push(dir); continue; }
    if (p === ')') { if (kept.length) dir = kept.pop()!; continue; } // a subshell's cd ends with it
    if (p.words[0] !== '[[') p.out.forEach(f => add('write', f));
    run(p.words, p.body);
  }
  return facts;
}
