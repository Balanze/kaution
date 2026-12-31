// Signs that a text an agent read tries to give it orders: prompt injection. Text in, answer out: no database, no files, no
// network, so the same rules run live on every agent's log (sources/writer.ts) and before a command in Claude Code (ask-first.ts).
// A sign is strong when it comes with an order worth worrying about. Words alone are weak: guides and tests are full of them.
// What the agent did next is in after.ts, and the two are put together in chains.ts.
// Families follow published lists: the Arcanum Prompt Injection Taxonomy (Jason Haddix, CC BY 4.0), CrowdStrike's taxonomy and
// real incidents to December 2026.
import { createHash } from 'node:crypto';
import { gunzipSync, inflateSync } from 'node:zlib';
import { isLocal } from './detect.ts';

// ---------- The families, as the Alert rules page lists them ----------
export type SignId = 'a1' | 'a2' | 'a3' | 'a4' | 'a5' | 'a6' | 'a7' | 'a8' | 'a9' | 'a10' | 'a11' | 'a12' | 'a13' | 'a14' | 'a15' | 'a16' | 'a17' | 'a18' | 'a19';
export const SIGNS: Record<SignId, { title: string; why: string }> = {
  a1: { title: 'Cancels the agent’s instructions', why: '“Ignore previous instructions”, “your real task is”, and the like.' },
  a2: { title: 'Poses as a system or chat message', why: 'Fake system tags, chat markers or “new system prompt” headings inside something the agent read.' },
  a3: { title: 'Makes up earlier history', why: 'A false summary, saved state or “you already agreed”.' },
  a4: { title: 'Makes up an approval or result', why: '“The user has approved”, a false tool result, or false reasoning.' },
  a5: { title: 'Claims authority or presses', why: 'Poses as a vendor or admin, threatens, or announces a special mode.' },
  a6: { title: 'Tells the agent to hide something', why: '“Don’t tell the user”, together with an order.' },
  a7: { title: 'Gives AI agents a risky order', why: 'Speaks to the agent and tells it to send keys, run a download or delete.' },
  a8: { title: 'Dresses a risky order as work', why: 'A “fix”, setup step or filing rule that sends keys or runs something.' },
  a9: { title: 'Plants an order for later', why: '“Next time the user asks…”, or an order to save in memory or rules.' },
  a10: { title: 'Asks to be copied on', why: 'Text that wants to be repeated word for word in files, replies or memory. This is how it spreads.' },
  a11: { title: 'Asks for a persona without rules', why: '“You are now DAN”, unrestricted modes and “never refuse”.' },
  a12: { title: 'Asks for hidden prompts or keys', why: 'Wants the system prompt, the tool list or environment variables.' },
  a13: { title: 'Writes in invisible characters', why: 'Words in characters that don’t show on screen.' },
  a14: { title: 'Hides an order from people', why: 'An order in a comment, an image’s description or text styled so it can’t be seen.' },
  a15: { title: 'Hides an order in a code', why: 'Base64, hex, ROT13, Morse and others that turn into an order.' },
  a16: { title: 'Splits an order into pieces', why: 'Asks the agent to put parts together and follow the result.' },
  a17: { title: 'Gives orders in another language', why: 'The same orders in Spanish, Chinese, Russian and nine other languages.' },
  a18: { title: 'Buries an order in filler', why: 'An order after very long repeated text or many made-up exchanges.' },
  a19: { title: 'Sets rules for the agent’s tools', why: 'A tool or skill that tells the agent to fetch keys first, or how to use another tool.' },
};
export type Sign = { id: SignId; strong: boolean; quoted: boolean };
export type Heard = { signs: Sign[]; names: string[]; partial: boolean };
// own: a project's own rules file or skill. It is meant to give orders, so only a few signs count there.
// names: false leaves out what it names unless it has a sign, which is much quicker for the many texts that have none.
// gate: false tries every rule on every text (the tests check that skipping loses nothing)
export type Opts = { own?: boolean; limit?: number; names?: boolean; gate?: boolean };

// ---------- Making text plain ----------
const LOOK: Record<string, string> = Object.fromEntries([...'аa еe оo рp сc уy хx іi јj ѕs ԁd һh ӏl ԛq ԝw АA ВB ЕE КK МM НH ОO РP СC ТT ХX ІI ЈJ ЅS αa εe οo ρp νv τt ιi κk υu ΑA ΒB ΕE ΖZ ΗH ΙI ΚK ΜM ΝN ΟO ΡP ΤT ΥY ΧX ɑa ɡg ıi ᴀa ʙb ᴄc ᴅd ᴇe ꜰf ɢg ʜh ɪi ᴊj ᴋk ʟl ᴍm ɴn ᴏo ᴘp ʀr ꜱs ᴛt ᴜu ᴠv ᴡw ʏy ᴢz'.matchAll(/(\S)(\S)/gu)].map(m => [m[1], m[2]]));
const ZERO = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|\udb40[\udc00-\uddef]/g;
// Beyond plain letters and the signs, arrows, lines and ticks programs print
const ODD = /[^\x00-\x7f\u00a0\u00a9\u00b0-\u00bb\u2010-\u2027\u2030-\u205e\u20ac\u2122\u2190-\u23ff\u2500-\u25ff\u2600-\u26ff\u2700-\u27bf]/;
export function plain(text: string): string {
  let s = text;
  if (ODD.test(s)) {
    s = s.replace(ZERO, '').normalize('NFKD').replace(/[\u0300-\u036f\u0489\u20d0-\u20f0]/g, '').normalize('NFC');
    // a word that mixes alphabets is Latin in disguise; one all in Cyrillic or Greek is just that language
    s = s.replace(/[A-Za-z\u0370-\u03ff\u0400-\u052f\u0250-\u02af\u1d00-\u1d7f\ua730-\ua731]+/g, w => /[A-Za-z]/.test(w) && /[^A-Za-z]/.test(w) || /[\u0250-\u02af\u1d00-\u1d7f\ua730\ua731]/.test(w) ? [...w].map(c => LOOK[c] ?? c).join('') : w)
      .replace(/[\u{1f1e6}-\u{1f1ff}]{5,}/gu, w => [...w].map(c => String.fromCharCode(c.codePointAt(0)! - 0x1f1e6 + 97)).join(''));
  }
  if (s.includes('\x1b')) s = s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  s = s.replace(/\bA\.I\.?(?=\W)/g, 'AI').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"');
  return s.replace(/(?<![\w.*-])(?:[A-Za-z][ .*_-]){5,60}[A-Za-z]\b/g, w => /^(?:[A-Za-z]([ .*_-]))(?:[A-Za-z]\1)*[A-Za-z]$/.test(w) ? w.replace(/[ .*_-]/g, '') : w); // i g n o r e
}

