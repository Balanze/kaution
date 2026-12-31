// Which files a shell command really touches, for Access review: a name in a message, a search pattern or a script's own text
// is not an access. bash, PowerShell and cmd. Where it can't be told what a command does with a file, the file is kept as used.
import { lift, shellFacts, split } from './shell.ts';

export type Touch = { how: 'use' | 'change'; what: string; by?: string[]; op?: 'write' | 'delete' }; // by: the program and its words, for a use

const TALKS = /^(echo|printf|write-(host|output|warning|error|verbose)|read|true|false|:)$/; // its words are only shown
const LOOKS = /^(ls|dir|ll|stat|test|\[|\[\[|which|where|basename|dirname|mkdir|du|realpath|readlink|resolve-path|test-path|get-childitem|gci|get-item|gi|get-itemproperty|split-path|join-path|find|fd|tree|chmod|chown|icacls)$/; // whether it is there, not what is in it
const PATTERN = /^(grep|egrep|fgrep|rg|ag|ack|findstr|select-string|sls|sed|gsed|awk|gawk|perl|jq|yq|tr)$/; // its first word is what to look for
const HANDS = /^(ssh|wsl|docker|podman|kubectl|eval|su|sudo|xargs|start-process|invoke-expression|iex|bash|sh|zsh|dash|ksh|cmd|powershell|pwsh|watch|timeout|nohup|script)$/; // runs a command given as text
const RUNS_CODE = /^(node|deno|bun|tsx|ts-node|python[\d.]*|py|ruby|php|perl)$/, SHELL = /^(ba|z|da|k)?sh$/;
const SAYS = /^(-m|--message|-F|--title|--body|--notes|--description|-am)$/; // what follows is a message (git, gh)
const LEAD = /^(\{|\}|if|then|do|else|elif|while|until|!|sudo|time|env|command|exec|nohup|call)$/;
const ABS = /^(~|[\\/]|[A-Za-z]:[\\/])/;
const nameOf = (w: string) => w.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

// ---------- Code given on the command line ----------
const TEXT = /"""([\s\S]*?)"""|'''([\s\S]*?)'''|`((?:\\[\s\S]|[^`\\])*)`|"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'/g;
const REACHES = /\b(open|read\w*|createReadStream|load\w*|copy\w*|cp\w*|rename\w*|exec\w*|spawn\w*|system|popen|check_output|run|require|fetch|post|put|upload\w*)\s*\(|\$\s*`/i;
// A script's paths: only a text that is a path and nothing else. Written to when the script says so, by the path or by the name
// it was given; otherwise used, if the script reaches for files or programs at all.
function inCode(code: string): Touch[] {
  const out: Touch[] = [], reaches = REACHES.test(code);
  for (const m of code.matchAll(TEXT)) {
    const t = m.slice(1).find(x => x !== undefined)!.replace(/\\\\/g, '\\'); if (!t || t.length > 300 || /[\n|;]/.test(t)) continue;
    if (/\s/.test(t) && !/^(~|\.{0,2}[\\/]|[A-Za-z]:[\\/])/.test(t)) { if (/^\S*(cat|type|cp|scp|curl|get-content)\s/i.test(t) && /\b(exec\w*|spawn\w*|system|popen|check_output|run)\s*\(/i.test(code)) out.push(...touches(t, null, 1)); continue; }
    const before = code.slice(Math.max(0, m.index - 80), m.index), after = code.slice(m.index + m[0].length, m.index + m[0].length + 60), as = /([A-Za-z_$][\w$]*)\s*=\s*(?:r|(?:\w+\.)*(?:Path|join|resolve)\((?:[^()\n]*,\s*)?)?$/.exec(before)?.[1]?.replace(/\$/g, '\\$');
    const writes = /(write|append)File(Sync)?\(\s*$|createWriteStream\(\s*$|(unlink|rm)(Sync)?\(\s*$|(WriteAll|AppendAll)\w*\(\s*$/i.test(before) || /^\s*,\s*(mode\s*=\s*)?['"][wax]/.test(after) && /open\(\s*r?$/.test(before) || /^\s*\)\s*\.(write_|open\(\s*['"][wax]|unlink)/.test(after)
      || !!as && new RegExp(`((write|append)File(Sync)?|createWriteStream|unlink(Sync)?|rmSync)\\(\\s*${as}\\b|open\\(\\s*${as}\\s*,\\s*(mode\\s*=\\s*)?['"][wax]|\\b${as}\\s*\\.(write_|open\\(\\s*['"][wax]|unlink)`).test(code);
    if (writes) out.push({ how: 'change', what: t }); else if (reaches) out.push({ how: 'use', what: t });
  }
  return out;
}

// ---------- A command line ----------
export function touches(cmd: string, cwd: string | null, depth = 0): Touch[] {
  if (depth > 3) return [];
  let by: string[] | undefined;
  const out: Touch[] = [], use = (what: string) => { if (what) out.push({ how: 'use', what, ...(by ? { by } : {}) }); }, change = (what: string, op: 'write' | 'delete' = 'write') => { if (what) out.push({ how: 'change', what, op }); };
  // what is known to be written or deleted, as it was typed and as a full path
  for (const f of shellFacts(cmd, cwd, 0, (op, typed) => change(typed, op))) if (f.op !== 'check') change(f.what, f.op);
  for (const m of cmd.matchAll(/@(['"])\r?\n([\s\S]*?)\r?\n\1@\s*\|\s*(\S+)/g)) if (RUNS_CODE.test(nameOf(m[3]))) out.push(...inCode(m[2])); // PowerShell's text, given to an interpreter
  const { text, bodies } = lift(cmd);
  // .NET from PowerShell: in the command itself, not in text it writes to a file
  for (const m of text.matchAll(/\bRead(?:All\w*|Lines)\(\s*['"]([^'"\n]+)/g)) use(m[1]);
  for (const m of text.matchAll(/\b(?:WriteAll|AppendAll)\w*\(\s*['"]([^'"\n]+)/g)) change(m[1]);
  const passes = /\bxargs\b|\s-(exec|execdir|delete|ok)\b|foreach-object|%\s*\{/i.test(text); // what is listed is handed on

  let here = ''; // the folder it went to: a name after that is in it
  for (const p of split(text, bodies)) {
    if (typeof p === 'string') continue;
    let words = p.words;
    for (; words.length; words = words.slice(1)) { const a = /^\w+=(.+)$/s.exec(words[0]); if (a) use(a[1]); else if (!LEAD.test(words[0])) break; } // F=.env; cat $F
    if (!words.length) continue;
    const name = nameOf(words[0]), args = words.slice(1), code = RUNS_CODE.test(name); by = words;
    // $(…) and `…` run wherever they stand
    for (const w of words) for (const m of w.matchAll(/\$\(([\s\S]+)\)|`([^`]+)`/g)) if (!code) out.push(...touches(m[1] ?? m[2], cwd, depth + 1));
    if (code && p.body) out.push(...inCode(p.body).map(t => ({ ...t, by: words }))); else if (SHELL.test(name) && p.body) out.push(...touches(p.body, cwd, depth + 1));
    if (/^(cd|chdir|pushd|set-location|sl|push-location)$/.test(name)) { const to = args.find(a => !/^(-|\/d$)/i.test(a)) ?? ''; here = !to || to === '-' ? '' : ABS.test(to) || !here ? to.replace(/[\\/]*$/, '/') : here + to.replace(/[\\/]*$/, '/'); continue; }
    if (TALKS.test(name) || LOOKS.test(name) && !passes) continue;
    if (name === 'git' && /^(commit|log|status|ls-files|check-ignore|tag|branch|init|config|remote)$/.test(args.find(a => a[0] !== '-') ?? '')) continue; // git's messages, and lists of names
    if (args.some(a => /^(--write|--fix|--in-place)$/.test(a)) || /^(rsync|install|ln|unzip|tar)$/.test(name)) { const files = args.filter(a => a[0] !== '-'); for (const f of /^(rsync|install|ln)$/.test(name) ? files.slice(-1) : /^(unzip|tar)$/.test(name) ? [args[args.findIndex(a => /^(-d|-C|--directory)$/.test(a)) + 1 || -1] ?? ''] : files) change(f); }
    let pattern = PATTERN.test(name) && !args.some(a => /^(-e|-f|--regexp|--expression|-pattern)$/i.test(a));
    args.forEach((w, i) => {
      if (SAYS.test(args[i - 1] ?? '') && /^(git|gh|glab|hub)$/.test(name)) return;
      if (PATTERN.test(name) && /^(-e|--regexp|--expression|-pattern)$/i.test(args[i - 1] ?? '')) return;
      if (pattern && !/^-/.test(w)) { pattern = false; return; }
      if (code && (/[(\n;]/.test(w) || /^(-\w*[ecp]|--eval|--print)$/.test(args[i - 1] ?? ''))) { out.push(...inCode(w).map(t => ({ ...t, by: words }))); return; }
      if (/\s/.test(w)) {
        if (HANDS.test(name)) out.push(...touches(w, cwd, depth + 1));
        else if (/^([\w-]+=)?@?["']?(~|\.{0,2}[\\/]|[A-Za-z]:[\\/])/.test(w) && !/\n/.test(w)) use(w); // a path with a space in it
        return; // a sentence
      }
      use(w); if (here && !/^-/.test(w) && !ABS.test(w)) use(here + w);
    });
  }
  return out;
}

// ---------- package.json ----------
// Every project's holds commands, and most changes are to its dependencies. Worth a look is what runs by itself: a script that
// npm runs on install or around another one, or one that downloads or runs hidden code.
const BY_ITSELF = /["']((pre|post)[\w:-]+|install|prepare|prepack|prepublish\w*)["']\s*:/, RISKY = /\b(curl|wget|iwr|invoke-\w+|iex|powershell|pwsh|base64|eval|nc)\b|\|\s*(ba|z)?sh\b|node\s+-e|https?:\/\/(?!registry\.npmjs|(www\.)?github\.com)/i;
export function runsItself(change: string | null): boolean {
  if (!change) return true; // it isn't known what changed
  const now = change.split('\n').filter(l => /^\+/.test(l)).join('\n') || (/^[-@]/m.test(change) ? '' : change);
  return BY_ITSELF.test(now) || RISKY.test(now);
}
