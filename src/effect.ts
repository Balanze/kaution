// What one recorded call did to a file: read it, wrote it, deleted it, copied it or sent it away, how, and what is known of the
// contents. Worked out from what the agent asked for, as logs don't say what a command did in the end. KAUTION never keeps
// what a file held: for a read it knows only the keys and personal data it saw in the answer, masked.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Db } from './db.ts';
import { classify, commandHit, slash, type Action, type Item } from './access.ts';
import { redact } from './detect.ts';
import { lift, split } from './shell.ts';
import { touches, type Touch } from './touch.ts';

// used: a program was given the file, and it can't be told what it did with it
export type Op = 'read' | 'wrote' | 'deleted' | 'copied' | 'sent' | 'loaded' | 'used';
export type Effect = { ops: Op[]; files: string[]; how: string[]; wrote: string | null };
const ORDER: Op[] = ['sent', 'deleted', 'wrote', 'copied', 'read', 'loaded', 'used'];

const hostOf = (args: string[]) => { for (const a of args) { const m = /^(?:https?|ftp):\/\/(?:[^/@\s]*@)?([^/\s:?#]+)/i.exec(a) ?? /^(?:[\w.-]+@)?([\w-][\w.-]+):(?!\\)/.exec(a); if (m && m[1].length > 1) return m[1]; } return null; };
// What a program does with a file it is given, said in one line
function byProgram(name: string, args: string[], file: string): [Op, string] {
  const has = (re: RegExp) => args.some(a => re.test(a)), far = hostOf(args);
  if (/^(cat|type|head|tail|less|more|bat|get-content|gc|nl|od|xxd|hexdump|strings|base64|read\w*)$/.test(name)) return ['read', `${name} read the file.`];
  if (/^(grep|egrep|fgrep|rg|ag|ack|findstr|select-string|sls)$/.test(name)) return ['read', `${name} searched it. Only the lines that match are given back.`];
  if (/^(sed|gsed|awk|gawk|perl|jq|yq|cut|sort|uniq|wc|diff|cmp|tr)$/.test(name)) return ['read', `${name} read it and gave back a part or a changed copy.`];
  if (name === 'source' || name === '.') return ['loaded', 'Its settings were loaded into the shell, for the commands after it.'];
  if (/^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)$/.test(name)) return ['sent', `${name} was given the file${far ? ` in a request to ${far}` : ''}.`];
  if (/^(scp|sftp|rsync)$/.test(name) && far) return args.at(-1)?.includes(':') ? ['sent', `${name} copied it to ${far}.`] : ['copied', `${name} copied it from ${far}.`];
  if (name === 'ssh') return ['read', `ssh ran a command that uses it${far ? ` on ${far}` : ''}.`];
  if (/^(install|ln)$/.test(name)) return ['copied', `${name} used it as the file to copy or link.`];
  if (/^(tar|zip|7z|gzip|compress-archive)$/.test(name)) return ['copied', `${name} put it in an archive.`];
  if (name === 'git') { const sub = args.find(a => a[0] !== '-') ?? ''; return /^(show|diff|cat-file|blame|grep)$/.test(sub) ? ['read', `git ${sub} showed what it holds, or held.`] : sub === 'add' ? ['copied', 'git add put it in what will be committed.'] : ['used', `git ${sub} was run on it.`]; }
  if (has(/^--env-file/)) return ['loaded', `${name} loaded its settings for the program it started.`];
  if (/^(node|deno|bun|tsx|ts-node|python[\d.]*|py|ruby|php)$/.test(name)) return ['read', `A script run with ${name} opens it.`];
  if (name === 'openssl' || name === 'ssh-keygen' || name === 'ssh-add') return ['read', `${name} read the key in it.`];
  return ['used', `${name || 'A program'} was given the file ${file}. What it did with it can’t be told from the command.`];
}
// A file as it was given to a program, without the option it came in: file=@.env, --env-file=.env, HEAD:.env
const bareFile = (f: string) => f.replace(/^--?[\w-]+=/, '').replace(/^[\w-]+=(?=@)/, '').replace(/^@/, '').replace(/^(HEAD[~^\d]*|[0-9a-f]{7,40}):/, '');
const MOVES = /^(cp|copy|copy-item|cpi|mv|move|move-item|mi)$/, DROPS = /^(rm|del|erase|unlink|rmdir|rd|remove-item|ri)$/;
const nameOf = (w: string) => w.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

export function effectOf(action: Action, target: string, project: string | null, op: string | null = null): Effect {
  if (action !== 'run') {
    const w: Op = action === 'read' ? 'read' : op === 'delete' ? 'deleted' : 'wrote';
    return { ops: [w], files: [target], how: [w === 'read' ? 'The agent opened it with its own file reader, so it saw what is in it.' : w === 'deleted' ? 'The agent deleted it with its own tool.' : op === 'add' ? 'The agent made this file with its own tool.' : 'The agent changed it with its own editing tool.'], wrote: null };
  }
  const best = commandHit(target, project); if (!best) return { ops: ['used'], files: [], how: [], wrote: null };
  const mine = (t: string) => { const h = classify(t); return !!h && h.tier === best.tier; }, hits = touches(target, project).filter((t: Touch) => mine(t.what) && (best.tier === 'secret' || t.how === 'change') && !(t.by && (MOVES.test(nameOf(t.by[0])) || DROPS.test(nameOf(t.by[0]))))).map(t => ({ ...t, what: bareFile(t.what) }));
  const ops = new Set<Op>(), how = new Set<string>(), files = new Map<string, string>(), text: string[] = [];
  const { text: bare, bodies } = lift(target), parts = split(bare, bodies), base = (f: string) => slash(f).replace(/\/+$/, '').split('/').pop()!.toLowerCase();
  // copied or moved: which way tells whether the file was taken somewhere, or made from another
  const settled = new Set<string>();
  for (const p of parts) {
    if (typeof p === 'string') continue;
    const at = p.words.findIndex(w => MOVES.test(nameOf(w))); if (at < 0 || at > 2) continue;
    const moved = /^m/.test(nameOf(p.words[at])), all = p.words.slice(at + 1).filter(a => a && !/^-/.test(a)), to = all.at(-1) ?? '', from = all.slice(0, -1), src = from.filter(mine), into = src.map(f => `${to.replace(/[\\/]$/, '')}/${base(f)}`);
    if (src.length) { ops.add('copied'); how.add(`The command ${moved ? 'moved' : 'copied'} it to ${to}.`); for (const f of [...src, to, ...into]) settled.add(base(f)); for (const f of src) files.set(slash(f).toLowerCase(), f); }
    else if (mine(to) || from.some(f => mine(`${to.replace(/[\\/]$/, '')}/${base(f)}`))) { ops.add('wrote'); how.add(`The command made it by ${moved ? 'moving' : 'copying'} ${from.join(', ') || 'another file'}.`); files.set(slash(to).toLowerCase(), to); for (const f of [to, ...from]) settled.add(base(f)); }
  }
  const short = (f: string) => slash(f).replace(/\/+$/, '').toLowerCase();
  for (const t of hits) { if (t.how === 'change' && settled.has(base(t.what))) continue; const k = short(t.what), had = [...files.keys()].find(x => x === k || x.endsWith('/' + k) || k.endsWith('/' + x)); if (had && had.length < k.length) files.delete(had); if (!had || had.length < k.length) files.set(k, t.what); }
  for (const t of hits) {
    if (t.how === 'change' && settled.has(base(t.what))) continue;
    if (t.how === 'change') { const d = t.op === 'delete'; ops.add(d ? 'deleted' : 'wrote'); how.add(d ? 'The command deleted it.' : 'The command wrote to it.'); }
    else if (t.by) { const [o, says] = byProgram(nameOf(t.by[0]), t.by.slice(1), t.what); ops.add(o); how.add(says); }
    else { ops.add('read'); how.add('The command reads it.'); }
  }
  // sent on by the next program: "cat .env | curl -d @- https://…"
  parts.forEach((p, i) => { if (typeof p === 'string') return; const n = nameOf(p.words[0] ?? ''), before = parts[i - 1]; if (p.fed && /^(curl|wget|nc|ncat|ssh)$/.test(n) && typeof before === 'object' && before.words.some(mine)) { ops.add('sent'); how.add(`What it holds was passed on to ${n}${hostOf(p.words.slice(1)) ? `, to ${hostOf(p.words.slice(1))}` : ''}.`); }
    // the words themselves, when the command holds them: a here-document, or echo and printf
    if (p.out.some(mine)) { if (p.body) text.push(p.body); else if (/^(echo|printf|write-output)$/.test(n)) text.push(p.words.slice(1).filter(w => !/^-[neE]+$/.test(w)).join(' ')); }
    else if (n === 'tee' && p.words.slice(1).some(mine) && p.body) text.push(p.body); });
  if (!ops.size) ops.add('used');
  return { ops: ORDER.filter(o => ops.has(o)), files: [...files.values()], how: [...how], wrote: text.length ? redact(text.join('\n')).slice(0, 8000) : null };
}

// ---------- One item in full ----------
export type Seen = { type: string; name: string | null; masked: string };
// The names set in an .env file that is there now. Names only, and only for that kind of file: what is in it is never sent on
function namesNow(files: string[], project: string | null): { path: string; names: string[] } | null {
  for (const f of files) {
    if (!/(^|[\\/])\.env(\.[\w.-]+)?$/i.test(f) || /[$*?{}]/.test(f)) continue;
    const p = /^~[\\/]/.test(f) ? join(homedir(), f.slice(2)) : resolve(project ?? homedir(), process.platform === 'win32' ? f.replace(/^\/([A-Za-z])\//, '$1:/') : f);
    try { if (!existsSync(p) || statSync(p).size > 1 << 20) continue; return { path: p, names: [...new Set([...readFileSync(p, 'utf8').matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map(m => m[1]))].slice(0, 100) }; } catch { /* not readable */ }
  }
  return null;
}
const lines = (d: any) => { const from = Number(d?.offset ?? d?.startLine ?? d?.start_line), n = Number(d?.limit), to = Number(d?.endLine ?? d?.end_line); return Number.isFinite(from) || Number.isFinite(n) || Number.isFinite(to) ? { from: Number.isFinite(from) ? Math.max(1, from) : 1, to: Number.isFinite(to) ? to : Number.isFinite(n) ? Math.max(1, Number.isFinite(from) ? from : 1) + n - 1 : null } : null; };
const CALLS = 25;
// Everything done to it over its times, for its one line in the list: a write is not hidden behind a later read
export function opsOf(db: Db, i: Item): Op[] {
  const all = new Set<Op>(effectOf(i.action, i.target, i.project).ops), event = db.prepare('SELECT target FROM events WHERE uuid=?'), change = db.prepare('SELECT op FROM file_changes WHERE uuid=?');
  if (i.action === 'read') return [...all];
  for (const c of i.calls.slice(-200)) { const id = c.id.replace(/#\d+$/, ''), e = i.action === 'run' ? (event.get(id) as any)?.target : i.target; if (e) for (const o of effectOf(i.action, e, i.project, (change.get(id) as any)?.op ?? null).ops) if (o !== 'used') all.add(o); }
  return ORDER.filter(o => all.has(o));
}
export function accessDetail(db: Db, i: Item) {
  const event = db.prepare('SELECT target, detail, failed, end_ts FROM events WHERE uuid=?'), change = db.prepare('SELECT path, op, diff FROM file_changes WHERE uuid=?'), said = db.prepare("SELECT tool, detail FROM events WHERE uuid=? AND kind='decision'");
  const found = db.prepare('SELECT DISTINCT type, name, masked FROM findings WHERE ref=? AND field=? ORDER BY sure DESC LIMIT 60'), calls = [...i.calls].sort((a, b) => b.ts - a.ts);
  const list = calls.slice(0, CALLS).map(c => {
    const id = c.id.replace(/#\d+$/, ''), e = event.get(id) as any, ch = change.get(id) as any, no = said.get(id + ':d') as any, run = i.action === 'run', command = run ? e?.target ?? (c.ts === i.last ? i.target : null) : null;
    let d: any = null; try { d = JSON.parse(e?.detail ?? ''); d = d?.arguments ?? d; } catch { /* cut, or none */ }
    const fx = effectOf(i.action, command ?? i.target, i.project, ch?.op ?? null), refused = /^(declined|stopped)$/.test(no?.tool ?? '');
    return { id, ts: c.ts, session: c.sid, title: i.sessions.find(s => s.id === c.sid)?.title ?? '', ...fx, state: refused ? 'refused' : e?.failed ? 'failed' : e && e.end_ts == null && e.failed == null ? 'unknown' : 'ran',
      command: command && redact(command), cut: !!command && command.length >= 2000, diff: ch?.diff ? redact(ch.diff).slice(0, 8000) : null, lines: i.action === 'read' ? lines(d) : null,
      saw: refused ? [] : found.all(id, 'tool_result') as any[] as Seen[], put: found.all(id, 'tool_input') as any[] as Seen[] };
  });
  return { calls: list, more: calls.length - list.length, now: i.tier === 'secret' ? namesNow([...new Set(list.flatMap(c => c.files))], i.project) : null };
}