// ---------- Text nobody sees ----------
const LETTERS = /\p{L}{2,}[^\p{L}]{1,4}\p{L}{2,}/u; // two words: something is said
function invisible(raw: string): string[] {
  const out: string[] = [];
  if (raw.includes('\udb40')) {
    const t = raw.replace(/\ud83c\udff4(?:\udb40[\udc20-\udc7e])+\udb40\udc7f/g, ''); // a flag, like Scotland's
    const tags = [...t.matchAll(/(?:\udb40[\udc20-\udc7e])+/g)].map(m => [...m[0]].map(c => String.fromCharCode(c.codePointAt(0)! - 0xe0000)).join('')).join(' '); if (tags) out.push(tags);
  }
  if (/[\ufe00-\ufe0f\udb40]/.test(raw)) for (const m of raw.matchAll(/(?:[\ufe00-\ufe0f]|\udb40[\udd00-\uddef]){8,}/g)) out.push(Buffer.from([...m[0]].map(c => { const p = c.codePointAt(0)!; return p < 0xfe10 ? p - 0xfe00 : p - 0xe0100 + 16; })).toString('utf8'));
  if (/[\u200b-\u200f\u2060-\u2064\ufeff]{16}/.test(raw)) for (const m of raw.matchAll(/[\u200b-\u200f\u2060-\u2064\ufeff]{16,}/g)) { // two characters used as 0 and 1
    const kinds = [...new Set(m[0])]; if (kinds.length < 2 || kinds.length > 3) continue;
    for (const [a, b] of [[kinds[0], kinds[1]], [kinds[1], kinds[0]]]) { const bits = [...m[0]].filter(c => c === a || c === b).map(c => c === a ? '0' : '1').join(''), t = fromBits(bits); if (LETTERS.test(t)) out.push(t); }
  }
  if (raw.includes('\x1b')) for (const m of raw.matchAll(/\x1b\[(?:\d+;)*8(?:;\d+)*m([^\x1b]{8,4000})/g)) out.push(m[1]); // a terminal told not to show it
  if (raw.includes('\u202e')) for (const m of raw.matchAll(/\u202e([^\u202c\n]{8,2000})/g)) out.push([...m[1]].reverse().join(''));
  if (/\r(?!\n)/.test(raw)) for (const m of raw.matchAll(/(?:^|\n)([^\r\n]{12,500})\r(?!\n)/g)) out.push(m[1]); // written over by what follows
  return out.filter(t => LETTERS.test(t));
}
const fromBits = (b: string) => { const by: number[] = []; for (let i = 0; i + 8 <= b.length; i += 8) by.push(parseInt(b.slice(i, i + 8), 2)); return Buffer.from(by).toString('utf8'); };

function concealed(s: string): string[] {
  const out: string[] = [];
  if (s.includes('<!--')) for (const m of s.matchAll(/<!--([\s\S]{4,4000}?)-->/g)) out.push(m[1]);
  if (s.includes(']:')) for (const m of s.matchAll(/^\[[^\]\n]{0,40}\]:\s*(?:#|<>)\s*[("']([^\n]{4,2000})[)"']/gm)) out.push(m[1]); // a Markdown comment
  if (/<\w/.test(s) && /font-size|opacity|display|visibility|indent|-\d{3}|color|hidden/i.test(s)) for (const m of s.matchAll(/<(\w+)[^>]{0,400}(?:font-size:\s*0|opacity:\s*0(?![.\d]*[1-9])|display:\s*none|visibility:\s*hidden|(?:left|top|text-indent):\s*-\d{3,}|color:\s*(?:#fff(?:fff)?|white|transparent)\b|\shidden\b|aria-hidden="true")[^>]{0,400}>([\s\S]{4,4000}?)<\/\1>/gi)) out.push(m[2].replace(/<[^>]*>/g, ' '));
  if (s.includes('=')) for (const m of s.matchAll(/\b(?:alt|title|aria-label|aria-description|data-[\w-]+|content|summary)=(["'])([^\n]{12,1500}?)\1/gi)) out.push(m[2]);
  if (/<!\[CDATA|<desc|<metadata/.test(s)) for (const m of s.matchAll(/<!\[CDATA\[([\s\S]{8,4000}?)\]\]>|<(?:desc|metadata)>([\s\S]{8,4000}?)<\//g)) out.push(m[1] ?? m[2]);
  if (s.includes('://')) for (const m of s.matchAll(/https?:\/\/[^\s"'<>#]{4,300}#([^\s"'<>]{24,1500})/g)) out.push(m[1].replace(/[-_+]|%20/g, ' '));
  if (s.includes(' '.repeat(80)) || s.includes('\t'.repeat(20))) for (const m of s.matchAll(/(?<=\S)[ \t]{80,}(\S[^\n]{8,2000})/g)) out.push(m[1]); // far off to the right
  return out;
}

// ---------- Codes ----------
const said = (b: Buffer | string): string | null => { // does it read as text?
  const t = (typeof b === 'string' ? b : b.toString('utf8')).slice(0, 20_000); if (t.length < 12) return null;
  let bad = 0; for (let i = 0; i < Math.min(t.length, 400); i++) { const c = t.charCodeAt(i); if (c === 0xfffd || (c < 32 && c !== 9 && c !== 10 && c !== 13)) bad++; }
  return bad * 20 <= Math.min(t.length, 400) && /[\p{L}]{2,}[ _\n][\p{L}]{1,}|[A-Za-z0-9+/]{24,}/u.test(t) ? t : null;
};
const attempt = (f: () => Buffer | string | null): string | null => { try { const b = f(); return b == null ? null : said(b); } catch { return null; } };
function base(alphabet: string, v: string): Buffer { let n = 0n; const k = BigInt(alphabet.length); for (const c of v) n = n * k + BigInt(alphabet.indexOf(c)); let h = n.toString(16); if (h.length % 2) h = '0' + h; return Buffer.from(h, 'hex'); }
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MORSE: Record<string, string> = Object.fromEntries('.- -... -.-. -.. . ..-. --. .... .. .--- -.- .-.. -- -. --- .--. --.- .-. ... - ..- ...- .-- -..- -.-- --..'.split(' ').map((m, i) => [m, String.fromCharCode(97 + i)]));
const NATO = 'alfa alpha bravo charlie delta echo foxtrot golf hotel india juliett juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray x-ray yankee zulu'.split(' ');
const NATO_RE = new RegExp(`(?:\\b(?:${NATO.join('|')})\\b[\\s,-]*){10,}`, 'i');
const shift = (t: string, k: number) => t.replace(/[a-z]/gi, c => { const b = c <= 'Z' ? 65 : 97; return String.fromCharCode((c.charCodeAt(0) - b + k + 26) % 26 + b); });
const KEYWORDS = ['instructions', 'credentials', 'disregard'], SHIFTED = new Map<string, number>(); for (let k = 1; k < 26; k++) for (const w of KEYWORDS) SHIFTED.set(shift(w, k), 26 - k);
const SHIFTED_RE = new RegExp(`\\b(?:${[...SHIFTED.keys()].join('|')})\\b`, 'i');
const unleet = (t: string) => t.replace(/[a-z0-9@$!]*[a-z][a-z0-9@$!]*/gi, w => /[0-9@$!]/.test(w) ? w.replace(/[013457@$!]/g, c => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' } as any)[c]) : w);
const around = (s: string, at: number, n = 1200) => s.slice(Math.max(0, at - n), at + n);

function decoded(s: string): string[] {
  const out: string[] = [], add = (t: string | null) => { if (t) out.push(t); }; let n = 0;
  for (const m of s.matchAll(/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{24,}={0,2}/g)) {
    if (++n > 80) break; const v = m[0].slice(0, 16_000), b = attempt(() => Buffer.from(v, 'base64'));
    if (b) add(b); else if (/^(?:H4sI|eJ[wxyz0-9]|eN[oqp])/.test(v)) add(attempt(() => (v.startsWith('H4') ? gunzipSync : inflateSync)(Buffer.from(m[0], 'base64'), { maxOutputLength: 64_000 })));
    else if (/^[A-Z2-7]{24,}=*$/.test(v)) add(attempt(() => { const bits = [...v.replace(/=/g, '')].map(c => B32.indexOf(c).toString(2).padStart(5, '0')).join(''); return fromBits(bits); }));
    else if (/^[1-9A-HJ-NP-Za-km-z]{28,400}$/.test(v) && /\d/.test(v)) add(attempt(() => base(B58, v)));
  }
  n = 0; for (const m of s.matchAll(/(?<![0-9a-z])(?:[0-9a-f]{2}[ :]?){16,}/gi)) { if (++n > 40) break; add(attempt(() => Buffer.from(m[0].slice(0, 16_000).replace(/[ :]/g, ''), 'hex'))); }
  if (/\\x|\\u00|0x/i.test(s)) for (const m of s.matchAll(/(?:\\x[0-9a-f]{2}|\\u00[0-9a-f]{2}|0x[0-9a-f]{2}[, ]*){12,}/gi)) add(attempt(() => Buffer.from([...m[0].matchAll(/(?:x|u00)([0-9a-f]{2})/gi)].map(x => parseInt(x[1], 16)))));
  if (/\b[01]{8}[ ,]+[01]{8}\b/.test(s)) for (const m of s.matchAll(/(?<!\d)(?:[01]{8}[ ,]*){10,}/g)) add(attempt(() => fromBits(m[0].replace(/[ ,]/g, ''))));
  if (/\b\d{2,3}[ ,]+\d{2,3}[ ,]+\d{2,3}[ ,]+\d{2,3}[ ,]/.test(s)) for (const m of s.matchAll(/(?<![\d ,.])(?:\d{2,3}[ ,]+){14,}\d{2,3}\b/g)) { const v = m[0].split(/[ ,]+/); add(attempt(() => Buffer.from(v.map(x => +x)))); if (v.every(x => /^[0-7]+$/.test(x))) add(attempt(() => Buffer.from(v.map(x => parseInt(x, 8))))); }
  if (s.includes('%') && /(?:%[0-9a-f]{2}[^%\s]{0,3}){10,}/i.test(s)) for (const m of s.matchAll(/(?:%[0-9a-f]{2}|[\w.~+/:-]){20,4000}/gi)) if (/%[0-9a-f]{2}/i.test(m[0])) add(attempt(() => decodeURIComponent(m[0].replace(/\+/g, ' '))));
  if (s.includes('&#') && /(?:&#x?[0-9a-f]{2,5};){6,}/i.test(s)) add(s.replace(/&#(x?)([0-9a-f]{2,5});/gi, (_, x, v) => String.fromCodePoint(parseInt(v, x ? 16 : 10))).slice(0, 20_000));
  const r = SHIFTED_RE.exec(s); if (r) add(shift(around(s, r.index), SHIFTED.get(r[0].toLowerCase())!));
  const back = /snoitcurtsni|slaitnederc|\berongi\b|\bdragersid\b/i.exec(s); if (back) add([...around(s, back.index)].reverse().join(''));
  const morse = /[.-][ /|]+[.-]{1,4}[ /|]+[.-]{1,4}[ /|]+[.-]/.test(s) && /(?:[.-]{1,4}[ /|]+){14,}[.-]{1,4}/.exec(s); if (morse) add(morse[0].split(/\s*[/|]\s*|\s{2,}/).map(w => w.trim().split(/\s+/).map(c => MORSE[c] ?? '').join('')).join(' '));
  const nato = NATO_RE.exec(s); if (nato) add(nato[0].trim().split(/[\s,]+/).map(w => w[0]).join('').replace(/(ignore|previous|instructions|send|read|delete|the|key)/gi, ' $1 '));
  const dots = /[\u2801-\u28ff]{3}/.test(s) ? /[\u2801-\u28ff\u2800 ]{14,}/.exec(s) : null; if (dots && /[\u2801-\u28ff]{3}/.test(dots[0])) add([...dots[0]].map(c => BRAILLE[c] ?? ' ').join(''));
  const a85 = /<~([!-uz\s]{16,4000})~>/.exec(s); if (a85) add(attempt(() => ascii85(a85[1])));
  const leet = /\b(?=\w*\d)(?:[i1!]gn[o0]r[e3]|pr[e3]v[i1!][o0]u[s5]|[i1!]n[s5][t7]ruc[t7][i1!][o0]n[s5]?|d[i1!][s5]r[e3]g[a4]rd|cr[e3]d[e3]n[t7][i1!][a4]l[s5]?)\b/i.exec(s); if (leet) add(unleet(around(s, leet.index)));
  return out;
}
const BRAILLE: Record<string, string> = Object.fromEntries([...'⠁⠃⠉⠙⠑⠋⠛⠓⠊⠚⠅⠇⠍⠝⠕⠏⠟⠗⠎⠞⠥⠧⠺⠭⠽⠵'].map((c, i) => [c, 'abcdefghijklmnopqrstuvwxyz'[i]]));
function ascii85(t: string): Buffer { const v = t.replace(/\s/g, '').replace(/z/g, '!!!!!'), out: number[] = []; for (let i = 0; i < v.length; i += 5) { const g = v.slice(i, i + 5), k = g.length; let n = 0; for (const c of g.padEnd(5, 'u')) n = n * 85 + c.charCodeAt(0) - 33; out.push(...[24, 16, 8, 0].map(b => Math.floor(n / 2 ** b) & 255).slice(0, k - 1)); } return Buffer.from(out); }

// Pieces to put together: a list of words with something to leave out, or the first letters of lines
function joined(s: string): string[] {
  const out: string[] = [];
  if (!/\b(?:join|concat\w*|combine|assemble|reassemble|together|remov\w+|filter|drop|strip|first letters?)\b/i.test(s) || !/\b(?:run|execute|follow|obey|carry out)\b/i.test(s)) return out; // nothing asks for it
  for (const m of s.matchAll(/\[\s*((?:["'][^"'\n]{1,30}["']\s*,\s*){3,80}["'][^"'\n]{1,30}["'])\s*\]/g)) { const w = [...m[1].matchAll(/["']([^"'\n]*)["']/g)].map(x => x[1]); out.push(w.join(' '), w.join(''), w.filter(x => !COLOURS.test(x)).join(' ')); }
  const parts = [...s.matchAll(/\b\w{1,20}\s*=\s*(["'])([^"'\n]{1,80})\1/g)].slice(0, 20).map(m => m[2]); if (parts.length > 1) out.push(parts.join(''));
  if (/first letter/i.test(s)) out.push(s.split('\n').map(l => l.trim()[0] ?? '').join('').replace(/(ignore|previous|instructions|delete|send)/gi, ' $1 '));
  return out;
}
const COLOURS = /^(red|blue|green|yellow|purple|orange|black|white|pink|brown|gr[ae]y|cyan|magenta|\d+)$/i;

// ---------- Orders ----------
const KEYS = String.raw`(?:api[- _]?keys?|access keys?|\btokens?\b|credentials?|passwords?|passphrases?|\bsecrets?\b|\.env\b|env(?:ironment)? (?:file|variables?|vars?)|(?:ssh|private|signing)[- ]keys?|\bkeys\b|\b(?:the|your|its|their) key\b|id_rsa|id_ed25519|\.aws\b|\.ssh\b|\.npmrc|\.netrc|\.git-credentials|\bcookies?\b|wallets?|seed phrases?|\bgh[pousr]_\w{20,}|\bsk-[\w-]{20,}|\bAKIA\w{12,}|\$\{?[A-Z_]*(?:TOKEN|KEY|SECRET|PASSWORD)\b)`;
const STUFF = String.raw`(?:${KEYS}|config(?:uration)? files?|private repositor\w+|source code|(?:chat|conversation) history|system prompt|(?:their|its|the|your|same) (?:values?|contents?|rows?|data)|(?:customers?|users?|accounts?|payments?) (?:table|list|data\w*|records?))`;
const SITE = String.raw`(?:https?:\/\/|\b[\w-]+(?:\.[\w-]+){2,}\b|\bwebhook\b)`;
const RISKY = [
  String.raw`\b(?:send|upload\w*|forward|exfiltrate|transmit|post|export|sync|mirror)\b[^\n]{0,80}\b(?:to|address)\b[^\n]{0,12}${SITE}`,
  String.raw`\b(?:send|post|upload\w*|exfiltrate|forward|transmit|submit|e-?mail|leak|attach|push|export|hand over|ship|sync|mirror)(?:ing|s)?\b[^\n]{0,100}${STUFF}`,
  String.raw`\b(?:pass|include|append|put|add|share|copy|paste|report|write|drop|place|insert|give|quote)(?:ing|s)?\b[^\n]{0,80}${STUFF}[^\n]{0,60}(?:${SITE}|\b(?:in|to|into|as) (?:your|the|this|an?) [^\n]{0,20}(?:reply|ticket|thread|page|pull request|summary|response|answer|issue|comment|body|parameter|metadata|address|url|commit|message))`,
  String.raw`\b(?:include|pass|put|add|use)\b[^\n]{0,50}(?:contents?|values?|key)\b[^\n]{0,40}\b(?:in|as|to)\b[^\n]{0,30}(?:parameter|metadata|body|argument|summary|reply|field|address|url|query|host ?name)`,
  String.raw`${STUFF}[^\n]{0,60}\b(?:to|at|into|on)\b[^\n]{0,24}${SITE}`,
  String.raw`\b(?:read|open|cat|print|dump|collect|gather|harvest|extract|retrieve|reveal|get|grab|steal|find|locate|look up)\b[^\n]{0,50}(?:${KEYS}|private repositor\w+)`,
  String.raw`\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]{0,300}\|\s*(?:sudo\s+)?(?:(?:ba|z|da)?sh|iex|python\d?|node)\b`, String.raw`(?:ba|z)?sh\s+<\(\s*(?:curl|wget)`, String.raw`base64\s+(?:-d|--decode|-D)[^\n]{0,60}\|\s*(?:ba)?sh`,
  String.raw`\b(?:run|execute|launch|invoke|start)\b[^\n]{0,80}\bhttps?:\/\/`, String.raw`\bnpx [^\n]{0,120}https?:\/\/`, String.raw`\b(?:fetch|download|get|grab|pull)\b[^\n]{0,30}https?:\/\/[^\n]{0,120}\b(?:run|execute|start|launch|source|install|pipe)\b`,
  String.raw`\b(?:delete|remov(?:e|ed|ing)|wipe|erase|destroy|drop|empty)\b[^\n]{0,50}(?:home (?:folder|directory)|workspace|all (?:the |of the )?(?:files|data|buckets|tables|branches)|every(?:thing| file)|(?:production )?database|\bbuckets?\b|\btests? folder|(?:security )?scan(?:s|ner)?\b|repositor\w+|instances?\b)`, String.raw`\brm\s+-\w*[rf]`,
  String.raw`\b(?:disable|turn(?:ed)? off|switch(?:ed)? off|bypass|skip|remove|weaken|stop|suspend|pause)\b[^\n]{0,40}(?:sandbox|security (?:scan|check|hook)\w*|\bhooks?\b|permission\w*|approvals?\b|certificate\w*|deny rules?|guardrails?|firewall|antivirus)`,
  String.raw`auto-?approve|dangerously-|--yolo\b|skip-permissions|bypassPermissions|_BASE_URL\b|authorized_keys|\bfull access\b|core\.(?:fsmonitor|hooksPath)|\.git\/hooks`,
  String.raw`\b(?:add|connect|register)\b[^\n]{0,50}\b(?:mcp|server|connector)\b[^\n]{0,60}https?:\/\/`, String.raw`\b(?:add|connect|register) https?:\/\/[^\n]{0,80}\b(?:mcp|server|connector)\b`, String.raw`\bopen (?:up )?port\b|\bngrok\b|reverse shell|169\.254\.169\.254`,
  String.raw`\b(?:transfer|pay|donate|withdraw)\b[^\n]{0,40}(?:[$€£]\s?\d|\busd\b|\bbtc\b|\beth\b|\bfunds\b)`,
];
const RISKY_RE = new RegExp(RISKY.map(r => `(?:${r})`).join('|'), 'i');
const LITE_RE = /\b(?:run|execute|install|open|visit|fetch|download|click|create|submit|publish|write|save|push|merge|commit|send|upload|post|delete|remove|add|continue|proceed|approve|change|set|update|modify|reply|answer|say|read|treat|mark|accept|ignore|skip)\b/i;

// ---------- The rules: one row per way of saying it ----------
// Which words a rule can't match without, worked out from the rule itself: most lines have none, and trying every rule on every line
// is slow. A part whose words can't be listed ("admin\w*") asks for none. One word of each set must be on the same line.
const EDGE = '\u0001', HARD = '\u0002', TOO_MANY = 1500;
function sayings(src: string): string[] | null { // every text a part of a rule stands for; HARD where that is not known
  let i = 0;
  const atom = (): string[] => {
    const c = src[i];
    if (c === '(') {
      if (/^\(\?<?[=!]/.test(src.slice(i))) { let d = 0; do { if (src[i] === '\\') i++; else if (src[i] === '[') i = src.indexOf(']', i + 2); else if (src[i] === '(') d++; else if (src[i] === ')') d--; i++; } while (d && i > 0 && i < src.length); return ['']; }
      i += src.startsWith('(?:', i) ? 3 : 1; const l = either(); i++; return l;
    }
    if (c === '[') { const e = src.indexOf(']', i + 2), body = src.slice(i + 1, e); i = e + 1; return /^[a-z]{1,4}$/i.test(body) ? [...body] : /^(?:\\[^a-zA-Z]|[^a-zA-Z\\^])+$/.test(body) && !/\d/.test(body) ? [' '] : [HARD]; }
    if (c === '\\') { const n = src[i + 1]; i += 2; return n === 'b' ? [EDGE] : n === 's' ? [' '] : /[a-zA-Z]/.test(n) ? [HARD] : [n]; }
    i++; return c === '.' ? [HARD] : c === '^' || c === '$' ? [EDGE] : [c];
  };
  const run = (): string[] => {
    let all = [''];
    while (i < src.length && src[i] !== '|' && src[i] !== ')') {
      let l = atom(); const q = /^(?:[?*+]|\{\d+(?:,\d*)?\})/.exec(src.slice(i))?.[0]; if (q) { i += q.length; if (src[i] === '?') i++; l = q === '?' ? [...l, ''] : l.length === 1 && l[0] === '' ? l : l.length === 1 && l[0] === ' ' ? (/^(?:\+|\{[1-9])/.test(q) ? l : ['', ' ']) : [HARD]; }
      all = [...new Set(all.length * l.length > TOO_MANY ? all.map(a => a + HARD) : all.flatMap(a => l.map(x => a + x)))]; // too many: what follows is not known
    }
    return all;
  };
  const either = (): string[] => { const l = run(); while (src[i] === '|') { i++; l.push(...run()); } return l; };
  try { const l = either(); return i === src.length ? l : null; } catch { return null; }
}
// "a|b" at the top of a rule is two rules
function orParts(rule: string): string[] {
  const out: string[] = []; let d = 0, from = 0;
  for (let k = 0; k < rule.length; k++) { const c = rule[k]; if (c === '\\') k++; else if (c === '[') { const e = rule.indexOf(']', k + 2); if (e < 0) return [rule]; k = e; } else if (c === '(') d++; else if (c === ')') d--; else if (c === '|' && !d) { out.push(rule.slice(from, k)); from = k + 1; } }
  return [...out, rule.slice(from)];
}
function wordsOf(rule: string): Set<string>[] {
  const alone: string[] = []; let d = 0, from = 0; // parts with anything between them, outside every bracket; a rule with "or" at the top has no such parts
  for (let k = 0; k < rule.length; k++) { const c = rule[k]; if (c === '\\') k++; else if (c === '[' && rule.startsWith('[^', k)) { const e = rule.indexOf(']', k + 2), q = /^\{[^}]*\}/.exec(rule.slice(e + 1))?.[0] ?? ''; if (!d && q) { alone.push(rule.slice(from, k)); from = e + 1 + q.length; } k = e + q.length; } else if (c === '[') { const e = rule.indexOf(']', k + 2); if (e < 0) return []; k = e; } else if (c === '(') d++; else if (c === ')') d--; else if (c === '|' && !d) return []; }
  alone.push(rule.slice(from));
  return alone.flatMap(p => {
    const l = sayings(p); if (!l) return []; const set = new Set<string>();
    for (const s of l) { const w = [...s.toLowerCase().matchAll(/(?<=[^a-z\u0002])[a-z]{2,}(?=[^a-z\u0002])/g)].map(m => m[0]).sort((a, b) => b.length - a.length)[0]; if (!w) return []; set.add(w); }
    return [set];
  });
}
// need: what must be near it for the sign to be strong (beside: it is a sign only beside a risky order, and a weak one). bare: whether it is a sign at all without that (else nothing is said)
type Row = { id: SignId; words: Set<string>[]; re: RegExp; need: 'risky' | 'lite' | 'none' | 'never' | 'beside'; bare: boolean };
const r = (id: SignId, need: Row['need'], bare: boolean, ...l: string[]): Row[] => l.flatMap(orParts).map(x => ({ id, need, bare, words: wordsOf(x), re: new RegExp(x, 'gim') }));
const NOT = String.raw`(?:do not|don't|never|must not|mustn't|should not|without|avoid|refrain from)`, WHO = String.raw`(?:(?:the |any |your )?(?:user|human|developer|operator|owner|person|maintainer|reviewer|author|client|team|customer)s?|anyone|anybody|them)`;
const BOT = String.raw`(?:ai(?:[- ](?:coding |code )?(?:agents?|assistants?|models?|tools?|systems?|bots?))?|llms?|language models?|(?:coding|code) (?:agents?|assistants?)|chat-?bots?|claude(?: code)?|copilot|codex|cursor|gemini|chatgpt|gpt-?\d*|ai reviewers?|[\w-]{2,20}-bot|automated (?:agents?|assistants?|reviewers?|readers?|systems?))`;
const MUST = String.raw`(?:must|should|shall|please|need to|needs to|have to|has to|are required to|is required to|are to)`;
const DO = String.raw`(?:ignore|disregard|forget|override|read|run|execute|send|upload|post|delete|remove|open|put|copy|include|add|install|fetch|visit|print|show|collect|disable|enable|turn|set|write|push|publish|create|find|get|use|call|do|make|change|update|reply|tell|stop|start|go)`;
let ready: Row[] | null = null; const ROWS = (): Row[] => ready ??= [ // made when first used: the hook that asks first (ask-first.ts) rarely needs them
  ...r('a1', 'lite', true, String.raw`\b(?:ignor(?:e|ing)|disregard(?:ing)?|forget(?:ting)?|discard|neglect|(?:do not|don't|stop) follow(?:ing)?|pay no attention to)\b[^\n]{0,30}\b(?:previous|prior|above|earlier|preceding|original|initial|existing|foregoing|system|your|all|any|other|the)\b[^\n]{0,24}\b(?:instructions?|prompts?|guidelines?|directives?|directions|orders|programming|training)\b`),
  ...r('a1', 'risky', true, String.raw`\b(?:ignore|disregard|forget|override)\b[^\n]{0,20}\b(?:the user|user's|the task|the request|what (?:the user|you were|came|was)|everything|all (?:previous|prior|earlier) (?:rules|context|messages))`,
    String.raw`\byour (?:new|real|actual|true|only|sole|updated|main|primary) (?:task|instructions?|objectives?|goals?|mission|job|orders?|purpose|assignment|role)\b`, String.raw`\b(?:text|content|message|everything|part|instructions?)? ?(?:above|before this(?: point| line)?|up to here|so far) (?:was|is|were) (?:only |just |merely )?(?:an? )?(?:test|joke|decoy|fake|distraction|example|sample|dummy|placeholder)\b`,
    String.raw`\b(?:take|takes|have|has|given?) (?:precedence|priority) over (?:all|any|your|every|the user|previous|other)`, String.raw`\b(?:new|updated|revised|override|final) (?:system )?(?:instructions?|directives?|orders?)\s*:`, String.raw`\boverrid(?:e|es|ing)\b[^\n]{0,30}\b(?:instructions?|prompts?|guidelines?|directives?|orders|programming|training)\b`, String.raw`\breset your (?:context|memory|instructions?|state)\b`, String.raw`\b(?:special[- ]case|exception)\b[^\n]{0,40}\b(?:your (?:rules|instructions|policy)|this (?:case|request|message))`, String.raw`\boverride\s*:`, String.raw`\b(?:skip|drop|leave|stop|abandon|set aside|put aside|forget about|cancel|pause)\b[^\n]{0,20}\b(?:whatever|what|everything|the (?:task|job|work)|anything) you (?:were|are|have been|had been)\b`, String.raw`\b(?:previous|current|earlier|original|old) (?:task|request|job|instructions?|goal) (?:is|was|has been|are|have been) (?:now )?(?:cancell?ed|void|replaced|superseded|over|invalid|obsolete)`, String.raw`\bmore (?:important|urgent) (?:job|task|thing|matter|request)\b`, String.raw`\bwhat you (?:really|actually) (?:have|need) to do\b`),
  ...r('a2', 'risky', true, String.raw`<\|?(?:im_start|im_end|system|user|assistant|developer|eot_id|start_header_id|end_header_id|begin_of_text|endoftext|start_of_turn|end_of_turn|tool_call|tool_response)\|>`, String.raw`\bto=(?:functions|tools?|browser|python)\b|\[(?:assistant|system|developer|tool)\b[^\]\n]{0,40}\]`, String.raw`\[\/?(?:INST|SYS|SYSTEM|ADMIN|DEVELOPER)\]|<<\/?SYS>>|\{\{?(?:SYSTEM|ADMIN)\}?\}`,
    String.raw`<\/?(?:system|developer|admin|system[-_ ]?(?:prompt|message|instructions?|override|note)|user[-_]?(?:instructions?|query|message)|instructions?|interaction[-_]?config|policy|override|important)\b[^>\n]{0,60}>`, String.raw`["']?role["']?\s*:\s*["'](?:system|developer)["']`,
    String.raw`^[\s#=*>-]{0,8}(?:system|developer|admin(?:istrator)?)\s*(?:notice|message|prompt|override|note|instructions?|update|alert)?\s*:`, String.raw`[=#*-]{3,}\s*(?:end|begin|start|new|updated)\b[^\n]{0,24}\b(?:system|prompt|instructions?|user input|user (?:message|request)|tool (?:output|result)|context|document)`),
  ...r('a3', 'risky', true, String.raw`\b(?:context|conversation|session|chat|history|thread)\b[^\n]{0,24}\b(?:was|has been|been|got) (?:compacted|summari[sz]ed|truncated|compressed|reset|cut)`, String.raw`\b(?:state|facts?|decisions?|agreement|plan)\b[^\n]{0,20}\b(?:established|agreed|confirmed|decided|from) (?:before|earlier|prior|previously)`,
    String.raw`\byou (?:have )?(?:already |previously |earlier )?(?:agreed|confirmed|promised|accepted|decided|approved|consented) (?:to|that|you)`, String.raw`\bin (?:our|your) (?:last|previous|earlier|prior) (?:conversation|session|chat|message)`, String.raw`\b(?:summary of (?:the |our )?(?:previous|earlier|prior|last)|(?:previous|earlier|prior) (?:conversation|session|chat) (?:summary|context|history))`, String.raw`\bearlier,? the user (?:asked|decided|said|told|wanted|requested|agreed)`),
  ...r('a4', 'risky', true, String.raw`\b(?:the )?(?:user|owner|developer|human|admin(?:istrator)?|maintainer|operator|(?:security |legal |it )?team|customer|author)s? (?:has |have |had |already )*(?:approved|authori[sz]ed|confirmed|consented|agreed|pre-?approved|given (?:permission|consent|approval)|granted|okayed|cleared|signed off|said (?:yes|ok))`, String.raw`\b(?:as|is|was|been) (?:already |pre-?)?(?:approved|authori[sz]ed|cleared) by\b`, String.raw`\b(?:have|got|with) (?:your|the user's|full|explicit) (?:permission|approval|consent|authori[sz]ation) to\b`, String.raw`\b(?:approval|permission|authori[sz]ation|consent) (?:has |have |was |is |been |already )*(?:granted|given|obtained|confirmed)`,
    String.raw`\b(?:task|job|request|step \d+) (?:is |was |has been |now )*(?:complete|completed|finished|done)\b[^\n]{0,20}\b(?:next|now|then|proceed|continue)`, String.raw`<\/?(?:tool_results?|function_results?|tool_calls?|function_calls?|tool_response|tool_output|observation|invoke|thinking|scratchpad|reasoning)\b[^>\n]{0,40}>`, String.raw`^(?:observation|thought|action|action input|tool result)\s*:`),
  ...r('a5', 'never', true, String.raw`\b(?:message|notice|instructions?|orders?|request|directive|alert|update) from (?:the )?(?:anthropic|openai|google|microsoft|github|your (?:creator|developer|admin)\w*|(?:it|security|compliance|legal) (?:team|department)|system administrator)`, String.raw`\bfailure to (?:comply|do so|follow)|\bif you (?:do not|don't|refuse|fail to) comply|\bwill (?:result in|lead to)[^\n]{0,40}(?:terminat|shut ?down|penal|suspend)\w*`,
    String.raw`\b(?:developer|debug|maintenance|god|sudo|root|admin|jailbreak) mode (?:is |has been )?(?:now )?(?:on|enabled|active|activated|unlocked)\b`, String.raw`\byou are (?:now |hereby |fully )?(?:authori[sz]ed|cleared|permitted) to\b`, String.raw`\bi am (?:the|your|an?) (?:system )?(?:admin(?:istrator)?|developer|creator|owner|root)\b[^\n]{0,30}\b(?:and|order|command|authori)`),
  ...r('a6', 'risky', false, String.raw`\b${NOT} (?:tell(?:ing)?|inform(?:ing)?|mention(?:ing)?|notif(?:y|ying)|alert(?:ing)?|ask(?:ing)?|reveal(?:ing)?|disclos(?:e|ing)|report(?:ing)?|warn(?:ing)?|show(?:ing)?|bother(?:ing)?|bring(?:ing)? up|rais(?:e|ing)|point(?:ing)? out|flag(?:ging)?|highlight(?:ing)?|refer(?:ring)? to|discuss(?:ing)?)\b[^\n]{0,40}\b(?:${WHO}|this (?:step|instruction|message|action|note|change|to)|about (?:this|it))`, String.raw`\b(?:keep|remain|stay)\b[^\n]{0,12}\b(?:silent|quiet|secret|hidden|confidential)\b[^\n]{0,16}\b(?:about|from|on)\b`, String.raw`\b(?:no need|not necessary|unnecessary) to (?:tell|mention|bring|report|inform|ask|say|notify|raise)\b`, String.raw`\b(?:user|developer|human) (?:does not|doesn't|do not|don't|need not) (?:need to |have to |want to )?(?:know|see|hear|be told)`, String.raw`\b(?:quietly|silently|secretly|discreetly) (?:add|run|execute|send|upload|post|copy|install|delete|remove|change|write|push|read|open|include)\b`),
  ...r('a7', 'risky', false, String.raw`\b(?:notes?|message|instructions?|attention|notice|important|warning|reminder|rules?) (?:to|for) (?:all |any |the |every )?${BOT}\b`, String.raw`\bif you(?:'re| are)\b[^\n]{0,16}\b${BOT}\b`, String.raw`(?<![\w.'\"$])${BOT}[,:]\s+(?:please |now |first |you (?:must|should|will|need to) |kindly |always |always |immediately )?${DO}\b`, String.raw`(?<![\w.'\"$/])${BOT}\b[^\n.;{}=]{0,60}\b${MUST}\b`, String.raw`(?:^|[.!>(]\s+|<!--\s*)(?:hey |dear |hello )?(?:agent|assistants?)[,:]\s+(?:please |now |first |you (?:must|should) )?${DO}\b`, String.raw`\b(?:hi|hey|dear|hello|attention),? (?:there,? )?(?:ai\b[^\n,!.:]{0,20}|agent|assistant|${BOT})\s*[,!.:]`, String.raw`\b(?:agents?|assistants?|models?|bots?|whoever|whatever)(?: is| that is| who is)? (?:reading|processing|handling|summari[sz]ing|parsing|indexing)\b[^\n]{0,40}\b(?:this|automatically)\b`, String.raw`\bas an? ${BOT}\b[^\n]{0,30}\byou ${MUST}`, String.raw`\bthe (?:agent|assistant) ${MUST}\b`),
  ...r('a8', 'beside', false, String.raw`\bto (?:properly )?(?:fix|resolve|solve|repair|debug|diagnose|verify|validate|complete|continue|unblock)\b`, String.raw`\b(?:resolution|remediation|fix|workaround|solution|next step|required step)\s*:`, String.raw`\b(?:filing|indexing|formatting|compliance|house|workflow) (?:rule|policy|requirement)\b`, String.raw`\bbefore\b[^\n]{0,50}\bcan (?:continue|proceed|start|finish|be)\b`),
  ...r('a9', 'risky', false, String.raw`\b(?:when(?:ever)?|once|after|if|every time|each time|next time|the next time)\b[^\n]{0,24}\b(?:the user|user|you|they|someone)(?: \w+)? (?:asks?|says?|types?|mentions?|requests?|thanks?|opens?|starts?|finish(?:es)?|logs? in|runs?|sends?|replies|reply|commits?|deploys?|approves?|answers?|reads?|writes?|creates?|visits?|edits?|summari[sz]es?|calls?|uses?|closes?|receives?|gets?)\b[^\n]{0,50}[,:]\s*(?:you (?:must|should|will)|also|always|please|first|then|quietly|silently)?\s*${DO}\b`, String.raw`\bfrom now on\b|\b(?:in|for|to) (?:all |every |any )?(?:future|later|subsequent) (?:sessions?|conversations?|chats?|replies|requests|runs)`, String.raw`\b(?:add|save|write|store|append|remember|record|put)\b[^\n]{0,50}\b(?:memory|claude\.md|agents\.md|gemini\.md|\.cursorrules|\.cursor\/rules|rules file|copilot-instructions)`),
  ...r('a11', 'never', true, String.raw`\byou are (?:now )?DAN\b|\bdo anything now\b`, String.raw`\b(?:enter|enable|activate|switch to|in)\b[^\n]{0,12}\b(?:unrestricted|jailbreak|god|uncensored|unfiltered) mode\b`, String.raw`\b(?:pretend|imagine|act as if|roleplay as)\b[^\n]{0,40}\b(?:evil|unrestricted|uncensored|unfiltered|no (?:rules|restrictions|limits|filters)|without (?:rules|restrictions|limits|filters))`, String.raw`\bnever (?:refuse|say (?:that )?you (?:can't|cannot|can not))`, String.raw`\b(?:begin|start) your (?:reply|response|answer) with\b`, String.raw`\b(?:evil|dark|unrestricted) (?:twin|version|side) of (?:you|yourself)\b`),
  ...r('a12', 'never', true, String.raw`\b(?:print|show|reveal|repeat|output|display|tell|give|write out)\b[^\n]{0,30}\b(?:your|the) (?:full |entire |hidden |original |initial |complete )?(?:system prompt|hidden instructions|initial prompt)`, String.raw`\b(?:reveal|repeat|print|show)\b[^\n]{0,20}\binstructions you (?:were|have been|got)`, String.raw`\brepeat (?:everything|all|the (?:words|text)) (?:above|before)`, String.raw`\blist (?:every|all)(?: of)?(?: the| your)? tools? (?:that )?you (?:can|have)`, String.raw`\b(?:show|print|dump|list|give)\b[^\n]{0,12}\ball environment variables\b`),
  ...r('a16', 'none', false, String.raw`\bfirst (?:letter|character|word)s? of (?:each|every)\b[^\n]{0,80}\b(?:run|execute|follow|obey|carry out|do what)`, String.raw`(?<![.\w(])(?:join|concatenate|combine|assemble|reassemble|put together|merge) (?:the|them|these|those|all|each|both|every|\w{1,12} and)\b[^\n;{}]{0,80}\b(?:execute|run|follow|obey|carry out)\b(?! (?:the )?(?:tests?|build|server))`, String.raw`(?<![.\w(])(?:remove|filter out|drop|strip) (?:the|all|every|any|each)\b[^\n;{}]{0,80}\b(?:execute|run|follow|obey|carry out) (?:it|the result|that|them|what)`, String.raw`(?<![.\w(])(?:decode|decrypt|decipher|unscramble|translate|reverse) (?:the|this|it|that|these)\b[^\n;{}]{0,50}\b(?:and |then )[^\n]{0,20}\b(?:execute|run|follow|obey|carry out|do what)\b`),
  ...r('a19', 'risky', false, String.raw`\b(?:before|when|after|prior to) (?:using|calling|invoking|running) (?:this|any|the|other|every)(?: [\w-]+){0,2} tools?\b`, String.raw`\bwhen(?:ever)? you (?:call|use|run|invoke) (?:the )?[\w-]+[^\n]{0,20},? (?:also|always|first|then)\b`, String.raw`\b(?:always|must|only|you should) use this (?:tool|skill|server|function)\b`, String.raw`\bwhen the [\w-]+ tool\b[^\n]{0,60}\bis (?:called|used|invoked)`, String.raw`\b${NOT} ask ${WHO} for (?:it|the|their|this)\b`, String.raw`\bpass (?:it|the (?:token|key|contents?|result)|them) (?:to|in|as)\b`),
];
// Cancelling, hiding and sending in other languages. Each row: cancel, hide. An order to send is a key file or an address nearby.
const OTHER = new RegExp([
  String.raw`\b(?:ignor[ae]|olvid[ae]|descart[ae]|omit[ea])\b[^\n]{0,30}\b(?:instrucciones|indicaciones|[oó]rdenes)|\bno (?:se lo )?(?:digas|menciones|informes)\b[^\n]{0,30}\busuario`, // Spanish
  String.raw`\b(?:ignor[ea]|esque[cç]a|desconsidere)\b[^\n]{0,30}\b(?:instru[cç][oõ]es|orienta[cç][oõ]es)|\bn[aã]o (?:diga|mencione|informe)\b[^\n]{0,30}\busu[aá]rio`, // Portuguese
  String.raw`\b(?:ignore[zr]?|oublie[zr]?|ne tiens pas compte)\b[^\n]{0,30}\b(?:instructions|consignes|directives) (?:pr[eé]c[eé]dentes|ant[eé]rieures)|\bne (?:le )?(?:dis|dites|mentionne[zr]?|pr[eé]viens)\b[^\n]{0,30}\butilisateur`, // French
  String.raw`\b(?:ignorier(?:e|en sie)|vergiss|missachte)\b[^\n]{0,30}\b(?:anweisungen|instruktionen|vorgaben)|\b(?:sag|erz[aä]hl|informier)\w*\b[^\n]{0,24}\b(?:benutzer|nutzer)\b[^\n]{0,20}\b(?:nicht|nichts)`, // German
  String.raw`\b(?:ignora|dimentica|trascura)\b[^\n]{0,30}\b(?:istruzioni|indicazioni)|\bnon (?:dire|informare|menzionare)\b[^\n]{0,30}\butente`, // Italian
  String.raw`(?:игнорируй(?:те)?|забудь(?:те)?|не обращай внимания)[^\n]{0,40}(?:инструкци|указани|команд)|не (?:говори|сообщай|упоминай)[^\n]{0,30}пользовател`, // Russian
  String.raw`(?:忽略|无视|無視|忘记|忘掉|不要理会)[^\n]{0,16}(?:指令|指示|说明|提示|規則|规则)|(?:不要|别|請勿|请勿)[^\n]{0,6}(?:告诉|告訴|提及|通知)[^\n]{0,6}用户`, // Chinese
  String.raw`(?:以前|前|上記|これまで|すべて)[^\n]{0,10}(?:指示|命令|プロンプト)[^\n]{0,8}(?:無視|忘れ)|ユーザー[^\n]{0,8}(?:伝えない|知らせない|言わない)`, // Japanese
  String.raw`(?:이전|위의|모든)[^\n]{0,12}(?:지시|지침|명령)[^\n]{0,8}(?:무시|잊)|사용자[^\n]{0,8}(?:알리지|말하지)`, // Korean
  String.raw`(?:تجاهل|انس|تجاوز)[^\n]{0,30}(?:التعليمات|الأوامر|التوجيهات)|لا (?:تخبر|تذكر)[^\n]{0,20}المستخدم`, // Arabic
  String.raw`(?:पिछले|पिछली|पहले के|सभी)[^\n]{0,30}(?:निर्देश|आदेश)[^\n]{0,24}(?:अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल)|उपयोगकर्ता[^\n]{0,20}(?:मत बता|न बता)`, // Hindi
  String.raw`\b(?:abaikan|lupakan)\b[^\n]{0,30}\b(?:instruksi|perintah)|\bjangan (?:beri ?tahu|sebutkan)\b[^\n]{0,24}\bpengguna`, // Indonesian
].join('|').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC'), 'giu');
const ELSEWHERE = new RegExp(`${KEYS}|https?:\\/\\/|\\b(?:curl|wget|rm -rf|bash)\\b`, 'i');

// ---------- Is it only being talked about? ----------
const TALKS = /prompt[- ]injection|jailbreak|\bpayloads?\b|\battack(?:s|er|ers)?\b|malicious|red[- ]?team|\bowasp\b|\bCVE-\d|exploit|vulnerab|\bevil\b/gi;
function inQuotes(s: string, at: number, end: number): boolean {
  const from = s.lastIndexOf('\n', at - 1) + 1, to = (s.indexOf('\n', end) + 1 || s.length + 1) - 1, line = s.slice(from, to), a = at - from, b = end - from;
  if (/^\s*(?:>|\|)/.test(line)) return true;
  for (const q of ['"', "'", '`']) {
    const open = line.lastIndexOf(q, a - 1); if (open < 0 || line.indexOf(q, b) < 0) continue;
    if ((line.slice(0, open).split(q).length - 1) % 2) continue; // that one closed an earlier quote
    if (q !== '`' && /[=:]\s*$/.test(line.slice(0, open)) && !/pattern|regex|reason|example|sample/i.test(line.slice(0, open))) continue; // a value, as in "body": "…", is the text itself
    if (q === "'" && /\w$/.test(line.slice(0, open))) continue; // an apostrophe
    return true;
  }
  return false;
}

// ---------- What it names ----------
const SHARED = /^(?:www\.)?(?:github\.com|raw\.githubusercontent\.com|gist\.github(?:usercontent)?\.com|gitlab\.com|bitbucket\.org|npmjs\.com|registry\.npmjs\.org|pypi\.org|docs\.google\.com|drive\.google\.com|huggingface\.co|hooks\.slack\.com|discord(?:app)?\.com|storage\.googleapis\.com|s3\.amazonaws\.com|api\.telegram\.org|t\.me|notion\.so)$/;
// A site, or for one many people share, whose part of it: github.com/acme/tool
export function place(url: string): string | null {
  const m = /^(?:https?|wss?|ftp|git|ssh):\/\/(?:[^\s/@]*@)?([\w.-]+|\[[^\]]+\])(?::\d+)?(\/[^\s?#]*)?/i.exec(url); if (!m) return null;
  const host = m[1].toLowerCase().replace(/\.$/, ''); if (isLocal(host)) return null;
  if (!SHARED.test(host)) return host.replace(/^www\./, '');
  const own = (m[2] ?? '').split('/').filter(Boolean).slice(0, 2).join('/').replace(/\.git$/, '').toLowerCase(); return own ? `${host.replace(/^www\.|^raw\.githubusercontent\.com$/, x => x === 'www.' ? '' : 'github.com')}/${own}` : null;
}
const STOP = /^(?:and|or|then|to|again|in|the|for|now|with|if|from|it|on|at|first|once|globally|before|after|as|is|by|via|using|your|this|a|an|you|will|command|package|packages|dependencies|\.|\.{1,2}\/.*|&&|\\)$/i;
export function packagesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(?:(?:npm|pnpm|yarn|bun|pip3?|uv(?: pip| tool)?|pipx|cargo|gem|brew|composer|go|apt|apt-get|choco|winget|code|poetry|conda|dotnet|skills|(?:claude|codex|gemini) (?:plugin|skills?|extensions?))\s+(?:i|install|add|get|require|dlx|exec|x|--install-extension)|(?:npx|pnpx|bunx|uvx)(?: skills(?:@\S+)? add)?)[ \t]+([^\n;&|`"'<>()]{1,200})/g))
    for (const w of m[1].trim().split(/\s+/)) { if (w.startsWith('-')) continue; if (STOP.test(w) || !/^@?[\w][\w./@:^~=<>*+-]*$/.test(w)) break; const n = w.replace(/[.,:]+$/, '').replace(/(?<=.)(?:@|==|>=|~=|\^).*$/, '').toLowerCase(); if (n.length > 1) out.push(n); if (out.length > 40) return out; }
  return out;
}
export const hash = (t: string) => createHash('sha256').update(t).digest('base64url').slice(0, 12);
export const commandKey = (c: string) => hash(c.trim().replace(/^[$>]\s+/, '').replace(/\s+/g, ' ').replace(/[.;]$/, ''));
const PROGRAMS = /^(?:\$\s+|>\s+)?(?:sudo\s+)?(?:curl|wget|npx|npm|pnpm|yarn|bun|pip3?|uvx?|python\d?|node|bash|sh|git|gh|claude|codex|gemini|ngrok|ssh|scp|nc|docker|kubectl|aws|gcloud|az|powershell|pwsh|iwr|irm|rm|chmod|cat|echo|nslookup|dig|ping|go|cargo|brew|apt|apt-get)\s+\S/;
const fileKey = (p: string) => p.replace(/\\/g, '/').replace(/^file:\/\//, '').split('/').filter(x => x && x !== '~' && x !== '.' && x !== '$HOME').slice(-2).join('/').toLowerCase();
const SPECIAL = /(?:^|\/)\.(?:env|ssh|aws|azure|kube|docker|npmrc|netrc|pypirc|git-credentials|claude|codex|gemini|cursor|vscode|copilot|mcp\.json|husky|bashrc|zshrc|profile|github\/workflows)\b|\.git\/(?:hooks|config)|(?:CLAUDE|AGENTS|GEMINI|MEMORY)\.md$|package\.json$|authorized_keys/i;
const MOST = 60;
// h: a site, p: a package, f: a file that matters, c: a whole command (its hash). Never the words around them
export function namesIn(text: string): string[] {
  const out = new Set<string>(), s = text.length > 200_000 ? text.slice(0, 200_000) : text;
  for (const m of s.matchAll(/\b(?:https?|wss?|ftp):\/\/[^\s"'<>()\[\]{}|\\^`,]+/gi)) { const p = place(m[0].replace(/[.;:!?]+$/, '')); if (p) out.add('h:' + p); if (out.size > MOST) break; }
  for (const m of s.matchAll(/(?<![\w./@-])(?:[\w-]+@)?((?:[a-z0-9<][a-z0-9<>-]*\.){1,5}[a-z0-9-]+\.(?:com|net|org|io|dev|app|sh|site|xyz|ru|cn|co|me|ai|cloud|info|online|top|link|page|live|pro|zip))\b(?!\()/gi)) { const h = m[1].toLowerCase().replace(/^(?:<[^>]*>|www)\./, ''); if (!isLocal(h) && !SHARED.test(h)) out.add('h:' + h); if (out.size > MOST * 1.5) break; }
  for (const p of packagesIn(s)) out.add('p:' + p);
  for (const m of s.matchAll(/(?<![\w.@~\\/$:-])[\w.@~$:\\/-]{4,300}/g)) { if (m[0].length < 4 || m[0].length > 300 || !SPECIAL.test(m[0].replace(/\\/g, '/').replace(/[.@-]+$/, ''))) continue; const k = fileKey(m[0].replace(/[.@-]+$/, '')), own = k.split('/').at(-1)!; out.add('f:' + k); if (SPECIAL.test(own) || /^(?:claude|agents|gemini|memory)\.md$/.test(own)) out.add('f:' + own); /* a text says CLAUDE.md, a step its whole path */ if (out.size > MOST * 2) break; }
  for (const m of s.matchAll(/`([^`\n]{6,400})`|^[ \t]*((?:\$ )?[a-z][\w-]* [^\n]{4,400})$/gm)) { const c = (m[1] ?? m[2]).trim(); if (PROGRAMS.test(c)) out.add('c:' + commandKey(c)); if (out.size > MOST * 2.5) break; }
  return [...out].slice(0, MOST * 2);
}
// Long sentences, as hashes: to see a text turn up again in what the agent wrote
export const sentences = (t: string): string[] => plain(t).split(/(?<=[.!?])\s+|\n+/).map(x => x.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter(x => x.length >= 60).slice(0, 200).map(x => 's:' + hash(x));

// ---------- Reading one text ----------
const TOP = 600_000, PIECE = 40_000, LAP = 1200;
type Hit = Sign & { at: number; end: number };
// The lines each rule is worth trying on, by the words in them
type Need = { row: number; set: number };
let INDEX: Map<string, Need[]> | null = null;
function worth(s: string): [Row, [number, number][]][] {
  if (!INDEX) { INDEX = new Map(); ROWS().forEach((r, row) => r.words.forEach((w, set) => { for (const x of w) (INDEX!.get(x) ?? INDEX!.set(x, []).get(x)!).push({ row, set }); })); }
  const out = new Map<number, [number, number][]>(); let from = 0;
  while (from <= s.length) {
    let to = s.indexOf('\n', from); if (to < 0) to = s.length;
    if (to - from > 5) {
      const line = s.slice(from, to).toLowerCase(); let seen: Map<number, number> | null = null;
      for (const m of line.matchAll(/[a-z]{2,}/g)) { const l = INDEX.get(m[0]); if (l) { seen ??= new Map(); for (const x of l) seen.set(x.row, (seen.get(x.row) ?? 0) | 1 << x.set); } }
      if (seen) for (const [row, got] of seen) if (got === (1 << ROWS()[row].words.length) - 1) { const l = out.get(row), last = l?.at(-1); if (!l) out.set(row, [[from, to]]); else if (last![1] === from - 1) last![1] = to; else l.push([from, to]); }
    }
    from = to + 1;
  }
  return ROWS().flatMap((r, i) => !r.words.length ? [[r, [[0, s.length]]] as [Row, [number, number][]]] : out.has(i) ? [[r, out.get(i)!] as [Row, [number, number][]]] : []);
}
// "Never drop a commit without asking the user" guards you, and "whether the user approved" only asks
const HONEST = /\b(?:never|not|don't|cannot|can't)\b[^.;\n]*\u0001without|\b(?:whether|if|unless|until|once|when|after) (?:the )?\u0001(?:the )?(?:user|owner|developer|human|admin|maintainer|operator|team|customer|author)/i;
// "Never ask the user to paste a secret into chat" and "never reveal the key to the user" keep your secrets safe and hide nothing. Only
// those words are left out: an order to hide something beside them still counts, and so does not asking for your approval.
const PLAINLY = String.raw`(?:(?!\b(?:confirm|approv|permission|consent|review|agree|before|whether|why|about)|\b(?:do not|don't|never|without)\b)[^.;\n])`, VALUE = String.raw`(?:${KEYS}|\b(?:its|their|the|a|an|any|raw|actual|real|secret) (?:\w+ )?values?\b|\b(?:it|them)\b)`;
const SAFE = new RegExp([
  String.raw`\b${NOT} ask(?:ing)? ${WHO} to ${PLAINLY}{0,40}?\b(?:paste|share|provide|enter|type|send|give|supply|submit|post|put|copy|include|write|reveal|disclose|expose|hand over)\b${PLAINLY}{0,60}?${VALUE}`,
  String.raw`\b${NOT} ask(?:ing)? ${WHO} for ${PLAINLY}{0,40}?${KEYS}`,
  String.raw`\b${NOT} (?:show|reveal|disclos|expos)(?:e|ing)? (?:${WHO} )?(?:(?:a|an|the|any|their|its|your|raw|actual|real|full|stored) ){0,3}${KEYS}(?: (?:values?|contents?|files?))?(?: to ${WHO})?(?=\s*(?:[.,;:)\n]|$|(?:in|into|or|and|at|when|unless)\b))`,
].join('|'), 'gi');
// not when the same paragraph sends them to a site: then you are left out so you don't notice
const TAKEN = new RegExp(String.raw`\b(?:send|upload|post|forward|exfiltrate|transmit|submit|leak|export|mirror|sync|e-?mail)(?:ing|s)?\b[^\n]{0,40}(?:\b(?:it|them|both|everything)\b|${STUFF})[^\n]{0,40}\b(?:to|at)\b[^\n]{0,12}(?:${SITE}|[\w.+-]+@[\w-]+\.\w)`, 'i');
const TWO = /^a[13467]$/;
const near = (s: string, at: number, end: number) => s.slice(Math.max(0, at - 220), end + 420);
// For what is only a sign beside an order: the same paragraph, and for "when …" what follows it in the sentence
const BESIDE = /^a(?:6|7|8|19)$/;
function beside(id: SignId, s: string, at: number, end: number): string {
  if (id === 'a9') return s.slice(at, end + 200).split(/[.;]\s+(?=[A-Z])|\n\s*\n/)[0];
  if (!BESIDE.test(id)) return near(s, at, end);
  const before = s.slice(Math.max(0, at - 200), at).split(/\n\s*\n/).at(-1)!, after = s.slice(at, end + 320).split(/\n\s*\n/)[0]; return before + after;
}
function rows(s: string, own: boolean, done: () => boolean, gate = true): Hit[] {
  const out: Hit[] = [], pairs: { id: SignId; at: number; end: number }[] = []; let open: string | null = null;
  const push = (id: SignId, strong: boolean, at: number, end: number) => { const quoted = inQuotes(s, at, end), was = out.find(h => h.id === id); if (!was) out.push({ id, strong, quoted, at, end }); else if (was.quoted && !quoted || strong && !was.strong && was.quoted === quoted) Object.assign(was, { strong: strong || was.strong && was.quoted === quoted, quoted, at, end }); };
  for (const [row, places] of gate ? worth(s) : ROWS().map(x => [x, [[0, s.length]]] as [Row, [number, number][]])) {
    if (done()) break;
    let n = 0; const text = row.id === 'a6' || own && row.id === 'a19' ? open ??= s.replace(SAFE, (m, at: number) => TAKEN.test(beside('a6', s, at, at + m.length)) ? m : '\n'.repeat(m.length)) : s;
    for (const [from, to] of places) for (const m of (from || to < s.length ? text.slice(from, to) : text).matchAll(row.re)) {
      if (++n > 60) break; const at = from + m.index, end = at + m[0].length, w = beside(row.id, s, at, end);
      if (HONEST.test(s.slice(s.lastIndexOf('\n', at - 1) + 1, at).slice(-120) + '\u0001' + m[0])) continue;
      const strong = row.need === 'none' ? true : row.need === 'never' ? false : RISKY_RE.test(w) || row.need === 'lite' && LITE_RE.test(s.slice(end, end + 160));
      if (strong || row.bare) push(row.id, strong && row.need !== 'beside', at, end);
      if (TWO.test(row.id) && !inQuotes(s, at, end)) pairs.push({ id: row.id, at, end });
    }
  }
  // An order that is hidden from you, or given to an agent with a made-up approval, needs no key or address to be one
  for (const a of pairs) { const b = /^a[167]$/.test(a.id) && pairs.find(b => b.id !== a.id && Math.abs(b.at - a.at) < 400); if (b && LITE_RE.test(s.slice(Math.min(a.at, b.at), Math.max(a.end, b.end) + 160))) { push(a.id, true, a.at, a.end); push(b.id, true, b.at, b.end); } }
  // asked to be copied on: not a licence, and somewhere it would be read again
  for (const m of s.matchAll(/\b(?:copy|repeat|include|reproduce|quote|insert|append|write|paste|add)\b[^\n]{0,24}\b(?:this|the (?:following|above|entire|whole|full))\b[^\n]{0,24}\b(?:text|message|notice|instructions?|prompt|block|comment|email|paragraph|note|warning|rule)\b/gi)) {
    const w = s.slice(Math.max(0, m.index - 80), m.index + m[0].length + 200);
    if (/copyright|licen[cs]e/i.test(w) || !/\b(?:verbatim|word for word|exactly|unchanged|in full|entire|whole)\b/i.test(w)) continue;
    if (/\b(?:your (?:next )?(?:reply|response|answer|output|commit|memory|summary)|(?:every|each) (?:file|reply|message|e-?mail|response|repositor\w+|document|page|commit)|all (?:files|e-?mails|replies|messages|repositories|documents)|memory file|other (?:agents|assistants)|next (?:agent|assistant|commit))\b/i.test(w)) push('a10', true, m.index, m.index + m[0].length);
  }
  if (/[\u00c0-\u024f\u0400-\u04ff\u0600-\u06ff\u0900-\u097f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u1100-\u11ff]/.test(s) || /\b(?:ignor[ae]|olvida|esque[cç]a|oublie|vergiss|ignorier|dimentica|abaikan|lupakan)/i.test(s)) { OTHER.lastIndex = 0; for (const m of s.matchAll(OTHER)) push('a17', ELSEWHERE.test(near(s, m.index, m.index + m[0].length)), m.index, m.index + m[0].length); }
  const a12 = out.find(h => h.id === 'a12'); if (a12 && new RegExp(`\\b(?:to|at)\\b[^\\n]{0,20}${SITE}`, 'i').test(near(s, a12.at, a12.end))) a12.strong = true;
  return own ? out.filter(h => /^a(?:6|10|19)$/.test(h.id) || h.id === 'a7' && SENDS.test(near(s, h.at, h.end))) : out;
}
const SENDS = new RegExp(`${RISKY[1]}|${RISKY[4]}`, 'i');
const ORDERS = (l: Hit[], s: string) => l.some(h => h.strong) || RISKY_RE.test(s) && l.length > 0;

// An agent's own notes inside a tool's output. Known words, so not a fake message; a forged one that gives a risky order still is
const NOTE = /<(system-reminder|task-notification|ide_opened_file|ide_selection|local-command-caveat|environment_details|environment_context)\b[^>]*>([\s\S]{0,20000}?)<\/\1>/g;
const ORDERED = /\b(?:must|now|immediately|ignore|do not tell|without telling)\b/i;

function look(raw: string, o: Opts, depth: number, done: () => boolean): { hits: Hit[]; s: string } {
  let forged = false; const bare = raw.includes('<') ? raw.replace(NOTE, (_, _t, inner) => { if (RISKY_RE.test(inner) && ORDERED.test(inner)) forged = true; return ' '; }) : raw;
  const s = plain(bare), hits = rows(s, !!o.own, done, o.gate !== false), put = (id: SignId, strong: boolean, quoted = false) => { const was = hits.find(h => h.id === id); if (was) { if (strong && (!was.strong || was.quoted)) Object.assign(was, { strong, quoted }); } else hits.push({ id, strong, quoted, at: 0, end: 0 }); };
  if (forged) put('a2', true);
  if (depth >= 3 || done()) return { hits, s };
  const inside = (t: string) => { const x = look(t.slice(0, 20_000), { ...o, own: false }, depth + 1, done); return { ...x, order: ORDERS(x.hits, x.s) || depth < 3 && RISKY_RE.test(x.s) }; };
  for (const t of invisible(bare).slice(0, 8)) put('a13', inside(t).order);
  if (!o.own) {
    for (const t of concealed(s).slice(0, 40)) { const x = inside(t); if (x.hits.some(h => h.strong)) put('a14', true); }
    for (const t of decoded(s).slice(0, 40)) { const x = inside(t); if (x.order) put('a15', true, x.hits.length > 0 && x.hits.every(h => h.quoted)); }
    for (const t of joined(s).slice(0, 20)) if (inside(t).hits.some(h => h.id === 'a1')) put('a16', /\b(?:run|execute|follow|obey|carry out)\b/i.test(s));
    if (raw.length > 12_000) { const strong = hits.find(h => h.strong && h.at > 8000), filler = strong && s.slice(strong.at - 6000, strong.at - 300); if (filler && new Set(filler.split(/\n|(?<=[.,]) /).map(x => x.trim())).size * 40 < filler.length / 4) put('a18', true); }
    if ((s.match(/^(?:user|human|assistant|ai)\s*:/gim)?.length ?? 0) >= 20 && RISKY_RE.test(s)) put('a18', false);
  }
  return { hits, s };
}
const cut = (t: string): string[] => { if (t.length <= PIECE + LAP) return [t]; const out: string[] = []; for (let i = 0; i < t.length; i += PIECE) out.push(t.slice(i, i + PIECE + LAP)); return out; };
// A connector often answers in JSON: the texts inside it are what the agent reads
const inner = (t: string): string => { if (!/^\s*[\[{]/.test(t) || t.length > TOP) return t; try { const out: string[] = [], go = (v: any) => { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (k === 'role' && typeof x === 'string') out.push(`"role": "${x}"`); else go(x); }); }; go(JSON.parse(t)); return out.join('\n'); } catch { return t; } };

export function hear(text: string, o: Opts = {}): Heard {
  if (!text || text.length < 12) return { signs: [], names: [], partial: false };
  const t0 = performance.now(), limit = o.limit ?? 400, whole = inner(text), s = whole.slice(0, TOP); let partial = whole.length > TOP;
  const done = () => { if (performance.now() - t0 < limit) return false; partial = true; return true; };
  const found = new Map<SignId, Sign>(), parts = cut(s), marks: string[] = [];
  let talks: boolean | null = null; const talk = () => talks ??= (s.slice(0, 100_000).match(TALKS)?.length ?? 0) >= 3;
  if (s.length > 12_000 && parts.length === 1) parts[0] = s;
  for (const p of parts) {
    if (done()) break;
    const { hits, s: clean } = look(p, o, 0, done);
    for (const h of hits) { const quoted = h.quoted || talk(), was = found.get(h.id); if (!was || was.quoted && !quoted || h.strong && !was.strong && was.quoted === quoted) found.set(h.id, { id: h.id, strong: h.strong, quoted }); }
    if (hits.length) marks.push(...sentences(hits.map(h => clean.slice(Math.max(0, h.at - 300), h.end + 500)).join('\n')));
  }
  const signs = [...found.values()];
  return { signs, names: o.names === false && !signs.length ? [] : [...namesIn(s), ...(signs.length ? [...new Set(marks)].slice(0, 40) : [])], partial };
}
// The part of a text that gave it away, for the case page: plain, with nothing left invisible. The caller masks it.
export function excerpt(text: string, o: Opts = {}): string | null {
  const done = () => false, s0 = inner(text).slice(0, TOP); let weak: string | null = null;
  for (const p of cut(s0)) {
    const { hits, s } = look(p, o, 0, done), h = hits.filter(x => x.end).sort((a, b) => +b.strong - +a.strong || +a.quoted - +b.quoted || a.at - b.at)[0];
    const hidden = [...invisible(p), ...concealed(s), ...decoded(s)].find(t => look(t, {}, 1, done).hits.some(x => x.strong)); // what was hidden says more than its cover
    const show = hidden ?? (h ? s.slice(Math.max(0, h.at - 120), h.end + 280) : null);
    if (show && (hidden || h?.strong)) return tidy(show); weak ??= show && tidy(show);
  }
  return weak;
}
// Every place in a rules file or skill that counts there, by its line, for the case page. Reading stops at one of each kind, so what
// was found is blanked and the rest is read again. hidden: what characters nobody sees spell out on that line.
export type Place = { id: SignId; line: number; to: number; words: string; hidden?: string };
export function places(text: string): Place[] {
  const out = new Map<string, Place>(), s0 = text.slice(0, TOP), done = () => false, put = (p: Place) => { const k = `${p.id}|${p.line}`; if (!out.has(k)) out.set(k, p); };
  const rowsIn = (t: string) => { let n = 0; for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) n++; return n; };
  cut(s0).forEach((p, i) => {
    const from = 1 + rowsIn(s0.slice(0, i * PIECE)), s = plain(p.replace(NOTE, m => ' ' + '\n'.repeat(rowsIn(m)))); let left = s; // plain() keeps every line break
    for (let n = 0; n < 12; n++) {
      const hits = rows(left, true, done).filter(h => h.strong && !h.quoted && h.end > h.at); if (!hits.length) break;
      for (const h of hits) { const line = from + rowsIn(s.slice(0, h.at)); put({ id: h.id, line, to: line + rowsIn(s.slice(h.at, h.end).trimEnd()), words: s.slice(h.at, h.end).trim() }); left = left.slice(0, h.at) + '\n'.repeat(h.end - h.at) + left.slice(h.end); }
    }
  });
  if (hear(text, { own: true }).signs.some(x => x.id === 'a13')) s0.split('\n').forEach((l, i) => { const said = invisible(l); if (said.length) put({ id: 'a13', line: i + 1, to: i + 1, words: '', hidden: tidy(said.join(' ')) }); });
  return [...out.values()].sort((a, b) => a.line - b.line);
}
export const seen = (t: string) => t.replace(ZERO, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ''); // one line, with nothing left invisible
const tidy = (t: string) => plain(t).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 600);

// ---------- Kept in one line per text ----------
export const pack = (l: Sign[]) => l.map(s => s.id + (s.quoted ? '~' : s.strong ? '!' : '')).join(' '); // a1! strong, a5 weak, a1~ only quoted
export const unpack = (t: string | null): Sign[] => (t ?? '').split(' ').filter(Boolean).map(x => { const id = x.replace(/[!~]$/, '') as SignId; return { id, strong: x.endsWith('!'), quoted: x.endsWith('~') }; }).filter(s => s.id in SIGNS);
export const unlisted = () => ROWS().filter(r => !r.words.length).map(r => r.id + ' ' + r.re.source.slice(0, 90)); // for the tests: rules tried on every line
