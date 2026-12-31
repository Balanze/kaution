// Local secret / PII detectors. Findings keep only type + masked value, never the raw match.

// sure: whether it is likely a real one, or only looks a bit like it (sureOf). name: what it was assigned to, when that is known.
export type Finding = { type: string; masked: string; sure: boolean; name: string | null };

export const SECRET = new Set(['aws_key', 'github_token', 'gitlab_token', 'anthropic_key', 'openai_key',
  'slack_token', 'google_key', 'stripe_key', 'npm_token', 'huggingface_token', 'sendgrid_key', 'private_key', 'jwt', 'db_password', 'bearer_token', 'password_literal', 'env_file']);
export const SENSITIVE_PII = new Set(['credit_card', 'ssn', 'iban']);
export const PII = new Set(['email', 'phone']);

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = +digits[digits.length - 1 - i];
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

function ibanOk(v: string): boolean {
  const s = (v.slice(4) + v.slice(0, 4)).replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const ch of s) r = (r * 10 + +ch) % 97;
  return r === 1;
}

// Made by a machine or typed as a password, not a word or a name: three kinds of character, or long with digits all through it.
function random(v: string): boolean {
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9\s_.:/+-]/].filter(k => k.test(v)).length;
  if (/^[A-Za-z]+(?:[-_ .+][A-Za-z]+)*\d{0,2}$/.test(v)) return false; // words, perhaps numbered
  if (/^[A-Z]?[a-z]+\d[a-z]+$/.test(v) && v.length < 24) return false; // Passwort2vergessen
  return kinds >= 3 || (v.length >= 16 && /\d/.test(v) && /[A-Za-z]/.test(v) && (v.match(/\d(?=[A-Za-z])|[A-Za-z](?=\d)/g) ?? []).length >= 4);
}

