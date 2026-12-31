// The frame around every page: sidebar, search bar and theme; and the time range and agent, kept from page to page and
// shown (picks) on the pages they change.
import { esc, get, post, setAgents, agentOptions, META } from './ui.js';

export const RANGES = [['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['6m', 'Last 6 months'], ['all', 'All time']];
const saved = (() => { try { return JSON.parse(sessionStorage.getItem('kaution-filters') ?? '{}'); } catch { return {}; } })();
export const F = { range: RANGES.some(([k]) => k === saved.range) ? saved.range : '30d', agent: typeof saved.agent === 'string' ? saved.agent : '' };
const listeners = new Set();
export const onFilters = fn => listeners.add(fn);
const keep = (k, v) => { F[k] = v; try { sessionStorage.setItem('kaution-filters', JSON.stringify(F)); } catch { /* not kept */ } };
export function setFilter(k, v) {
  keep(k, v); draw(); listeners.forEach(fn => fn(k));
}
// the filters as a query string, plus any of the page's own
export const qs = (more = {}) => { const p = new URLSearchParams(); if (F.range) p.set('range', F.range); if (F.agent) p.set('agent', F.agent); for (const [k, v] of Object.entries(more)) if (v != null && v !== '') p.set(k, v); else p.delete(k); return p.toString(); };
export const rangeName = () => ({ today: 'today', '7d': 'in the last 7 days', '30d': 'in the last 30 days', '6m': 'in the last 6 months', all: 'all time' })[F.range];

const options = (k, also) => (k === 'range' ? RANGES : agentOptions(F.agent, 'All agents', Object.keys(also ?? {})).map(([id, n]) => [id, id && also ? `${n} (${also[id] ?? 0})` : n])).map(([id, n]) => `<option value="${esc(id)}" ${id === F[k] ? 'selected' : ''}>${esc(n)}</option>`).join('');
const draw = () => document.querySelectorAll('[data-f]').forEach(s => { s.innerHTML = options(s.dataset.f, JSON.parse(s.dataset.also ?? 'null')); });
// The filters, for the heading of a page they change. agent or range: false where that one does not apply.
// also: how many each agent has on this page, { id: n }, shown beside its name; an agent in it is offered even with no sessions.
export const picks = ({ agent = true, range = true, also = null } = {}) => `<div class="picks">${range ? `<select data-f="range" aria-label="Time range">${options('range')}</select>` : ''}${agent ? `<select data-f="agent" data-also="${esc(JSON.stringify(also))}" aria-label="Agent">${options('agent', also)}</select>` : ''}</div>`;

// The search bar: on the search page it searches as you type (live), anywhere else Enter opens that page.
let live = null;
export const setLive = fn => { live = fn; };

const theme = () => document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
function drawTheme() { const b = document.getElementById('theme'), t = theme(); b.textContent = t === 'dark' ? '☀ Light' : '☾ Dark'; b.setAttribute('aria-label', `Switch to the ${t === 'dark' ? 'light' : 'dark'} theme`); }
export const onTheme = fn => window.addEventListener('kaution-theme', fn);

export function startShell() {
  drawTheme();
  refreshAlerts();
  setInterval(() => { if (!document.hidden) refreshAlerts(); }, 60_000); // an alert found while a page stays open still shows
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAlerts(); });
  document.addEventListener('change', e => { const k = e.target.dataset?.f; if (k) setFilter(k, e.target.value); });
  document.addEventListener('click', opener);
  document.addEventListener('click', e => { const a = e.target.closest('a[data-agent]'); if (a) keep('agent', a.dataset.agent); }); // a link that opens a page filtered to one agent
  document.getElementById('theme').onclick = () => {
    const t = theme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('kaution-theme', t); } catch { /* this visit only */ }
    drawTheme(); window.dispatchEvent(new Event('kaution-theme'));
  };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { drawTheme(); window.dispatchEvent(new Event('kaution-theme')); });
  const $q = document.getElementById('top-q');
  $q.oninput = () => live?.($q.value);
  document.getElementById('top-search').onsubmit = e => { e.preventDefault(); const q = $q.value.trim(); if (live) live($q.value, true); else location.hash = '#/search' + (q ? '?q=' + encodeURIComponent(q) : ''); };
  const menu = document.getElementById('menu');
  // on a small screen the sidebar opens over the page, the menu button included: ✕, Escape, a link or a click beside it closes it
  const close = document.getElementById('menu-close'), isOpen = () => document.body.classList.contains('nav-open');
  const nav = open => { document.body.classList.toggle('nav-open', open); menu.setAttribute('aria-expanded', String(open)); };
  const shut = () => { nav(false); menu.focus({ preventScroll: true }); };
  menu.onclick = () => { nav(true); close.focus({ preventScroll: true }); };
  close.onclick = shut;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) shut(); });
  document.addEventListener('click', e => { // before the page sees it, so a click beside the sidebar only closes it
    if (!isOpen() || menu.contains(e.target)) return;
    if (!e.target.closest('.side')) { e.preventDefault(); e.stopPropagation(); shut(); } else if (e.target.closest('a')) nav(false);
  }, true);
}
// The agents to filter by, read again on every page change so a newly found one shows up. A filter left over from an
// agent that is not here is dropped, or it would hide everything.
export const refreshAgents = () => get('/api/home').then(h => {
  const before = JSON.stringify(META.agents), gone = () => F.agent && !META.agents.some(([id]) => id === F.agent) && !META.kit.includes(F.agent);
  setAgents(h.agents, h.kit);
  if (gone()) setFilter('agent', '');
  else if (JSON.stringify(META.agents) !== before) draw();
}).catch(() => {});
// The sidebar's red counts (what still needs you) and arrows (the last 7 days against the 7 before).
const WAITING = { triage: ['case to look at', 'cases to look at'], access: ['access not reviewed', 'accesses not reviewed'], sensitive: ['value to review', 'values to review'], posture: ['check to look at', 'checks to look at'], guardrails: ['key suggestion', 'key suggestions'] };
const than = v => `${v.pct > 0 ? 'Up' : 'Down'} ${Math.abs(v.pct)}% on the 7 days before`;
const MOVED = { usage: than, costs: than, evals: v => `Sessions done in one request: ${Math.round(v.now * 100)}% in the last 7 days, ${Math.round(v.before * 100)}% in the 7 before` };
// The name's "i" is the status light: green when safe, flipped to a red "!" when not. The server decides; until it has
// answered (or if it is too old to) the "i" has the colour of the other letters. The first answer shows without the flip.
function light(state) {
  const b = document.getElementById('brand'), was = b.dataset.state;
  if (!state || state === was) return;
  b.dataset.state = state;
  if (was) document.getElementById('brand-status').textContent = state === 'alert' ? 'Security alert' : state === 'reading' ? 'Still reading your logs' : 'Security status: safe';
  else requestAnimationFrame(() => requestAnimationFrame(() => b.classList.add('live')));
}
export function refreshAlerts() {
  get('/api/nav').then(n => {
    light(n.state); window.dispatchEvent(new CustomEvent('kaution-nav', { detail: n }));
    for (const [k, [one, many]] of Object.entries(WAITING)) { const el = document.getElementById('n-' + k), v = k === 'triage' ? (n.triage?.act ?? 0) + (n.triage?.check ?? 0) : n[k]; el.className = 'count' + (!v ? '' : k === 'triage' && !n.triage.act ? ' warm' : ' hot'); el.innerHTML = v ? `<span aria-hidden="true">${v > 999 ? '999+' : v}</span><span class="sr">, ${v} ${v === 1 ? one : many}</span>` : ''; el.title = v ? `${v} ${v === 1 ? one : many}` : ''; }
    for (const [k, tell] of Object.entries(MOVED)) { const el = document.getElementById('n-' + k), v = n[k]; el.className = 'trend' + (k === 'costs' ? ' spend' : '') + (v?.dir ? v.dir > 0 ? ' up' : ' down' : ''); el.innerHTML = v?.dir ? `<span aria-hidden="true">${v.dir > 0 ? '▲' : '▼'}</span><span class="sr">, ${tell(v)}</span>` : ''; el.title = v?.dir ? tell(v) : ''; }
  }).catch(() => {});
}
// A path was chosen: open it on this computer. Inside a row that folds, only the path reacts.
let hush;
function say(text, bad) {
  const t = document.getElementById('toast') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'toast' }));
  t.setAttribute('role', bad ? 'alert' : 'status'); t.className = bad ? 'on bad' : 'on'; t.textContent = text;
  clearTimeout(hush); hush = setTimeout(() => { t.className = ''; }, bad ? 7000 : 3500);
}
async function opener(e) {
  const b = e.target.closest('[data-open]'); if (!b) return;
  e.preventDefault();
  try { const r = await post('/api/open', { path: b.dataset.open }); say(r.how === 'folder' ? 'Folder opened.' : r.how === 'file' ? 'File opened in your text editor.' : 'Shown in its folder: this kind of file is not opened directly.'); }
  catch (err) { say(err.message === 'not found' ? 'Restart KAUTION to open files from here: it was started before an update.' : `Could not open it. ${err.message}`, true); }
}
// which sidebar entry is lit for this address
export function lightNav(h) {
  const path = h.split('?')[0], owner = /^\/[ps]\//.test(path) ? (path.startsWith('/s/') ? '/sessions' : '/projects') : path === '/search' ? '' : path.replace(/^(\/[\w-]+).*/, '$1');
  document.querySelectorAll('[data-nav]').forEach(x => x.dataset.nav === (owner || 'none') || (x.dataset.nav === '/' && path === '/') ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current'));
}
