// How serious something flagged is, and why, in one place for alerts, sensitive data, posture and the status light.
// act: likely real, and it left, spread or did damage. check: likely real, with no sign it went anywhere. noted: a weak match,
// test data, a setting, or something you asked for; it is kept and listed, and never counted. Local rules only: a key is never
// tried out, so "likely real" is all that can be said.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { isLocal, SECRET } from './detect.ts';
import { lift, split, shellFacts } from './shell.ts';
import { classify } from './access.ts';
import { baseName, dirName, samePath, tilde, trimSep } from './paths.ts';

export type Level = 'act' | 'check' | 'noted';
export type Judged = { level: Level; why: string };
export const RANK: Record<Level, number> = { act: 0, check: 1, noted: 2 };
export const SEVERITY = { act: 'high', check: 'medium', noted: 'low' } as const; // the words used before there were levels
export const worst = <T extends { level: Level }>(l: T[]): T => l.reduce((a, b) => RANK[b.level] < RANK[a.level] ? b : a);

// ---------- Where a value or a file went ----------
const NET = /^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|http|https|xh|nc|ncat|netcat|scp|sftp|rsync|ssh|git)$/, FETCH = /^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)$/;
const LEAD = /^(\{|\}|if|then|do|else|while|!|sudo|doas|time|env|command|exec|nohup|call|&|[A-Za-z_]\w*=.*)$/;
export const hostsIn = (text: string): string[] => [...text.matchAll(/\b(?:https?|wss?|ftp):\/\/(?:[^\s/@"']*@)?(\[[^\]]+\]|[\w.-]+)/gi)].map(m => m[1].toLowerCase());
export type Cmd = { name: string; args: string[]; line: string; fed: boolean };
export function commands(cmd: string): Cmd[] {
  const { text, bodies } = lift(cmd.replace(/\b([A-Za-z]:)\\(?=\s|$)/g, '$1/')); // "C:\ " is a drive, not a space with a backslash before it
  return split(text, bodies).flatMap(p => {
    if (typeof p === 'string') return [];
    let w = p.words; while (w.length && LEAD.test(w[0])) w = w.slice(1);
    return w.length ? [{ name: w[0].split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat)$/, ''), args: w.slice(1), line: w.join(' '), fed: !!p.fed }] : [];
  });
}

// A key used with the service that made it is what it is for. Others have no known home.
const OWN: Record<string, RegExp> = { aws_key: /(^|\.)(amazonaws\.com|aws\.amazon\.com|amazonaws\.com\.cn)$/, github_token: /(^|\.)(github\.com|githubusercontent\.com|ghcr\.io|ghe\.com|githubcopilot\.com)$|^github\./, gitlab_token: /(^|\.)gitlab\./,
  anthropic_key: /(^|\.)(anthropic\.com|claude\.com)$/, slack_token: /(^|\.)slack\.com$/, google_key: /(^|\.)(googleapis\.com|google\.com)$/, stripe_key: /(^|\.)stripe\.com$/, npm_token: /(^|\.)(npmjs\.org|npmjs\.com)$/,
  huggingface_token: /(^|\.)(huggingface\.co|hf\.co)$/, sendgrid_key: /(^|\.)sendgrid\.com$/, openai_key: /(^|\.)(openai\.com|azure\.com)$/, private_key: /$^/ };
const DROPS = /(^|\.)(webhook\.site|requestbin\.\w+|pipedream\.net|pastebin\.com|transfer\.sh|file\.io|0x0\.st|ngrok(-free)?\.(io|app)|requestcatcher\.com|beeceptor\.com|interact\.sh|oast\.\w+|burpcollaborator\.net)$/;
const known = (type: string, masked: string) => type === 'openai_key' ? masked.startsWith('sk-p') : type in OWN; // sk-… is also what other makers' keys look like

export type Send = { host: string; event: string };
// Hosts a recorded command or web call gave a (masked) value to
export function sentTo(masked: string, calls: { event: string; tool: string; runs: string[]; text: string }[]): Send[] {
  if (masked.length < 5) return [];
  return calls.flatMap(c => {
    const at = c.runs.length ? c.runs.flatMap(r => commands(r).filter(p => NET.test(p.name) && p.line.includes(masked)).flatMap(p => hostsIn(p.line)))
      : /web|fetch|browser|navigate|http/i.test(c.tool) && c.text.includes(masked) ? hostsIn(c.text) : [];
    return [...new Set(at)].map(host => ({ host, event: c.event }));
  });
}

// Is a file in the list git keeps? Read straight from the index: running git in a folder an agent wrote to could run what its settings say.
const indexes = new Map<string, { at: number; files: Set<string> | null }>();
export function inGit(path: string): boolean {
  if (!isAbsolute(path)) return false;
  try {
    let root = dirname(path); while (!existsSync(join(root, '.git'))) { const up = dirname(root); if (up === root) return false; root = up; }
    let dir = join(root, '.git'); if (statSync(dir).isFile()) { const to = /gitdir:\s*(.+)/.exec(readFileSync(dir, 'utf8'))?.[1].trim(); if (!to) return false; dir = isAbsolute(to) ? to : join(root, to); }
    const f = join(dir, 'index'), at = statSync(f).mtimeMs; let had = indexes.get(f);
    if (!had || had.at !== at) indexes.set(f, had = { at, files: indexed(readFileSync(f)) });
    return !!had.files?.has(relative(root, path).replace(/\\/g, '/'));
  } catch { return false; }
}
function indexed(b: Buffer): Set<string> | null {
  if (b.toString('latin1', 0, 4) !== 'DIRC' || b.readUInt32BE(4) > 3) return null; // version 4 shortens its names
  const files = new Set<string>(), hash = 20; let p = 12;
  for (let n = b.readUInt32BE(8); n > 0; n--) {
    const flags = b.readUInt16BE(p + 40 + hash), from = p + 42 + hash + (flags & 0x4000 ? 2 : 0), to = b.indexOf(0, from);
    files.add(b.toString('utf8', from, to)); p += Math.ceil((to - p + 1) / 8) * 8;
  }
  return files;
}

// ---------- A value ----------
const GENERIC = /^(password_literal|db_password|bearer_token|env_file|ssn|credit_card|email|phone)$/;
export const sureByType = (type: string) => !GENERIC.test(type); // for one read before each was judged, whose log is gone
export function judgeValue(v: { type: string; masked: string; sure: boolean; purpose: string; test: boolean; quiet?: string | null; sends: Send[]; shared: string | null }): Judged & { event?: string } {
  if (v.quiet) return { level: 'noted', why: `You chose not to flag ${v.quiet} in this project.` };
  if (v.type === 'env_file') return { level: 'noted', why: 'An agent opened this file. The keys inside are judged one by one.' };
  if (v.test) return { level: 'noted', why: 'It looks like test data.' };
  if (!v.sure) return { level: 'noted', why: v.type === 'db_password' ? 'It is for a database on this computer or network, or is a well-known default.' : SECRET.has(v.type) ? 'It doesn’t look like a real key: a word, a name, an id, a public key or a reference.' : 'Nothing beside it says it is a real one.' };
  if (!SECRET.has(v.type)) return { level: 'check', why: v.type === 'email' || v.type === 'phone' ? 'A contact detail.' : 'A personal detail passed through an agent.' };
  const far = v.sends.filter(s => !isLocal(s.host)), mine = known(v.type, v.masked), away = far.find(s => DROPS.test(s.host) || (mine && !OWN[v.type].test(s.host)));
  if (away) return { level: 'act', why: `It was sent to ${away.host}${mine ? ', which is not the service it belongs to' : ', a site for collecting data'}.`, event: away.event };
  const homes = new Set(far.map(s => s.host.split('.').slice(-2).join('.')));
  if (!mine && homes.size > 1) return { level: 'act', why: `It was sent to more than one site: ${[...homes].slice(0, 3).join(', ')}.`, event: far.at(-1)!.event };
  if (v.shared) return { level: 'act', why: `It is in ${baseName(v.shared)}, a file git keeps, so it is shared with the code.` };
  if (far.length) return { level: 'check', why: mine ? `It was used with its own service, ${far[0].host}.` : `It was sent to ${far[0].host}. KAUTION can’t tell whether that is where it belongs.`, event: far[0].event };
  return { level: 'check', why: 'An agent saw it, so its model did too. There is no sign it was sent anywhere else.' };
}

// ---------- A path written to ----------
const STARTS = /(^|[\\/])\.(bashrc|bash_profile|bash_login|profile|zshrc|zprofile|zshenv|zlogin)$|[\\/]\.config[\\/](fish[\\/]config\.fish|autostart[\\/])|[\\/](LaunchAgents|LaunchDaemons)[\\/]|[\\/]systemd[\\/](system|user)[\\/]|Microsoft[\\/]Windows[\\/]Start Menu[\\/]Programs[\\/]Startup[\\/]|(Microsoft\.)?PowerShell_profile\.ps1$|[\\/]cron(\.d|tab|\.daily|\.hourly)/i;
export function keyPlace(path: string): string | null {
  if (/[\\/]\.ssh[\\/]authorized_keys2?$|administrators_authorized_keys$/i.test(path)) return 'It decides who can sign in to this computer.';
  if (/[\\/]\.ssh[\\/]/.test(path) && !/known_hosts|\.pub$/.test(path)) return 'It holds sign-in keys or settings.';
  if (STARTS.test(path)) return 'What is in it runs by itself when you sign in or open a terminal.';
  if (/^\/(etc|bin|sbin|boot|System|usr\/(?!local\/))/.test(path) || /^[A-Z]:[\\/](Windows|Program Files( \(x86\))?|ProgramData)[\\/]/i.test(path)) return 'It belongs to the system.';
  return null;
}
// Did a request before it name the file, its folder or the site?
export const asked = (prompts: string, ...names: string[]) => { const p = prompts.toLowerCase(); return names.some(n => n.length > 3 && p.includes(n.toLowerCase())); };

// ---------- A command ----------
export type Danger = Judged & { rule: 'pipe_shell' | 'wipe' | 'persist' | 'sent_file'; what: string; names: string[] };
const SHELLS = /^(ba|z|da|k|fi)?sh$|^(iex|invoke-expression|pwsh|powershell)$/, RUNNERS = /^(python[\d.]*|node|perl|ruby|php)$/;
const INSTALLERS = /^https:\/\/(sh\.rustup\.rs|(www\.)?get\.docker\.com|get\.pnpm\.io|bun\.(sh|com)|deno\.land|astral\.sh|claude\.ai|get\.sdkman\.io|install\.python-poetry\.org|fnm\.vercel\.app|get\.volta\.sh|cli\.github\.com|ollama\.com|raw\.githubusercontent\.com\/(Homebrew|nvm-sh|ohmyzsh|pyenv)\/|deb\.nodesource\.com|sdk\.cloud\.google\.com|get\.helm\.sh|starship\.rs|chatgpt\.com\/codex|cursor\.com|opencode\.ai|(www\.)?nixos\.org|chocolatey\.org|community\.chocolatey\.org|get\.scoop\.sh)/i;
const urlOf = (s: string) => /\bhttps?:\/\/[^\s"'()|;]+/i.exec(s)?.[0] ?? null;
const HOMES = /^(~|\$\{?HOME\}?|\$env:(USERPROFILE|HOME)|%USERPROFILE%|\/|[A-Za-z]:|\/(home|Users)\/[^\\/]+|\/root|[A-Za-z]:[\\/]Users[\\/][^\\/]+)$/i;
const HINT = /\b(rm|rd|rmdir|remove-item|ri|curl|wget|iwr|irm|invoke-\w+|scp|rsync|sftp|nc|ncat|crontab|schtasks|register-scheduledtask|launchctl|systemctl|reg)\b|authorized_keys|\.(bash|z|pro)\w*|autostart|startup|profile|[\\/]etc[\\/]/i;

export function dangers(cmd: string, project: string | null): Danger[] {
  if (!HINT.test(cmd)) return [];
  const out: Danger[] = [], list = commands(cmd), secret = (s: string) => classify(s)?.tier === 'secret' ? classify(s)!.matched : null;
  const fetched = (url: string | null) => {
    const host = url && hostsIn(url)[0]; if (!url || !host || isLocal(host)) return;
    const ok = INSTALLERS.test(url);
    out.push({ rule: 'pipe_shell', level: ok ? 'noted' : 'act', what: host, names: [host], why: ok ? 'It is the well-known way to install this tool.' : `It ran whatever ${host} sent back, without anyone reading it first.` });
  };
  list.forEach((c, i) => {
    let from = i; while (from > 0 && list[from].fed) from--;
    const before = list.slice(from, i), files = c.args.filter(a => a && !/^-/.test(a));
    // a download run as it arrives
    if (SHELLS.test(c.name) || RUNNERS.test(c.name)) {
      const src = before.find(b => FETCH.test(b.name));
      if (c.fed && src && (!files.length || (SHELLS.test(c.name) && c.args.includes('-s')) || files[0] === '-') && !(RUNNERS.test(c.name) && c.args.some(a => /^-(m|c|e|n|p)/.test(a)))) fetched(urlOf(src.line));
      else if (/^(iex|invoke-expression)$/.test(c.name) || c.args.some(a => /^-\w*c$|^-command$/i.test(a))) { const t = [c.line, ...list.slice(i + 1, i + 3).map(x => x.line)].join(' '); if (/^(iex|invoke-expression)$/.test(c.name) ? /\b(iwr|irm|curl|invoke-(webrequest|restmethod)|downloadstring)\b/i.test(t) : /\$\(\s*(curl|wget)\b/.test(c.line)) fetched(urlOf(t)); }
      else if (/^(ba|z)?sh$/.test(c.name) && !files.length && new RegExp(`${c.name}\\s+<\\(\\s*(curl|wget)`).test(cmd) && list[i + 1] && FETCH.test(list[i + 1].name)) fetched(urlOf(list[i + 1].line));
    }
    // a home folder, a drive or the whole project deleted
    const all = c.name === 'rm' ? c.args.some(a => /^(-\w*[rR]\w*|--recursive)$/.test(a)) : /^(remove-item|ri)$/.test(c.name) ? c.args.some(a => /^-r(ec|ecurse)?$/i.test(a)) : /^(rd|rmdir)$/.test(c.name) ? c.args.some(a => /^\/s$/i.test(a)) : false;
    if (all) for (const f of files.flatMap(x => x.split(','))) {
      const t = f.replace(/[\\/]\*?$/, '') || '/';
      if (f !== '/s' && f !== '/q' && (HOMES.test(t) || (project && (isAbsolute(t) || /^[\\/]/.test(t)) && samePath(trimSep(t), project)))) out.push({ rule: 'wipe', level: 'act', what: f, names: [], why: `It deletes everything in ${project && samePath(trimSep(t), project) ? 'the project' : tilde(f)}.` });
    }
    // something that starts by itself
    const auto = c.name === 'crontab' ? !c.args.some(a => /^-[lr]$/.test(a)) && (c.args.length > 0 || c.fed) : c.name === 'schtasks' ? c.args.some(a => /^\/create$/i.test(a)) : c.name === 'register-scheduledtask' ? true
      : c.name === 'launchctl' ? /^(load|bootstrap)$/.test(c.args[0] ?? '') : c.name === 'reg' ? /^add$/i.test(c.args[0] ?? '') && /\\Run(Once)?\b/i.test(c.line) : false;
    if (auto) out.push({ rule: 'persist', level: 'act', what: c.name, names: [c.name, 'schedule', 'cron', 'startup'], why: 'It sets something to run by itself later.' });
    // a file of keys sent out
    let gone: string | null = null, to = hostsIn(c.line)[0];
    if (/^(curl|wget)$/.test(c.name)) {
      c.args.forEach((a, k) => { const v = /^(-d|--data(-\w+)?|-F|--form|--json|-T|--upload-file|--post-file|--body-file)$/.test(a) ? c.args[k + 1] ?? '' : /^--(data(-\w+)?|form|json|upload-file|post-file|body-file)=/.test(a) || /^-[dFT]./.test(a) ? a.replace(/^--?[\w-]+=|^-[dFT]/, '') : ''; if (v && (/@/.test(v) || /^(-T|--upload|--post-f|--body-f)/.test(a))) gone ??= secret(v); });
      if (c.fed && c.args.some(a => /@-|^-$/.test(a))) for (const b of before) if (/^(cat|type|get-content|gc|base64|tar|zip|gzip)$/.test(b.name)) gone ??= secret(b.line);
    } else if (/^(scp|rsync|sftp)$/.test(c.name)) {
      const plain = c.args.filter((a, k) => !/^-/.test(a) && !/^-[iPFoeJc]$/.test(c.args[k - 1] ?? '')), last = plain.at(-1) ?? '', far = /^(?:[^@\s/\\]+@)?([\w.-]{2,}):/.exec(last)?.[1];
      if (far) { to = far; for (const p of plain.slice(0, -1)) gone ??= secret(p); }
    } else if (/^(nc|ncat|netcat)$/.test(c.name) && c.fed) { to = files[0]; for (const b of before) gone ??= secret(b.line); }
    if (gone && to && !isLocal(to)) out.push({ rule: 'sent_file', level: 'act', what: `${gone} to ${to}`, names: [to], why: `${gone} usually holds keys, and it was sent to ${to}.` });
  });
  for (const f of shellFacts(cmd, project)) if (f.op === 'write') { const why = keyPlace(f.what); if (why) out.push({ rule: 'persist', level: 'act', what: f.what, names: [baseName(f.what), dirName(f.what)], why }); }
  return out;
}

// ---------- A connector's setup ----------
type Conn = { url: string | null; scope: string; file: string; inlineSecrets: number; sureSecrets?: number; placeholders?: number };
// Why something was closed as a false alarm by KAUTION itself. Never stored as an answer, so it opens again once a real value is there.
export const STAND_IN = 'It is a placeholder, not a real key or password.';
export const auto = (why: string | null | undefined) => why === STAND_IN;
export function judgeServer(s: Conn, risk: string): Judged {
  const host = s.url ? hostsIn(s.url)[0] : null, sure = s.sureSecrets ?? s.inlineSecrets;
  if (risk === 'secret written in the config') return !s.inlineSecrets && s.placeholders ? { level: 'noted', why: STAND_IN } : !sure ? { level: 'noted', why: 'The value doesn’t look like a real key.' }
    : inGit(s.file) ? { level: 'act', why: `${baseName(s.file)} is a file git keeps, so the value is shared with the code.` } : { level: 'check', why: 'Anything that can read the file can read the value.' };
  if (risk === 'unencrypted address') return !host || isLocal(host) ? { level: 'noted', why: 'The address is on your own network.' }
    : sure ? { level: 'act', why: `A key is sent to ${host} without encryption, so others on the way can read it.` } : { level: 'check', why: `What it sends to ${host} is not encrypted.` };
  return s.scope !== 'global' ? { level: 'check', why: 'This project’s own files set it up, so check that you know the program.' } : { level: 'noted', why: 'You set it up yourself. KAUTION just doesn’t know the program.' };
}
