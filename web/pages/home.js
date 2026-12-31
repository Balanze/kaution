// Home: what every agent on this computer did in the chosen range, at a glance, and a box to ask about it.
import { esc, num, dur, count, day, short, who, get, here, META, file, band, soFar } from '../ui.js';
import { F, qs, rangeName, picks } from '../shell.js';
import { heatMonth, stacked, hbars, donut, glow, fit, tint, learn, setNames } from '../viz.js';
import { askBox } from './ask.js';
import { level } from '../review.js';

let month = null, split = 'agent';

export async function homePage($app) {
  document.title = 'KAUTION';
  here([]);
  const [home, nav, u, all, triage, models, mcp, skills, recent] = await Promise.all([get('/api/home'), get('/api/nav'), get('/api/usage?' + qs()), get('/api/usage?' + qs({ range: 'all' })),
    get('/api/triage'), get('/api/models?' + qs({ range: 'all' })), get('/api/mcp'), get('/api/skills'),
    get('/api/search?' + new URLSearchParams({ q: '', sort: 'newest', kind: 'sessions', limit: '8', ...(F.agent ? { agent: F.agent } : {}) }))]);
  const todo = triage.cases.filter(c => c.status === 'new');
  prime(home, models);
  const read = home.agents.filter(a => a.sessions), later = home.agents.filter(a => !a.read).length;
  const now = new Date(); month ??= [now.getFullYear(), now.getMonth()];
  const tiles = tilesOf(u, all);
  const projects = u.byProject.slice(0, 6).map(p => ({ key: p.key, name: home.projects.find(x => x.path === p.key)?.name || file(p.key), value: p.tokens, tip: count(p.sessions, 'session') }));
  $app.innerHTML = `<div class="home">
    <section class="light" id="light" aria-label="Security status">${BADGE}<div class="cards"></div></section>
    <div class="page-h"><div><h1>Overview</h1><p>${esc(cap(rangeName()))}${F.agent ? ` · ${esc(who(F.agent))}` : ''} · ${count(read.length, 'agent')} with sessions on this ${META.device}</p></div>${picks()}</div>
    <div class="grid">
      ${tiles.map((t, i) => `<section class="card w3 tile ${t.cls}"><h2><i></i>${t.name}</h2><p class="big">${t.value}${t.delta}</p><p class="note">${t.versus}</p><p class="note">${t.more}</p><div data-glow="${i}"></div></section>`).join('\n      ')}
    </div>
    <div class="grid">
      <section class="card w5"><h2>Calendar <span class="month-nav"><button type="button" data-m="-1" aria-label="Previous month">‹</button><span id="m-name"></span><button type="button" data-m="1" aria-label="Next month">›</button></span></h2><div id="cal"></div></section>
      <section class="card w7"><h2>Tokens per day <span class="seg" role="group" aria-label="Split by"><button type="button" data-split="agent" aria-pressed="${split === 'agent'}">Agents</button><button type="button" data-split="model" aria-pressed="${split === 'model'}">Models</button></span></h2><div id="daily"></div></section>
    </div>
    <section class="card ask" style="margin-bottom:16px"><h2>Ask about your agents <span class="note">Answered from the records on this ${META.device}; nothing is sent anywhere</span></h2><div id="ask"></div></section>
    <div class="grid">
      <section class="card w4"><h2>Agents <a href="#/agents">All ${home.agents.filter(a => a.sessions).length}</a></h2>${hbars(u.byAgent.slice(0, 8).map(a => ({ key: a.key, name: who(a.key), value: a.tokens, tip: count(a.sessions, 'session') })), { kind: 'agent', href: r => '#/agents/' + encodeURIComponent(r.key) })}
        ${later ? `<p class="note" style="margin-top:10px">${count(later, 'more agent')} found that KAUTION can't read yet.</p>` : ''}</section>
      <section class="card w4"><h2>Models <a href="#/models">All</a></h2>${donut(modelParts(u.byModel), { middle: num(u.total.tokens) })}</section>
      <section class="card w4"><h2>Top projects <a href="#/projects">All</a></h2>${hbars(projects, { href: r => '#/p/' + encodeURIComponent(r.key) })}</section>
    </div>
    <div class="grid">
      <section class="card w4"><h2>MCP connectors <a href="#/mcp">${count(mcp.length, 'connector')}</a></h2>${mcp.length ? `<ul class="mini">${mcp.slice().sort((a, b) => b.calls - a.calls).slice(0, 6).map(s => `<li><span>${esc(s.name)} <span class="note">${esc(who(s.agent))}</span></span><span class="note">${s.risk.length ? `<span class="status fail">${esc(s.risk[0])}</span>` : count(s.calls, 'call')}</span></li>`).join('')}</ul>` : '<p class="muted">No MCP connectors set up.</p>'}</section>
      <section class="card w4"><h2>Skill library <a href="#/skills">${count(skills.length, 'skill')}</a></h2>${skills.length ? `<ul class="mini">${skills.slice(0, 6).map(s => `<li><span>${esc(s.name)} <span class="note">${esc(s.source)}</span></span><span class="note">${s.uses ? count(s.uses, 'use') : 'not used'}</span></li>`).join('')}</ul>` : '<p class="muted">No skills installed.</p>'}</section>
      <section class="card w4"><h2>To look at <a href="#/triage">${todo.length ? count(todo.length, 'case') : 'Triage'}</a></h2>${todo.length ? `<ul class="mini">${todo.slice(0, 6).map(c => `<li><a href="#/triage?id=${encodeURIComponent(c.id)}">${esc(c.title)}</a>${level(c.level)}</li>`).join('')}</ul>` : `<p class="muted">${soFar('Nothing to look at.')}</p>`}</section>
    </div>
    <div class="grid">
      <section class="card w8"><h2>Recent sessions <a href="#/sessions">All</a></h2><ul class="mini">${recent.sessions.map(s => `<li><a href="#/s/${encodeURIComponent(s.id)}">${esc(short(s.title || s.snippet || 'Untitled session', 90))}</a><span class="note">${s.gone ? 'Deleted · ' : ''}${esc(who(s.agent))} · ${esc(s.projectName ?? '')} · ${day(s.started)}</span></li>`).join('') || '<li class="muted">No sessions yet.</li>'}</ul></section>
      <section class="card w4"><h2>Busiest days</h2>${hbars([...u.days].sort((a, b) => b.tokens - a.tokens).slice(0, 6).map(d => ({ key: d.day, name: new Date(d.day + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }), value: d.tokens, tip: count(d.sessions, 'session') })))}</section>
    </div></div>`;
  drawLight(nav);
  $app.querySelectorAll('[data-glow]').forEach(el => { const t = tiles[el.dataset.glow]; fit(el, w => glow(t.points, `${t.name}, ${t.points[0]?.tip} to ${t.points.at(-1)?.tip}`, w)); });

  const drawCal = () => {
    const [y, m] = month;
    document.getElementById('m-name').textContent = new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    document.getElementById('cal').innerHTML = heatMonth(all.days, y, m);
  };
  drawCal();
  $app.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { const d = new Date(month[0], month[1] + Number(b.dataset.m), 1); month = [d.getFullYear(), d.getMonth()]; drawCal(); });
  fit(document.getElementById('daily'), w => stacked(u.days, split, w, 220));
  $app.querySelectorAll('[data-split]').forEach(b => b.onclick = () => { split = b.dataset.split; homePage($app); });
  askBox(document.getElementById('ask'));
}

// ---------- The status light: the brand's mark on a glass disc, and the cards that decide it ----------
// Not changed by the filters, so it stands above them. Clear: teal, the "!" upside down as an "i". Reviews left: the same, and the ring fills as you
// review. Alert: red, the "!" upright, and rings spread from the disc for as long as it lasts, while the mark holds still. The badge stays on the page and only its state changes, so it can move from one to the next.
const stops = (...l) => l.map(([at, c]) => `<stop class="${c}" offset="${at}"/>`).join('');
const BADGE = `<div class="disc" id="badge"><svg viewBox="0 0 240 240" aria-hidden="true">
  <defs><clipPath id="kb-disc"><circle cx="120" cy="120" r="109"/></clipPath>
    <radialGradient id="kb-shade">${stops([.7, 'sh'], [1, 'sh o'])}</radialGradient>
    <radialGradient id="kb-a">${stops([0, 'ga'], [1, 'ga o'])}</radialGradient><radialGradient id="kb-b">${stops([0, 'gb'], [1, 'gb o'])}</radialGradient><radialGradient id="kb-c">${stops([0, 'gc'], [1, 'gc o'])}</radialGradient>
    <radialGradient id="kb-red" cx=".35" cy=".25" r=".9">${stops([0, 'r1'], [.55, 'r2'], [1, 'r3'])}</radialGradient>
    <linearGradient id="kb-gloss" x1="0" y1="0" x2="0" y2="1">${stops([0, 'gl'], [1, 'gl o'])}</linearGradient>
    <linearGradient id="kb-rim" x1="0" y1="0" x2="1" y2="1">${stops([0, 'm1'], [.45, 'm2'], [1, 'm3'])}</linearGradient>
    <linearGradient id="kb-sheen">${stops([0, 'gl o'], [.5, 'gl'], [1, 'gl o'])}</linearGradient></defs>
  <circle class="ripple" cx="120" cy="120" r="112"/><circle class="ripple b" cx="120" cy="120" r="112"/><circle cx="120" cy="130" r="126" fill="url(#kb-shade)"/>
  <g clip-path="url(#kb-disc)"><rect class="base" width="240" height="240"/>
    <circle class="blob" cx="70" cy="70" r="95" fill="url(#kb-a)"/><circle class="blob b" cx="180" cy="175" r="105" fill="url(#kb-b)"/><circle class="blob c" cx="85" cy="185" r="90" fill="url(#kb-c)"/>
    <rect class="red" width="240" height="240" fill="url(#kb-red)"/><path class="gloss" d="M11 11H229V84C180 112 78 104 11 142Z" fill="url(#kb-gloss)"/>
    <g class="sheen"><rect x="85" y="-20" width="70" height="280" fill="url(#kb-sheen)" transform="rotate(20 120 120)"/></g></g>
  <circle cx="120" cy="120" r="105.5" fill="none" stroke="url(#kb-rim)" stroke-width="3"/><circle class="track" cx="120" cy="120" r="112"/><circle class="ring" cx="120" cy="120" r="112" pathLength="100"/>
  <g transform="translate(75.7 54) scale(.275)"><path class="ex" d="M0 0H104L86 360H18ZM8 392H96V480H8Z"/><path class="lt" d="M128 178L322 0V124L195.6 240L322 356V480L128 302Z"/></g></svg><p></p></div>`;
function drawLight(n) {
  const el = document.getElementById('badge'), was = el.dataset.state;
  // a server from before the ring says nothing of what is done: a full ring then, rather than a made-up part of one
  const { left, done, triage, access } = n.reviews ?? { left: n.sensitive + n.access, done: null };
  const state = !n.state ? '' : n.state === 'reading' ? 'reading' : n.state !== 'safe' ? 'alert' : left ? 'reviews' : 'clear';
  el.dataset.state = state;
  if (was !== undefined && was !== state) el.classList.toggle('just-cleared', state === 'clear');
  el.style.setProperty('--progress', state === 'reviews' && done != null ? Math.floor(done / (done + left) * 100) : 100);
  const p = el.querySelector('p'), text = { '': 'Restart KAUTION to see the status', reading: 'Still reading', alert: 'Needs attention', reviews: triage == null ? `${num(left)} to review` : [triage && `${num(triage)} triage`, access && `${num(access)} access`].filter(Boolean).join(' · '), clear: 'All clear' }[state];
  if (p.textContent !== text) p.textContent = text;
  p.title = state === 'reviews' && done != null ? `${num(left)} to review. ${num(done)} of ${num(done + left)} reviewed` : '';
  // moves only after the first paint, so a page opened during an alert shows it at once
  if (was === undefined) requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('ready')));
  const box = el.nextElementSibling, next = cardsOf(n); if (box.innerHTML && next === lit) return;
  const at = [...box.children].indexOf(document.activeElement);
  box.innerHTML = lit = next; if (at >= 0) box.children[at].focus({ preventScroll: true });
}
function cardsOf(n) {
  const [tone, word] = n.score == null ? [] : band(n.score);
  // tone: hot when it is urgent, warm when it can wait, else fine. bar: what the number is made of, [how many, colour, name]; a server from before it says nothing of that
  const { sensitive: v, access: x } = n.split ?? {}, t = n.triage;
  const bar = parts => { const l = parts.filter(p => p[0]); return l.length ? `<span class="mix" role="img" aria-label="${l.map(p => `${num(p[0])} ${p[2]}`).join(', ')}" title="${l.map(p => `${num(p[0])} ${p[2]}`).join(', ')}">${l.map(p => `<i class="${p[1]}" style="flex:${p[0]}"></i>`).join('')}</span>` : ''; };
  const card = (href, name, value, tone, note, parts = []) => `<a class="card ${tone}" href="#/${href}"><h2>${name}</h2><p class="big">${value}</p>${bar(parts)}<p class="note">${note}</p></a>`;
  return [
      t ? card(!t.act && !t.check && t.known ? 'triage?tab=real' : 'triage', 'Triage', num(t.act + t.check), t.act || n.real ? 'hot' : t.check ? 'warm' : '', t.act || t.check || t.known ? [t.act && `${num(t.act)} to act on now`, t.check && `${num(t.check)} to check`, t.known && `${num(t.known)} acknowledged`].filter(Boolean).join(' · ') : soFar('Nothing needs you now'), [[t.act, 'r', 'act now'], [t.check, 'y', 'to check'], [t.known, '', 'acknowledged']]) : '',
      card('sensitive', 'Sensitive data', num(n.sensitive), !n.sensitive ? '' : !v || (v.act ?? v.secrets) ? 'hot' : 'warm', n.sensitive ? `to review${v?.secrets ? ` · ${count(v.secrets, 'secret')}` : ''}` : soFar('Nothing to review'), v && [[v.act ?? 0, 'r', 'act now'], [n.sensitive - (v.act ?? 0), 'y', 'to check']]),
      card('access', 'Access review', num(n.access), n.access ? 'warm' : '', n.access ? `to review${x?.done ? ` · ${num(x.done)} done` : ''}` : soFar('Nothing to review'), x && [[x.done, 'g', 'reviewed'], [n.access, '', 'to review']]),
      card('posture', 'Security posture', word ? `${n.score}<small> / 100</small>` : '—', !word || tone === 'good' ? '' : tone === 'warning' ? 'warm' : 'hot', n.first ? ['Shown once every log is read'] : [word, n.posture ? `${num(n.posture)} to check` : 'every check passed'].filter(Boolean).join(' · '), word && [[n.score, tone === 'good' ? 'g' : tone === 'warning' ? 'y' : 'r', 'points'], [100 - n.score, '', 'to gain']]),
    ].join('');
}
let lit = '';
window.addEventListener('kaution-nav', e => { if (document.getElementById('badge')) drawLight(e.detail); });

// colours: agents in the order Home lists them, models by all-time use; learnt once so filters never repaint
export function prime(home, models) {
  setNames(Object.fromEntries(home.agents.map(a => [a.id, a.name])));
  learn('agent', home.agents.filter(a => a.sessions).map(a => a.id));
  if (models) learn('model', models.map(m => m.model));
}
export const modelParts = list => {
  // every model is named, those past the eighth colour in grey; only a long tail of small ones is counted together
  const own = list.filter((m, i) => i < 10 || tint('model', m.key) !== 'm0'), rest = list.filter(m => !own.includes(m));
  return [...own.map(m => ({ name: m.key, value: m.tokens, cls: tint('model', m.key) })), ...(rest.length ? [{ name: count(rest.length, 'smaller model'), value: rest.reduce((s, m) => s + m.tokens, 0), cls: 'm0' }] : [])];
};
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- The tiles at the top: a number, how it moved against the time just before, and its line ----------
const DAY_MS = 86_400_000;
const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayName = k => new Date(k + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
// every day the line covers, idle ones included: the chosen range, or the last 14 days when that is only today
function daysShown(all) {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), d = now.getDate(), first = all.days[0]?.day;
  const from = { '7d': new Date(y, m, d - 6), '30d': new Date(y, m, d - 29), '6m': new Date(y, m - 5, 1), all: first ? new Date(first + 'T00:00') : now }[F.range];
  const start = !from || now - from < 6 * DAY_MS ? new Date(y, m, d - 13) : from, out = [];
  for (const x = new Date(start); x <= now; x.setDate(x.getDate() + 1)) out.push(key(x));
  return out;
}
// one point per day, or per week once days would be too thin to tell apart
function points(days, of, fmt) {
  if (days.length <= 62) return days.map(k => ({ value: of(k), tip: `${dayName(k)}: ${fmt(of(k))}` }));
  const out = [];
  for (let i = days.length % 7 || 7, a = 0; a < days.length; a = i, i += 7) { const v = days.slice(a, i).reduce((s, k) => s + of(k), 0); out.push({ value: v, tip: `Week from ${dayName(days[a])}: ${fmt(v)}` }); }
  return out;
}
function tilesOf(u, all) {
  const t = u.trend, old = META.first ? null : t?.previous /* older logs may not be read yet */, days = daysShown(all), by = new Map(all.days.map(d => [d.day, d])), work = all.trend?.workDays ?? {};
  const span = t?.compare === 1 ? 'yesterday by this time' : `previous ${t?.compare} days`;
  const versus = !t?.compare ? cap(rangeName()) : old ? `vs ${span}` : 'No earlier records to compare';
  // more tokens is neither good nor bad, so only the others turn green
  const delta = (now, was, plain) => {
    if (!was) return '';
    const p = Math.round((now - was) / was * 100);
    return ` <span class="delta ${p > 0 && !plain ? 'up' : ''}">${p > 0 ? '↑' : p < 0 ? '↓' : ''}${Math.abs(p)}%</span>`;
  };
  const week = k => { let n = 0; for (let i = 0; i < 7; i++) { const d = new Date(k + 'T12:00'); d.setDate(d.getDate() - i); if (by.has(key(d))) n++; } return n; };
  return [
    { name: 'Sessions', cls: 't1', value: num(u.total.sessions), delta: delta(u.total.sessions, old?.sessions), more: `in ${count(u.byProject.length, 'project')}`, points: points(days, k => by.get(k)?.sessions ?? 0, v => count(v, 'session')) },
    { name: 'Agent time', cls: 't2', value: t ? dur(t.working) : '—', delta: delta(t?.working, old?.working), more: t ? 'spent working, not waiting' : 'Restart KAUTION to see this', points: t ? points(days, k => work[k] ?? 0, dur) : [] },
    { name: 'Tokens', cls: 't3', value: num(u.total.tokens), delta: delta(u.total.tokens, old?.tokens, true), more: `${Math.round(u.total.cacheHit * 100)}% re-read from cache${u.total.estimated ? `; ${num(u.total.estimated)} estimated` : ''}`, points: points(days, k => by.get(k)?.tokens ?? 0, v => `${num(v)} tokens`) },
    { name: 'Active days', cls: 't4', value: u.activeDays, delta: delta(u.activeDays, old?.activeDays), more: `Streak ${count(all.streak, 'day')}, longest ${all.longest}`, points: days.map(k => ({ value: week(k), tip: `${dayName(k)}: active ${week(k)} of the last 7 days` })) },
  ].map(x => ({ ...x, versus }));
}
