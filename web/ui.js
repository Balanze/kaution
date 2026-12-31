// Shared helpers. Every transcript-derived string goes through esc().
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const num = n => n == null ? '—' : n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n));
export const bytes = b => {
  if (b == null) return '—';
  const a = Math.abs(b);
  return a >= 1 << 30 ? (b / (1 << 30)).toFixed(1) + ' GB' : a >= 1 << 20 ? (b / (1 << 20)).toFixed(1) + ' MB' : a >= 1024 ? Math.round(b / 1024) + ' KB' : b + ' B';
};
export const when = t => t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
export const clock = t => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export const day = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
export const dur = ms => {
  if (ms == null || Number.isNaN(ms)) return '—';
  const s = Math.round(ms / 1000), m = Math.round(s / 60), h = Math.floor(m / 60);
  return s < 60 ? s + 's' : m < 60 ? m + 'm' : h < 48 ? `${h}h ${m % 60}m` : Math.round(h / 24) + ' days';
};
export const short = (s, n = 80) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
export const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const file = p => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() || p;
// "~" for the home folder, on a Mac, Linux or Windows.
export const tilde = p => String(p ?? '').replace(/^\/Users\/[^/]+|^\/home\/[^/]+|^[A-Za-z]:[\\/]Users[\\/][^\\/]+/i, '~');
// A folder or file on this computer, as a button that opens it (shell.js). Text that is not a full path stays text.
export const isPath = p => typeof p === 'string' && /^(~[\\/]|\/(?!\/)|[A-Za-z]:[\\/])/.test(p) && !/[\n\r"]/.test(p);
export const pathLink = (p, text = tilde(p)) => isPath(p) ? `<button type="button" class="linkish path-link" data-open="${esc(p)}" title="Open ${esc(p)}">${esc(text)}</button>` : esc(text);
export const NAMES = { aws_key: 'AWS key', github_token: 'GitHub token', gitlab_token: 'GitLab token', anthropic_key: 'Anthropic key', openai_key: 'OpenAI key',
  slack_token: 'Slack token', google_key: 'Google key', stripe_key: 'Stripe key', npm_token: 'npm token', huggingface_token: 'Hugging Face token', sendgrid_key: 'SendGrid key', db_password: 'Database password', bearer_token: 'Access token', private_key: 'Private key', jwt: 'Login token (JWT)', password_literal: 'Password or secret', env_file: 'Secrets file (.env)',
  email: 'Email address', phone: 'Phone number', credit_card: 'Card number', ssn: 'Social security number', iban: 'Bank account (IBAN)' };

// A session its agent no longer has: what you see is KAUTION's copy
export const goneChip = s => s.gone ? '<span class="chip gone" title="The agent no longer has this session. You are seeing KAUTION’s copy.">Deleted</span>' : '';
export const chips = r => `<span class="chip ${esc(r.label_sens)}" title="${r.label_source === 'user' ? 'Set by you' : 'Detected automatically'}">${esc(r.label_sens)}</span>`
  + (r.label_priv && r.label_priv !== 'None' ? `<span class="chip ${esc(r.label_priv)}">${esc(r.label_priv)}</span>` : '');

export const AGENTS = { 'claude-code': 'Claude', codex: 'Codex', antigravity: 'Antigravity', copilot: 'Copilot', gemini: 'Gemini CLI', qwen: 'Qwen Code', 'cursor-agent': 'Cursor Agent', cursor: 'Cursor',
  kiro: 'Kiro', droid: 'Droid', 'command-code': 'Command Code', pi: 'Pi', omp: 'Oh My Pi', openclaw: 'OpenClaw', kimicode: 'Kimi Code', kimi: 'Kimi CLI', mux: 'Mux', amp: 'Amp',
  cline: 'Cline', roo: 'Roo Code', 'kilo-code': 'Kilo Code', 'ibm-bob': 'IBM Bob', 'cline-cli': 'Cline CLI', continue: 'Continue', zerostack: 'Zerostack', codewhale: 'CodeWhale', dsh: 'DeepSeek Harness',
  opencode: 'OpenCode', crush: 'Crush', goose: 'Goose', hermes: 'Hermes Agent', quickdesk: 'Quick Desktop', forge: 'Forge', zcode: 'ZCode', zed: 'Zed', devin: 'Devin CLI', openclaude: 'OpenClaude',
  grok: 'Grok Build', 'mistral-vibe': 'Mistral Vibe', codebuff: 'Codebuff', windsurf: 'Windsurf', 'amazon-q': 'Amazon Q', aider: 'Aider', warp: 'Warp' };
// A posture score's band: its colour class and its name. "Good" is also what the status light asks for.
export const band = score => score >= 80 ? ['good', 'Good'] : score >= 60 ? ['warning', 'Fair'] : score >= 40 ? ['serious', 'Weak'] : ['critical', 'Poor'];

// Rename: changes only the name KAUTION shows. current: the name shown now; recorded: what the agent called it.
export const renameButton = (kind, id, current, recorded) => `<button type="button" class="linkish" data-rename="${kind}" data-id="${esc(id)}" data-current="${esc(current)}" data-recorded="${esc(recorded ?? '')}">Rename</button>`;
// An agent with no entry above is named from its folder: "nova-agent" is Nova Agent (as newcomers.ts names it)
const titled = a => a.split('-').map(w => /^(ai|cli|ide|ui)$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
export const who = a => AGENTS[a] ?? (a ? titled(a) : 'Claude');
export const KINDS = { claude_md: 'Instructions', agents_md: 'Instructions', memory: 'Memory', hooks: 'Hooks and permissions', codex_hooks: 'Hooks', codex_config: 'Hooks, plugins and permissions', codex_memory: 'Memory', gemini_md: 'Instructions', copilot_md: 'Instructions', copilot_hooks: 'Hooks' };
export const readBy = r => r.kind === 'agents_md' ? (r.project_path === '*' ? 'Codex' : 'All but Claude') : /^codex/.test(r.kind) ? 'Codex' : /^gemini/.test(r.kind) ? 'Antigravity' : /^copilot/.test(r.kind) ? 'Copilot' : 'Claude';
export const noCpu = (a, via) => via === 'Cowork' ? 'Not measured for Cowork' : a === 'claude-code' ? 'KAUTION was not running' : a === 'codex' ? 'Needs KAUTION running and a single Codex session working' : a === 'copilot' ? 'Copilot runs inside VS Code or the GitHub Copilot app, so its share can’t be told apart' : `Not measured for ${who(a)}`;

// One colour per entity (agent, model, connector), the same on every page and under every filter: slots go in the
// order things were first seen in all-time data, past the eighth everything is grey, still under its own name.
const SLOTS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'], seen = {};
export function tint(kind, key) {
  if (key == null || key === 'other') return 'm0';
  const list = seen[kind] ??= [];
  if (!list.includes(key)) list.push(key);
  const i = list.indexOf(key);
  return i < SLOTS.length ? SLOTS[i] : 'm0';
}
export const learn = (kind, keys) => keys.forEach(k => tint(kind, k));
export const TINT = new Proxy({}, { get: (_, k) => typeof k === 'string' ? tint('agent', k) : undefined });

export const META = { device: 'computer', sens: [], priv: [], gaps: [], purposes: {}, agents: [], kit: [] };
// "Nothing found" is only true once every log is read: until then it says how far that is
export const soFar = done => META.first ? 'Nothing found so far. KAUTION is still reading your logs.' : done;
// What an agent filter offers: the agents found on this computer that have sessions, never the whole list of supported
// ones. One picked by the address stays in the list even if it is not here, so the filter always says what is applied.
export const setAgents = (found, kit = []) => { META.kit = kit; META.agents = found.filter(a => a.sessions).map(a => [a.id, a.name === a.id ? who(a.id) : a.name]); };
// also: ids a page lists as well, such as an agent with connectors but no sessions yet
export const agentOptions = (cur, all = 'All', also = []) => { const l = [...META.agents, ...also.filter(id => !META.agents.some(([k]) => k === id)).map(id => [id, who(id)])]; return [['', all], ...l, ...(cur && !l.some(([id]) => id === cur) ? [[cur, who(cur)]] : [])]; };
// What the labels do, said where they are set. Only Restricted keeps anything back.
function labelNote(scope, r) {
  const mine = r.label_source === 'user', shut = r.label_sens === 'Restricted';
  const first = scope === 'session'
    ? `<strong>Restricted</strong> keeps this session back: what was said in it is never shared through <a href="#/connector">Kaution MCP</a>.`
    : `<strong>Restricted</strong>, when you set it here, keeps back the whole project: nothing in it is shared through <a href="#/connector">Kaution MCP</a>.`;
  const now = scope === 'session' ? (r.closed ? 'You set the whole project to Restricted, so this session is kept back whatever its own label says.' : '')
    : shut && mine ? 'You set this project to Restricted, so all of its sessions are kept back.'
    : shut ? `This label comes from ${r.restricted ? count(r.restricted, 'Restricted session') : 'a Restricted session'} in it. Only ${r.restricted === 1 ? 'that session is' : 'those sessions are'} kept back. To keep back the whole project, leave Restricted chosen and select Save labels.` : '';
  return `${now ? `<p class="label-now">${now}</p>` : ''}<p class="note">${first} The other levels don’t stop sharing: they are for you to sort and filter by. Privacy says what kind of data was found, and doesn’t stop sharing either.</p>`;
}
export function labelEditor(scope, id, r) {
  const opt = (list, cur) => list.map(v => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
  return `${labelNote(scope, r)}<div class="filters" data-scope="${scope}" data-id="${esc(id)}">
    <label>Sensitivity <select class="l-sens">${opt(META.sens, r.label_sens)}</select></label>
    <label>Privacy <select class="l-priv">${opt(META.priv, r.label_priv)}</select></label>
    <button class="l-save">Save labels</button>
    ${r.label_source === 'user' ? '<button class="l-reset">Go back to automatic</button>' : '<span class="note">Set automatically</span>'}
  </div>`;
}

// The frame and the page often ask for the same thing at the same moment: one request answers both. Each gets its own
// copy. While a page is being drawn (quickly), what it was last told is used at once and asked again meanwhile.
const asking = new Map(), told = new Map(), KEEP = 600_000;
let drawing = null;
function ask(path) {
  if (!asking.has(path)) {
    const p = fetch(path).then(async r => [r.ok, await r.text()]).then(a => { if (a[0] && a[1].length < 2e6 && asking.get(path) === p) { told.delete(path); told.set(path, { text: a[1], at: Date.now() }); if (told.size > 60) told.delete(told.keys().next().value); } return a; })
      .finally(() => { if (asking.get(path) === p) asking.delete(path); });
    asking.set(path, p);
  }
  return asking.get(path);
}
export async function get(path) {
  const had = drawing && told.get(path), mine = drawing;
  if (had && Date.now() - had.at < KEEP) { mine.again.push(ask(path).then(([ok, text]) => { if (!ok || text !== had.text) mine.old = true; })); return JSON.parse(had.text); }
  const [ok, text] = await ask(path), j = JSON.parse(text);
  if (!ok) throw new Error(j.error);
  return j;
}
// Draws a page with what is known already. true: some of it has changed since, so it needs drawing once more
export async function quickly(draw) {
  const mine = drawing = { again: [], old: false };
  try { await draw(); } finally { if (drawing === mine) drawing = null; }
  await Promise.allSettled(mine.again); return mine.old;
}
// Asks for pages you may open next, one at a time, so they are there when you do
export async function ahead(paths) { for (const p of paths) { if (!told.has(p)) await ask(p).catch(() => {}); await new Promise(r => setTimeout(r, 60)); } }
export async function post(path, data) {
  asking.clear(); told.clear(); // what is asked after a change must not be answered from before it
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-kaution': '1' }, body: JSON.stringify(data ?? {}) });
  asking.clear(); told.clear();
  const j = await r.json(); if (!r.ok) throw new Error(j.error); return j;
}

export function split(parts, fmt, name = '') {
  const total = parts.reduce((a, p) => a + p[1], 0);
  if (!total) return '';
  return `<div class="split" aria-hidden="true">${parts.filter(p => p[1]).map(p => `<i class="${p[2]}" style="flex-grow:${p[1] / total}"></i>`).join('')}</div>
    <p class="note">${name ? name + ': ' : ''}${parts.map(p => `<span class="key"><i class="${p[2]}"></i>${p[0]} ${fmt(p[1])}</span>`).join(' ')}</p>`;
}

// Time, tokens, the computer and files, for a session or a whole project.
export const figures = (e, name, noCpu) => `<div class="figures">
  <div><h2>Time</h2><p class="big">${dur(e.working + e.waiting)}</p><p>working or waiting for you</p>${split([['Working', e.working, 'm1'], ['Waiting for you', e.waiting, 'm0']], dur)}</div>
  <div><h2>Tokens</h2><p class="big">${e.calls ? num(e.out + e.fresh + e.reread) : 'Not recorded'}</p><p>${e.calls ? `used by ${name} in ${count(e.calls, 'call')}` : 'The log holds no token counts'}</p>${split([['Written', e.out, 'm2'], ['Read for the first time', e.fresh, 'm1'], ['Re-read from cache', e.reread, 'm0']], num)}</div>
  <div><h2>Your ${META.device}</h2><p class="big">${e.cpu == null ? 'Not recorded' : dur(e.cpu * 1000)}</p><p>${e.cpu == null ? noCpu : `of CPU time, up to ${bytes(e.rss * 1024)} of memory`}</p></div>
  <div><h2>Files</h2><p class="big">${e.files}</p><p>${e.files === 1 ? 'file' : 'files'} changed, by edits or commands</p><p>${bytes(e.bytes)} of text written by edits</p><p class="note">${e.folder == null ? '' : `Project folder ${e.folder < 0 ? 'shrank' : 'grew'} by ${bytes(Math.abs(e.folder))} while recorded. `}Session logs use ${bytes(e.logBytes)} on your ${META.device}.</p></div>
</div>`;

// The current page, at the right of the bar: links to what it is inside, then its name highlighted.
export const here = parts => { document.getElementById('here').innerHTML = parts.length < 2 ? '' : parts.map(([name, href]) => href ? `<a href="${href}">${esc(name)}</a>` : `<strong title="${esc(name)}">${esc(name)}</strong>`).join(''); };

export const diffHtml = lines => `<pre class="diff">${lines.map(([op, l]) => op === '…' ? `<span class="skip">${count(l, 'unchanged line')}</span>`
  : `<span class="${op === '+' ? 'a' : op === '-' ? 'd' : 'c'}">${op} ${esc(l)}</span>`).join('')}</pre>`;

// The little Markdown Claude's replies use. Input is escaped first, so only these tags can appear.
// heads: headings stay headings, for a whole document
export function prose(text, heads = false) {
  const inline = s => s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1');
  const out = []; let code = null, list = null, table = null;
  const endTable = () => {
    if (!table) return;
    const [head, ...body] = table, row = (r, t) => `<tr>${r.map(c => `<${t}>${c}</${t}>`).join('')}</tr>`;
    out.push(`<div class="table"><table><thead>${row(head, 'th')}</thead><tbody>${body.map(r => row(r, 'td')).join('')}</tbody></table></div>`);
    table = null;
  };
  const endList = () => { if (list) { out.push(`<${list.tag}${list.from > 1 ? ` start="${list.from}"` : ''}>${list.li.map(x => `<li>${x}</li>`).join('')}</${list.tag}>`); list = null; } };
  for (const l of esc(text).split('\n')) {
    if (/^\s*```/.test(l)) { if (code) { out.push(`<pre>${code.join('\n')}</pre>`); code = null; } else { endList(); endTable(); code = []; } continue; }
    if (code) { code.push(l); continue; }
    const item = l.match(/^\s*(?:([-*])|(\d+)\.)\s+(.*)/);
    if (item) { endTable(); const tag = item[1] ? 'ul' : 'ol'; if (list?.tag !== tag) { endList(); list = { tag, li: [], from: Number(item[2]) }; } list.li.push(inline(item[3])); continue; }
    if (/^\s*\|/.test(l)) { endList(); if (!/^\s*\|[\s:|-]+\|?\s*$/.test(l)) (table ||= []).push(l.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()))); continue; }
    endList(); endTable();
    const head = l.match(/^(#+)\s+(.*)/);
    if (head) out.push(heads ? `<h4 class="lv${Math.min(head[1].length, 3)}">${inline(head[2])}</h4>` : `<p><strong>${inline(head[2])}</strong></p>`); else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  if (code) out.push(`<pre>${code.join('\n')}</pre>`);
  endList(); endTable();
  return out.join('');
}
