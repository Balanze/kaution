// KAUTION dashboard: routing and the project pages.
import { esc, num, file, when, day, short, count, chips, goneChip, quickly, ahead, labelEditor, figures, TINT, META, agentOptions, KINDS, readBy, noCpu, pathLink, who, get, post, diffHtml, here, renameButton } from './ui.js';
import { searchPage } from './search.js';
import { METRICS, bar, overTime, tips } from './charts.js';
import { sensitivePage } from './sensitive.js';
import { lineDiff } from './diff.js';
import { session, forget } from './session.js';
import { qs, startShell, lightNav, onFilters, refreshAgents, refreshAlerts, setLive } from './shell.js';
import { homePage as overview } from './pages/home.js';
import { agentsPage, modelsPage, mcpPage, skillsPage } from './pages/inventory.js';
import { PAGES } from './pages/watch.js';
import { accessPage } from './pages/access.js';
import { triagePage, fromAlerts } from './pages/triage.js';
import { rulesPage } from './pages/rules.js';
import { connectorPage } from './pages/connector.js';
import { memorySection, guideOf, guideSection } from './pages/memory.js';

const $app = document.getElementById('app');
let by = 'time'; // what the bars compare; kept while you move between pages

const none = t => `<span class="muted">${t}</span>`;
const names = list => list.map(who).join(', ').replace(/, ([^,]*)$/, ' and $1') || 'The agent';
const look = n => n ? `<span class="badge">${count(n, 'sensitive item')}</span>` : '';
const pickMetric = () => `<div class="measure"><div class="seg" role="group" aria-label="Compare by">${Object.entries(METRICS).map(([k, m]) => `<button data-by="${k}" aria-pressed="${k === by}">${m.name}</button>`).join('')}</div><span class="note">${METRICS[by].note}</span></div>`;
const onMetric = redraw => document.querySelectorAll('[data-by]').forEach(b => { b.onclick = () => { by = b.dataset.by; redraw(); document.querySelector(`[data-by="${by}"]`).focus(); }; });
const measure = (e, max) => `${bar(METRICS[by].of(e), max)}<span class="v">${METRICS[by].of(e) == null ? 'Not recorded' : METRICS[by].fmt(METRICS[by].of(e))}</span>`;
const most = list => Math.max(0, ...list.map(x => METRICS[by].of(x.effort) ?? 0));
const option = (v, n, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(n)}</option>`;
const selects = f => `<label>Label <select id="f-label">${option('', 'All', f.label)}${[...META.sens, ...META.priv.slice(1)].map(v => option(v, v, f.label)).join('')}</select></label>
  <label>Agent <select id="f-agent">${agentOptions(f.agent).map(([k, n]) => option(k, n, f.agent)).join('')}</select></label>`;
const matches = (f, r, agents) => (!f.label || r.label_sens === f.label || r.label_priv === f.label) && (!f.agent || agents.includes(f.agent));

// ---------- Every project ----------
async function projects(agent = '') {
  document.title = 'Projects | KAUTION';
  here([['Projects']]);
  const all = await get('/api/projects'), rows = all.filter(r => r.sessions), idle = all.filter(r => !r.sessions), f = { label: '', agent };
  const draw = () => {
    const shown = rows.filter(r => matches(f, r, r.agents)), max = most(shown);
    $app.innerHTML = `<section class="lead glass"><h1>Projects</h1>
      <p class="intro">${count(rows.reduce((a, r) => a + r.sessions, 0), 'session')} in ${count(rows.length, 'project')}.</p>
      <div class="filters">${selects(f)}</div>${pickMetric()}</section>
      <ul class="rows solid">${shown.map(r => `<li><a class="row" href="#/p/${encodeURIComponent(r.path)}">
        <span class="main"><strong>${esc(r.name || file(r.path))}</strong> <span class="note">${esc(names(r.agents))}, ${count(r.sessions, 'session')}, last used ${day(r.last)}</span>
          <span class="line">${r.goal ? `Began with: ${esc(short(r.goal, 170))}` : none('No typed request.')}</span>
          ${r.result ? `<span class="line note">Latest result: ${esc(short(r.result, 170))}</span>` : ''}</span>
        <span class="marks">${look(r.look)}${r.open ? `<span class="chip" title="Sessions where the agent could act without asking you">Prompts off in ${count(r.open, 'session')}</span>` : ''}${chips(r)}</span>${measure(r.effort, max)}</a></li>`).join('') || '<li class="pad muted">No projects match.</li>'}</ul>
      ${idle.length ? `<details class="solid"><summary>${count(idle.length, 'project')} where nothing was asked</summary><ul class="plain pad">${idle.map(r => `<li>${pathLink(r.path)}</li>`).join('')}</ul></details>` : ''}`;
    for (const k of ['label', 'agent']) document.getElementById('f-' + k).onchange = e => { f[k] = e.target.value; draw(); document.getElementById('f-' + k).focus(); };
    onMetric(draw);
  };
  draw();
}
const gaps = () => META.gaps.length ? `<p class="note">Some activity may be missing. KAUTION could not fully read: ${META.gaps.map(g => `${esc(g.type)} (${esc(who(g.agent))})`).join('; ')}.</p>` : '';

// ---------- Project ----------
async function project(path, tab = 'sessions', item) {
  const [p, memory] = await Promise.all([get('/api/project?path=' + encodeURIComponent(path)), get('/api/memory?path=' + encodeURIComponent(path)).catch(() => null)]); // null: a server from before it
  const guide = guideOf(memory), base = '#/p/' + encodeURIComponent(path), name = p.name || file(path);
  const tabs = { sessions: ['', `Sessions (${p.sessions})`], sensitive: ['/sensitive', `Sensitive data${p.look ? ` (${p.look})` : ''}`], context: ['/context', 'Instructions, memory, hooks and permissions'] };
  document.title = `${name} | KAUTION`;
  here([['Projects', '#/projects'], [name]]);
  $app.innerHTML = `
    <section class="lead glass"><h1>${esc(name)}</h1><p class="note">${pathLink(path)}${p.renamed ? ` · Your name for it; recorded as “${esc(p.original || file(path))}”` : ''} ${renameButton('project', path, name, p.renamed ? p.original || file(path) : '')}</p>
      <div class="want"><div><h2>How it began</h2><p>${esc(p.goal) || none('No typed request yet.')}</p></div>
        <div><h2>Latest result</h2><p>${esc(p.result) || none('No closing message yet.')}</p></div></div>
      ${guideSection(memory, guide)}</section>
    ${p.sessions ? `<section class="glass effort" aria-label="Effort">${figures(p.effort, names(p.agents), p.agents.length === 1 ? noCpu(p.agents[0]) : 'Nothing was recorded for these sessions')}<div id="over"></div></section>` : ''}
    <nav class="seg views" aria-label="Project">${Object.entries(tabs).map(([k, [u, n]]) => `<a href="${base}${u}" ${k === tab ? 'aria-current="page"' : ''}>${n}</a>`).join('')}</nav>
    <div id="tab"></div>
    <p class="note">Agents you connect ${p.sharing ? 'can' : 'can’t'} read this project${p.closed ? ', because you set it to Restricted' : ''}. <a href="#/connector">Kaution MCP</a></p>
    <details class="solid"><summary>Labels ${chips(p)}</summary><div class="pad">${labelEditor('project', path, p)}</div></details>`;
  const openNotes = new Set(), $tab = document.getElementById('tab'), f = { label: '', agent: '', from: '', to: '' };
  const all = document.getElementById('guide-all'), box = document.getElementById('guide-text');
  if (all) { all.hidden = box.scrollHeight <= box.clientHeight + 4; box.classList.toggle('more', !all.hidden); // short enough to be seen whole: no button
    all.onclick = () => { const open = box.classList.toggle('open'); all.textContent = open ? 'Show less' : 'Show all'; all.setAttribute('aria-expanded', open); }; }

  const sessions = () => {
    const at = v => Date.parse(v + 'T00:00'), from = at(f.from), to = at(f.to); // local midnight
    const next = new Date(to); next.setDate(next.getDate() + 1);
    const shown = p.list.filter(s => matches(f, s, [s.agent]) && (isNaN(from) || s.ended >= from) && (isNaN(to) || s.started < +next)), max = most(shown);
    $tab.innerHTML = `<div class="filters glass bar-row">${selects(f)}<label>From <input type="date" id="f-from" value="${f.from}"></label><label>To <input type="date" id="f-to" value="${f.to}"></label></div>
      ${memorySection(memory, f.agent, openNotes, base + '/context', guide)}
      <ul class="rows solid">${shown.map(s => `<li><a class="row" href="#/s/${encodeURIComponent(s.id)}">
        <span class="main"><strong>${esc(s.title || short(s.goal, 80) || 'Untitled session')}</strong> <span class="note">${esc(who(s.agent))}, ${when(s.started)}</span>
          ${s.result ? `<span class="line">${esc(short(s.result, 200))}</span>` : ''}</span>
        <span class="marks">${goneChip(s)}${look(s.look)}${s.label_sens === 'Internal' ? '' : chips(s)}</span>${measure(s.effort, max)}</a></li>`).join('') || '<li class="pad muted">No sessions match.</li>'}
      ${p.empty ? `<li class="pad note">${count(p.empty, 'session')} opened and closed without a request ${p.empty === 1 ? 'is' : 'are'} not listed.</li>` : ''}</ul>`;
    $tab.querySelectorAll('details[data-note]').forEach(d => { d.ontoggle = () => openNotes[d.open ? 'add' : 'delete'](d.dataset.note); });
    for (const k of Object.keys(f)) document.getElementById('f-' + k).onchange = e => { f[k] = e.target.value; sessions(); document.getElementById('f-' + k).focus(); };
  };
  const over = () => {
    const $o = document.getElementById('over'); if (!$o) return;
    $o.innerHTML = `${pickMetric()}<div id="chart"></div>`;
    const $c = document.getElementById('chart'); $c.innerHTML = overTime(p.days, by, $c.clientWidth);
    onMetric(() => { over(); if (tab === 'sessions') sessions(); });
  };
  over();
  const $o = document.getElementById('over');
  if ($o) { let w = $o.clientWidth; new ResizeObserver((_, o) => { if (!$o.isConnected) return o.disconnect(); if ($o.clientWidth !== w) { w = $o.clientWidth; over(); } }).observe($o); }
  if (tab === 'context') await contextTab($tab, path); else if (tab === 'sensitive') await sensitivePage($tab, path, item); else sessions();
}

// ---------- Sensitive data: the whole Mac ----------
async function allSensitive(item) {
  document.title = 'Sensitive data | KAUTION';
  here([['Sensitive data']]);
  $app.innerHTML = '<div id="found"></div>';
  await sensitivePage(document.getElementById('found'), null, item);
}

async function contextTab($tab, path) {
  const rows = await get('/api/context?project=' + encodeURIComponent(path));
  if (!rows.length) { $tab.innerHTML = '<p class="muted">No instructions, memory, hooks or permission rules found for this project yet.</p>'; return; }
  const byPath = {};
  for (const r of rows) (byPath[r.path] ||= []).push(r);
  $tab.innerHTML = Object.entries(byPath).map(([p, vs]) => {
    const latest = vs[vs.length - 1];
    return `<details><summary><span class="chip">${esc(readBy(latest))}</span> ${esc(KINDS[latest.kind] ?? latest.kind)} <strong>${pathLink(p)}</strong>
        <span class="note">${count(vs.length, 'version')}, last ${when(latest.ts)}</span></summary><div>
      ${vs.slice().reverse().map((v, k, arr) => {
        const prev = arr[k + 1];
        return `<h2>${when(v.ts)} ${v.changed_by_session ? `<span class="note">changed in <a href="#/s/${encodeURIComponent(v.changed_by_session)}">a session</a></span>` : latest.kind === 'codex_memory' ? '' : '<span class="note">changed outside a recorded session</span>'}</h2>
          ${latest.kind === 'codex_memory' && v.hash !== 'deleted' ? '<p class="note">The file was written at this time. Codex keeps its memory in a private database, so KAUTION does not open it.</p>' : prev ? diffHtml(lineDiff(prev.content, v.content).filter(([op]) => op !== ' ')) : `${v.content == null ? '<p class="note">This file was deleted.</p>' : `<pre>${esc(v.content)}</pre>`}`}`;
      }).join('')}</div></details>`;
  }).join('');
}

// ---------- events + routing ----------
// Rename a project or session, in KAUTION only: the heading turns into a box with Save, Cancel and, once renamed, the recorded name back.
function renameForm(btn) {
  const lead = btn.closest('section'), h1 = lead.querySelector('h1'), { rename: kind, id, current, recorded } = btn.dataset;
  const form = document.createElement('form');
  form.className = 'rename';
  form.innerHTML = `<label>New name for this ${kind} <input name="n" maxlength="120" required value="${esc(current)}"></label>
    <button type="submit">Save</button><button type="button" data-x="cancel">Cancel</button>${recorded ? `<button type="button" data-x="reset">Use “${esc(short(recorded, 40))}” again</button>` : ''}
    <p class="note">Changes the name only in KAUTION. Your agents, their history and your files are not changed.</p><p class="err" hidden></p>`;
  h1.replaceWith(form); btn.hidden = true;
  const input = form.querySelector('input'); input.focus(); input.select();
  const save = async name => {
    try { await post('/api/rename', { kind, id, name }); forget(); await route(); }
    catch (err) { const p = form.querySelector('.err'); p.hidden = false; p.textContent = err.message; }
  };
  form.onsubmit = ev => { ev.preventDefault(); save(input.value); };
  form.onclick = ev => { const x = ev.target.dataset?.x; if (x === 'cancel') { form.replaceWith(h1); btn.hidden = false; btn.focus(); } else if (x === 'reset') save(''); };
  form.onkeydown = ev => { if (ev.key === 'Escape') { form.replaceWith(h1); btn.hidden = false; btn.focus(); } };
}

document.addEventListener('click', async e => {
  const rn = e.target.closest('[data-rename]');
  if (rn) return renameForm(rn);
  const c = e.target.closest('[data-copy]');
  if (c) { await navigator.clipboard.writeText(document.getElementById(c.dataset.copy).textContent); c.textContent = 'Copied'; return; }
  const box = e.target.closest('[data-scope]');
  if (!box) return;
  const body = { scope: box.dataset.scope, id: box.dataset.id };
  if (e.target.classList.contains('l-save')) Object.assign(body, { sens: box.querySelector('.l-sens').value, priv: box.querySelector('.l-priv').value });
  else if (!e.target.classList.contains('l-reset')) return;
  try { await post('/api/label', body); forget(); await route(); } catch (err) { alert(err.message); }
});
// A page you have seen is shown at once, then drawn again if something changed, unless you have started to use it
let turn = 0, used = 0;
for (const e of ['pointerdown', 'keydown', 'input']) document.addEventListener(e, () => { used++; }, true);
async function route() {
  const mine = ++turn, at = used; let drawn; const shown = new Promise(r => { drawn = r; });
  quickly(() => draw().finally(drawn)).then(old => { if (old && mine === turn && at === used) return draw(); });
  await shown;
}
async function draw() {
  const h = location.hash.slice(1) || '/';
  if (!h.startsWith('/')) return; // a link to a place on this page
  lightNav(h); setLive(null);
  try {
    let m;
    if ((m = h.match(/^\/s\/([^/?]+)(?:\/(\w+))?(?:\/(\d+))?(?:\?(.*))?$/))) await session($app, decodeURIComponent(m[1]), m[2], +m[3], new URLSearchParams(m[4] ?? ''));
    else if ((m = h.match(/^\/p\/([^/?]+)(?:\/(context|sensitive))?(?:\?(.*))?$/))) await project(decodeURIComponent(m[1]), m[2], new URLSearchParams(m[3] ?? '').get('item'));
    else if ((m = h.match(/^\/search(?:\?(.*))?$/))) await searchPage($app, new URLSearchParams(m[1] ?? ''));
    else if ((m = h.match(/^\/sensitive(?:\?(.*))?$/))) await allSensitive(new URLSearchParams(m[1] ?? '').get('item'));
    else if ((m = h.match(/^\/projects(?:\/([\w-]+))?$/))) await projects(m[1]);
    else if ((m = h.match(/^\/agents(?:\/([\w-]+))?$/))) await agentsPage($app, m[1]);
    else if (h === '/models') await modelsPage($app);
    else if ((m = h.match(/^\/mcp(?:\?(.*))?$/))) await mcpPage($app, new URLSearchParams(m[1] ?? '').get('name'));
    else if ((m = h.match(/^\/skills(?:\?(.*))?$/))) await skillsPage($app, new URLSearchParams(m[1] ?? '').get('name'));
    else if (h === '/sessions') await searchPage($app, new URLSearchParams({ kind: 'sessions', sort: 'newest' }));
    else if (h === '/connector') await connectorPage($app);
    else if (/^\/(share|connect)(\?|$)/.test(h)) return location.replace('#/connector'); // where it was before
    else if ((m = h.match(/^\/(audit|evals|usage|costs|posture|guardrails)(?:\?(.*))?$/))) await PAGES[m[1]]($app, new URLSearchParams(m[2] ?? ''));
    else if (h === '/rules') await rulesPage($app);
    else if ((m = h.match(/^\/alerts(?:\?(.*))?$/))) return fromAlerts(new URLSearchParams(m[1] ?? '')); // part of Triage now
    else if ((m = h.match(/^\/triage(?:\?(.*))?$/))) await triagePage($app, new URLSearchParams(m[1] ?? ''));
    else if ((m = h.match(/^\/access(?:\?(.*))?$/))) await accessPage($app, new URLSearchParams(m[1] ?? ''));
    else await overview($app);
  } catch (e) { $app.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
const page = u => new URL(u).hash.replace(/\/(chapters|timeline|compare)(\/\d+)?(\?.*)?$|(?<=\/p\/[^/]+)\/(context|sensitive)(\?.*)?$|(?<=#\/(triage|sensitive|posture|s\/[^/]+))\?.*$/, ''); // switching views keeps your place
window.addEventListener('hashchange', async e => { document.getElementById('top-q').value = ''; refreshAgents(); refreshAlerts(); await route(); if (page(e.oldURL) !== page(e.newURL) && !/chapters\/\d+(\?|$)|[?&]item=/.test(e.newURL)) scrollTo(0, 0); });
// "/" searches from any page, unless you are typing somewhere
document.addEventListener('keydown', e => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  document.getElementById('top-q').focus();
});
tips();
startShell();
let ready = false;
// the page is drawn again, so the filter you just used gets its focus back
onFilters(async k => { if (!ready) return; await route(); document.querySelector(`[data-f="${k}"]`)?.focus({ preventScroll: true }); });

const meta = () => get('/api/meta').then(m => Object.assign(META, m));
Promise.all([meta(), refreshAgents()]).then(async () => {
  ready = true; await route();
  // Opened before what is new was read: say so, and show it once it is there
  if (META.reading) {
    const el = document.getElementById('reading'); let shown = META.changed, at = used;
    // The first reading ever, or one an update asks for: how far it is, the newest first. What each round found is shown as it comes, unless you are using the page
    const tell = () => { const p = META.progress, t = !META.first ? 'Reading new activity…' : `First reading: ${p ? `${num(p.read)}${p.round ? ` of ${num(p.total)}` : ''} logs` : 'your logs'}, newest first. Totals still grow, and a search can miss what is not read yet.`; if (el.textContent !== t) el.textContent = t; };
    setTimeout(() => el.setAttribute('aria-live', 'off'), 1500); // read out once, not at every log
    for (tell(); META.reading; tell()) {
      await new Promise(r => setTimeout(r, 700)); await meta().catch(() => {});
      if (META.first && META.changed !== shown && META.reading) { shown = META.changed; refreshAgents(); refreshAlerts(); if (at === used) await route(); at = used; }
    }
    el.removeAttribute('aria-live');
    el.textContent = ''; at = used; refreshAgents(); refreshAlerts(); if (at === used) await route();
  }
  ahead(['/api/triage', '/api/sensitive', '/api/posture', '/api/guardrails', '/api/evals?' + qs(), '/api/mcp', '/api/skills', '/api/projects']);
});
