// The file behind a case in Triage, for its page and the panel beside it: its lines, masked, and which of them it was flagged for.
// The caller only passes the file of a case that is open, so no other file on this computer can be asked for. Nothing is kept.
import { readFileSync, statSync } from 'node:fs';
import { redact, standIn } from './detect.ts';
import type { About } from './cases.ts';
import { SKIPS } from './guardrails.ts';
import { places, seen, SIGNS } from './inject.ts';

type Hit = { line: number; to: number; title: string; words: string; hidden?: string };
export type CaseFile = { path: string; total: number; from: number; lines: string[]; hits: Hit[]; error?: string };
const BIG = 8 << 20, MOST = 4000, WIDE = 2000, AROUND = 30;

// ---------- Masking ----------
// A settings file holds keys no pattern knows, so there any value under a name like "token" is masked too. Line breaks stay.
const REF = /^\s*(?:\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_]+%|\{\{[^}]+\}\}|true|false|null|\d{1,4})?\s*$/i;
const KEYED = /((?:key|token|secret|password|passwd|auth|credential|cookie|session)[\w.-]{0,60}["']?\s*[:=][ \t]*)("(?:\\.|[^"\\\n])*"|'[^'\n]*'|[^\s"'{[,][^\n,}]*)/gi;
const FLAG = /(--?[\w-]{0,40}(?:key|token|secret|password)["']?(?:\s*,\s*|[ \t]+|=))("(?:\\.|[^"\\\n])*"|'[^'\n]*'|[^\s"',\]]+)/gi;
const hide = (whole: string, name: string, v: string) => { const q = /^["']/.test(v) ? v[0] : '', bare = q ? v.slice(1, -1) : v.trim(); return REF.test(bare) || standIn(bare) ? whole : `${name}${q}***${q}`; };
const settings = (t: string) => t.replace(KEYED, hide).replace(FLAG, hide).replace(/([?&][\w-]*(?:key|token|secret|password|auth)[\w-]*=)[^&\s"']+/gi, '$1***').replace(/(:\/\/[^\s/"'@:]+:)[^\s/"'@]+@/g, '$1***@');
function masked(text: string, config: boolean): string[] {
  const t = text.replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*-----|$)/g, m => '***' + '\n'.repeat(m.split('\n').length - 1)), s = config ? settings(t) : t;
  const whole = redact(s).split('\n'), n = s.split('\n'); return whole.length === n.length ? whole : n.map(l => redact(l)); // a mask that took a line break would move every line after it
}

// ---------- The lines of a setting ----------
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), indent = (l: string) => /^\s*/.exec(l)![0].length;
const RUNS = /["']?\b(?:command|cmd|url|uri|httpUrl|serverUrl|path)\b["']?\s*[:=]/i;
// Where one connector is set up, in JSON, TOML or YAML: from its name to the next thing at the same depth
function block(lines: string[], name: string, scope: string | null): [number, number] | null {
  const n = quote(name), head = new RegExp(`^\\s*\\[[^\\]\\n]*\\.["']?${n}["']?\\]`), key = new RegExp(`(?:["']${n}["']|(?:^|[\\s{,])${n})\\s*[:=]|\\bname["']?\\s*[:=]\\s*["']?${n}["']?\\s*(?:,|$)`);
  const end = (i: number) => { const toml = head.test(lines[i]), list = /\bname["']?\s*[:=]/.test(lines[i]) && !key.test(lines[i].replace(/\bname["']?\s*[:=].*/, '')); let k = i + 1;
    for (; k < lines.length; k++) { const l = lines[k]; if (!l.trim()) continue; if (toml ? /^\s*\[/.test(l) && !new RegExp(`\\.["']?${n}["']?\\.`).test(l) : list ? indent(l) < indent(lines[i]) || /^\s*-\s/.test(l) && indent(l) <= indent(lines[i]) : indent(l) <= indent(lines[i])) break; } return k; };
  let from = 0; if (scope && scope !== 'global') { const as = [scope, scope.replace(/\\/g, '\\\\'), scope.replace(/\\/g, '/')].map(s => s.toLowerCase()), at = lines.findIndex(l => as.some(s => l.toLowerCase().includes(`"${s}"`))); if (at >= 0) from = at; }
  const all = lines.flatMap((l, i) => i >= from && (head.test(l) || key.test(l)) ? [[i, end(i)] as [number, number]] : []), sets = all.filter(([a, b]) => lines.slice(a, b).some(l => RUNS.test(l))), l = sets.length ? sets : all;
  return l.length ? from ? l[0] : l.reduce((a, b) => indent(lines[b[0]]) < indent(lines[a[0]]) ? b : a) : null; // one for every project is less deep than one inside a project
}
const RISKS: Record<string, [string, (raw: string, shown: string) => string | false]> = {
  'unencrypted address': ['Sends what it is given over an unencrypted address', raw => /http:\/\/(?!localhost|127\.0\.0\.1|\[::1\])[^\s"'/?#]+/i.exec(raw)?.[0] ?? false],
  'runs an unknown program': ['Runs a program KAUTION does not know', raw => /["']?\b(?:command|cmd)\b["']?\s*[:=]\s*\S/i.test(raw) && ''],
  secret: ['Keeps a key or password in the file', (raw, shown) => (raw !== shown || [...raw.matchAll(KEYED)].some(m => standIn(m[2].replace(/^["']|["']$/g, '')))) && ''],
};
function connector(f: About, raw: string[], shown: string[]): Hit[] {
  const at = block(raw, f.name ?? '', f.scope), [a, b] = at ?? [0, raw.length], out: Hit[] = [];
  for (const r of f.risks) {
    const [title, test] = RISKS[r === 'secret written in the config' ? 'secret' : r] ?? [r, () => false as const], hits: Hit[] = [];
    for (let i = a; i < b; i++) { const words = test(raw[i], shown[i]); if (words !== false) hits.push({ line: i + 1, to: i + 1, title, words: shown[i].includes(words) ? words : '' }); }
    out.push(...(!hits.length && at ? [{ line: a + 1, to: a + 1, title, words: '' }] : r.startsWith('secret') ? hits : hits.slice(0, 1)));
  }
  return out;
}
// The switch that lets an agent skip asking, in the spellings guardrails.ts knows
const asks = (raw: string[]): Hit[] => raw.flatMap((l, i) => [...l.matchAll(/["']?([\w.-]{1,80})["']?\s*[:=]\s*["']?(bypassPermissions|never|danger-full-access|true)\b/g)].some(([, k, v]) => v === 'true' ? SKIPS.test(k) || /autoApprove$|^autoAccept$/i.test(k) : /^(defaultMode|approval_policy|sandbox_mode)$/.test(k)) ? [{ line: i + 1, to: i + 1, title: 'Lets the agent skip asking you', words: '' }] : []);

export function caseFile(f: About, off: ReadonlySet<string> = new Set()): CaseFile {
  const none = (error: string): CaseFile => ({ path: f.path, total: 0, from: 1, lines: [], hits: [], error }); let text: string;
  try { if (statSync(f.path).size > BIG) return none('This file is too big to show here. Open it in your editor.'); text = readFileSync(f.path, 'utf8'); } catch { return none('This file could not be read. It may have just been moved or removed.'); }
  const raw = text.split('\n'), all = masked(text, f.as !== 'rules');
  const hits: Hit[] = (f.as === 'rules' ? places(text).filter(p => !off.has(p.id)).map(p => ({ line: p.line, to: p.to, title: SIGNS[p.id].title, words: redact(p.words), ...(p.hidden ? { hidden: redact(p.hidden) } : {}) })) : f.as === 'mcp' ? connector(f, raw, all) : asks(raw)).sort((a, b) => a.line - b.line).slice(0, 50);
  // instructions are shown whole; a settings file can hold much else, so only what is around the lines
  const first = hits[0]?.line ?? 1, last = Math.max(first, ...hits.map(h => h.to)), whole = f.as === 'rules' && all.length <= MOST;
  const from = whole ? 1 : Math.max(1, first - AROUND), to = whole ? all.length : Math.min(all.length, last + AROUND, from + MOST - 1);
  return { path: f.path, total: all.length, from, hits: hits.filter(h => h.line <= to), lines: all.slice(from - 1, to).map((l, i) => {
    const t = seen(l), h = t.length > WIDE && hits.find(h => h.line === from + i), at = h && h.words ? Math.max(0, t.indexOf(h.words) - WIDE / 2) : 0; return t.length > WIDE ? `${at ? '… ' : ''}${t.slice(at, at + WIDE)} …` : t; }) };
}