// [type, regex (global), optional validator]; order matters only for display.
export const RULES: [string, RegExp, ((m: string) => boolean)?][] = [
  ['aws_key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/g],
  ['gitlab_token', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['anthropic_key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openai_key', /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}/g],
  ['slack_token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/g],
  ['google_key', /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g],
  ['stripe_key', /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ['npm_token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['huggingface_token', /\bhf_[A-Za-z0-9]{30,}\b/g],
  ['sendgrid_key', /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{32,}/g],
  // the whole block, or (cut off before END) the header plus whatever key lines follow
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]{0,10000}?-----END [A-Z ]*PRIVATE KEY-----|(?:(?:\s|\\n)*[A-Za-z0-9+\/=]{20,})*)/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  // the password in an address: postgres://name:password@host
  ['db_password', /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver):\/\/[^\s:/@"'<>]*:([^\s:/@"'<>${}]{4,})@/gi],
  ['bearer_token', /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/gi, random],
  // quoted literal only: `token = getToken()` is code, `password = "hunter22x"` is a secret
  ['password_literal', /(?<![\w-])[\w-]{0,40}(?:password|passwd|secret|api[_-]?key|access[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["']([^"'\s$<{]{8,})["']/gi],
  ['password_literal', /^[+-]?(?:export )?(?:[A-Z][A-Z0-9_]*)?(?:PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_KEY|SECRET_KEY)=([^\s"'$<{(]{8,})$/gm], // .env style
  ['password_literal', /^[+-]?(?:export )?(?:[a-z][a-z0-9_]*_)?(?:password|secret|token|api_key|access_key)=([^\s"'$<{(]{8,})$/gm, random], // the same in small letters, where it is often code
  ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, m => !/^(noreply|no-reply)@|@(example\.(com|org)|users\.noreply\.github\.com)$|\.(png|jpe?g|gif|svg|webp|pdf|js|ts|tsx|json|md|swift|css|html)$/i.test(m)],
  // known issuer prefixes + length + Luhn: plain 13-digit epoch-ms timestamps would otherwise pass 1 in 10
  ['credit_card', /\b(?:\d[ -]?){14,15}\d\b/g, m => { const d = m.replace(/\D/g, ''); return (/^3[47]/.test(d) ? d.length === 15 : d.length === 16 && /^(4|5[1-5]|2[2-7]|6011|65)/.test(d)) && luhn(d); }],
  ['ssn', /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g],
  ['iban', /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, ibanOk],
  ['phone', /(?<![\w.-])(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\w-])/g],
  // shortcut: no IP-address detector: in transcripts it is almost always a version string or localhost; add with context rules if needed
];

// The two slowest rules begin with any number of letters, so they are tried only where the part that is always there is found:
// the @ of an address, the word that names a password. What they match is the same.
const at = (re: RegExp, s: string, from: number) => { re.lastIndex = from; return re.exec(s); };
const back = (s: string, i: number, low: number, ok: (c: number) => boolean) => { while (i > low && ok(s.charCodeAt(i - 1))) i--; return i; };
const word = (c: number) => c >= 97 && c <= 122 || c >= 65 && c <= 90 || c >= 48 && c <= 57 || c === 95;
const EMAIL = RULES.find(r => r[0] === 'email')![1], EMAIL_AT = new RegExp(EMAIL.source, 'y');
const PASSWORD = RULES.find(r => r[0] === 'password_literal')![1], PASSWORD_AT = new RegExp(PASSWORD.source, 'iy'), NAMES = /password|passwd|secret|api[_-]?key|access[_-]?key|access[_-]?token|auth[_-]?token/gi;
export function* matches(re: RegExp, s: string): Generator<RegExpExecArray> {
  let done = 0;
  if (re === EMAIL) for (let i = s.indexOf('@'); i >= 0; i = s.indexOf('@', Math.max(i + 1, done))) {
    let p = back(s, i, done, c => word(c) || c === 46 || c === 37 || c === 43 || c === 45);
    while (p < i && word(s.charCodeAt(p)) === (p > 0 && word(s.charCodeAt(p - 1)))) p++; // where a word starts or ends
    const m = p < i ? at(EMAIL_AT, s, p) : null; if (m) { done = m.index + m[0].length; yield m; }
  } else if (re === PASSWORD) { let tried = -1; for (const k of s.matchAll(NAMES)) {
    if (k.index < done) continue;
    const p = back(s, k.index, 0, c => word(c) || c === 45); if (p === tried || p < done) continue; tried = p;
    const m = at(PASSWORD_AT, s, p); if (m) { done = m.index + m[0].length; yield m; }
  } } else yield* s.matchAll(re) as Iterable<RegExpExecArray>;
}
const maybe = (re: RegExp, s: string) => re === EMAIL ? s.includes('@') : re === PASSWORD ? s.search(NAMES) >= 0 : true;

const NUMERIC = new Set(['credit_card', 'ssn', 'iban', 'phone']); // show only the last 2: a prefix leaks too much

export function mask(v: string, type = ''): string {
  if (type === 'private_key') return '[private key]';
  if (NUMERIC.has(type)) return `***${v.slice(-2)}`;
  if (v.includes('@')) { const [u, d] = v.split('@'); return `${u[0]}***@${d}`; }
  if (v.length <= 8) return '***';
  return `${v.slice(0, 4)}…${v.slice(-2)}`;
}

// Looks like a value but is not one: a placeholder, a published example, a variable's name. Such a match is not reported as
// found. It is still masked wherever text is shown (redact), so being wrong here never puts a value on screen.
const EXAMPLES = new Set(['4111111111111111', '4242424242424242', '4000056655665556', '4012888888881881', '5555555555554444', '5105105105105100', '378282246310005', '371449635398431', '6011111111111117', '6011000990139424',
  '123456789', '078051120', '219099999', 'GB82WEST12345698765432', 'DE89370400440532013000', 'FR1420041010050500013M02606', 'GB33BUKB20201555555555', 'GB29NWBK60161331926819', '4539148803436467']);
const WORDS = /example|your|placeholder|dummy|sample|fake|redacted|change[-_]?me|replace|insert|made[-_]?up|goes[-_ ]?here|[-_ ]here\b|(^|[-_<[ ])(enter|paste|todo|tbd)([-_>\] ]|$)|x{4,}|\*{3,}|\.{3,}|…|qwerty|asdfgh|letmein|(a1b2c3|1a2b3c)d4/i;
// What an issuer puts before the part that is made up
const ISSUER = /^(bearer\s+|basic\s+|token\s+)?(AKIA|ASIA|gh[pousr]_|github_pat_|glpat-|sk-ant-(api\d+-)?|sk-(proj-)?|xox[baprs]-|AIza|[sr]k_(live|test)_|npm_|hf_|SG\.)?/i;
// Words that say what a value is, not a value: my-secret-key, test_token_123
const TALK = new Set('a the my some new old test testing demo sample mock stub local dev staging prod api app access auth client server service user admin root key keys token tokens secret secrets password passwd pass pwd private public shared value string here goes id name code foo bar baz abc xyz none null nil undefined true false default optional required empty unset missing hidden'.split(' '));
// Mostly counting up, on the keyboard or in the alphabet: 1234567890abcdef, ABCDEFGHIJKLMNOP
function counting(v: string): boolean {
  const s = v.toLowerCase().replace(/[^a-z0-9]/g, ''); let n = 0;
  for (let i = 0; i < s.length;) { let j = i + 1; while (j < s.length && (s.charCodeAt(j) === s.charCodeAt(j - 1) + 1 || s[j - 1] === '9' && s[j] === '0')) j++; if (j - i >= 3) n += j - i; i = j; }
  return s.length > 5 && n >= s.length * 0.7;
}
// A stand-in for a key or password: words that say so, a reference to where the real one is kept, or a value nobody would be given
export function standIn(value: string): boolean {
  const v = value.trim(), own = v.replace(ISSUER, '');
  if (!own || /^(<[^>]*>|\[[^\]]*\]|\$?\{+[^}]*\}+|%[^%]*%|\$[\w:]+|(env|file|op|vault|keychain|keyring|ref|secret|secretref|cmd|aws-sm|gcp-sm)(:\/\/|:)\S*)$/i.test(own)) return true;
  if (WORDS.test(own) || counting(own) || new Set(own.slice(-20)).size < (own.length < 8 ? 2 : 5)) return true;
  return own.split(/[-_.\s:/]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Za-z])(?=\d)/).filter(Boolean).every(w => TALK.has(w.toLowerCase()) || /^\d{1,4}$/.test(w));
}
// What is written out of a key's inside. Code that puts one together from a short text said many times, or from a variable, holds no key.
// A line of a real one is 64 letters, so a text that long counts however the code uses it.
const LINE = /[A-Za-z0-9+\/=]{60,}/;
const written = (body: string): string => [
  /\$\{[^{}]{1,400}\}/g, // ${'MIIE…'.repeat(4)}, ${body}
  /(["'`])[^"'`\n]{0,400}\1\s*(?:\.repeat\(|\.padEnd\(|\*\s*\d)/g, /\b\d{1,4}\s*\*\s*(["'])[^"'\n]{0,400}\1/g, // 'MIIE…' * 4
  /["'`]\s*\+\s*[A-Za-z_$][\w$.]{0,200}(?:\([^()\n]{0,200}\))?\s*\+\s*["'`]/g, // "…" + body + "…"
].reduce((s, re) => s.replace(re, m => LINE.test(m) ? m : ' '), body);
function placeholder(type: string, whole: string, raw: string): boolean {
  if (type === 'private_key') return !/[A-Za-z0-9+\/=]{20,}/.test(written(raw.replace(/-----[^-]*-----/g, ''))); // only the header: code or prose about keys
  if (type === 'email') return /^(git|user|test|name|you|someone)@|@(.*\.)?(example|test|localhost|invalid)(\.\w+)?$/i.test(raw);
  if (NUMERIC.has(type)) { const d = raw.replace(/[^A-Za-z0-9]/g, ''); return EXAMPLES.has(d) || (type === 'phone' && /555\D?01\d\d$/.test(raw)) || new Set(d).size < 3; }
  if (type === 'jwt') return raw.includes('.eyJzdWIiOiIxMjM0NTY3ODkwIi'); // the one every guide shows
  if (WORDS.test(raw) || standIn(raw) || new Set(raw.slice(-20)).size < 5) return true;
  if (type !== 'password_literal') return false;
  return /^(https?:|[.~]{0,2}\/[\w.-]+(\/|$)|[A-Za-z]:\\|process\.|os\.|env\.|import\.|\$|%|@)/.test(raw) // an address, a path or a reference
    || /^[A-Z]+(_[A-Z0-9]+)+$/.test(raw) || /^[A-Za-z]+([-_./:][A-Za-z]+)+$/.test(raw) || /^[a-z]+([A-Z][a-z]{2,})+$/.test(raw) // API_KEY, client-secret, accessToken: names, not values
    || /^(pass(word|wd)?|secret|token|api|test|admin|undefined|required|optional|string|boolean)+[\d!]{0,4}$/i.test(raw)
    || /\b(test|mock|fixture|dummy|fake)/i.test(whole.slice(0, whole.indexOf(raw)));
}

// Is it likely a real one? A weak match raises no alert; it is still recorded, and masked wherever text is shown.
// around: the text beside it. name: what it was assigned to.
const HERE = /^(localhost|127\.|0\.0\.0\.0|\[?::1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|[\w-]+(?=$|[:/?])|[\w.-]+\.(local|internal|test|localhost|example)(?=$|[:/?]))/i, DOCS = /^([\w.-]*\.)?example\.(com|org|net)(?=$|[:/?])/i;
export const isLocal = (host: string) => HERE.test(host); // this computer or the network it is on
export function sureOf(type: string, raw: string, name: string, around: string, after: string): boolean {
  switch (type) {
    case 'openai_key': return /\d/.test(raw) && /[A-Z]/.test(raw); // not sk-learn-something
    case 'slack_token': return /^xox[baprs]-\d{6,}/.test(raw);
    case 'stripe_key': return !/_test_/.test(raw);
    case 'google_key': return !/firebase|authDomain|PUBLIC|VITE_|REACT_APP_|EXPO_/.test(around); // browser keys are public by design
    case 'jwt': try { const p = JSON.parse(Buffer.from(raw.split('.')[1], 'base64url').toString()); return p.role !== 'anon' && !(typeof p.exp === 'number' && p.exp * 1000 < Date.now()); } catch { return false; } // public, or run out
    case 'db_password': return !HERE.test(after) && !DOCS.test(after) && !/^(postgres|root|admin|password|pass|secret|example)\d{0,4}$/i.test(raw);
    case 'credit_card': return /card|visa|master|amex|payment|\bcvv|\bpan\b/i.test(around);
    case 'ssn': return /\bssn\b(?!-)|social.?security/i.test(around);
    case 'password_literal':
      raw = raw.replace(/^[A-Z][A-Z0-9_]*=/, ''); if (!raw || standIn(raw)) return false; // "DB_PASSWORD=…" written inside quotes: only what follows is a value
      if (/hash|sha\d|md5|digest|checksum|etag|commit|(^|_)id$|public|publishable/i.test(name)) return false;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) || /^(pk_|[a-z][\w+.-]*:|[#.]|--|[A-Z][a-z]+\+)/.test(raw) || /[\s>]/.test(raw)) return false; // an id, a public key, a reference, a selector, a shortcut
      return random(raw);
    default: return true;
  }
}

const MAX_SCAN = 200_000; // shortcut: only the first 200 KB of a field is scanned; raise if large pastes matter

export function detect(text: string): Finding[] {
  if (!text) return [];
  const s = text.length > MAX_SCAN ? text.slice(0, MAX_SCAN) : text;
  const out: Finding[] = [];
  const seen = new Map<string, Finding>(), taken: [number, number][] = []; // taken: where a value already has a better name
  for (const [type, re, ok] of RULES) {
    for (const m of matches(re, s)) {
      const raw = m[1] ?? m[0], at = m.index + m[0].lastIndexOf(raw), end = at + raw.length;
      if ((ok && !ok(raw)) || placeholder(type, m[0], raw)) continue;
      if (/^(bearer_token|password_literal|email)$/.test(type) && taken.some(([a, b]) => at < b && end > a)) continue; // the same value again, by its looks
      taken.push([at, end]);
      const name = named(s, at), sure = sureOf(type, raw, name ?? '', s.slice(Math.max(0, m.index - 160), end + 160), s.slice(end + 1, end + 120));
      const f = { type, masked: mask(raw, type), sure, name }, was = seen.get(type + f.masked);
      if (!was) { seen.set(type + f.masked, f); out.push(f); } else if (sure && !was.sure) { was.sure = true; was.name = name; }
    }
  }
  return out;
}

// What a value is assigned to: DB_PASSWORD in DB_PASSWORD=…, "apiKey" in { "apiKey": "…" }
const named = (s: string, at: number): string | null => /([A-Za-z_][\w-]{0,60})["']?\s*[:=]\s*["']?$/.exec(s.slice(Math.max(0, at - 80), at))?.[1] ?? null;

// Where the values behind a masked finding are in a text.
export function spots(text: string, type: string, masked: string): { raw: string; index: number }[] {
  const out: { raw: string; index: number }[] = [];
  for (const [t, re, ok] of RULES) {
    if (t !== type) continue;
    for (const m of text.matchAll(re)) {
      const raw = m[1] ?? m[0];
      if ((!ok || ok(raw)) && mask(raw, type) === masked) out.push({ raw, index: m.index + m[0].lastIndexOf(raw) });
    }
  }
  return out;
}

// The line a masked finding is on now, or null when it is no longer there.
export function locate(text: string, type: string, masked: string): number | null {
  const s = spots(text, type, masked)[0];
  return s ? text.slice(0, s.index).split('\n').length : null;
}

// Replace every detected value with its mask, for display.
export function redact(text: string | null | undefined): string {
  if (!text) return text ?? '';
  let s = text;
  for (const [type, re, ok] of RULES) {
    if (maybe(re, s)) s = s.replace(re, (whole: string, g1?: string) => {
      const raw = typeof g1 === 'string' ? g1 : whole;
      if (ok && !ok(raw)) return whole;
      return whole.replace(raw, () => mask(raw, type)); // a function, so `$&` in a password isn't special
    });
  }
  return s;
}

// Mask, then cut: cutting first can leave half a key that no longer matches a rule.
export function redactCut(text: string | null | undefined, n: number): string {
  return redact(text?.slice(0, n + 12_000)).slice(0, n);
}

export function isEnvFile(path: string): boolean {
  return /(^|[\\/])\.env(\.[\w-]+)?$/.test(path) && !/\.env\.(example|sample|template)$/.test(path);
}
