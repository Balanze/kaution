// Triage: everything that needs a look, in one list, and one case at a time beside it: what happened, why, the exact step,
// whether it is still there, what to do, and your answer. Nothing here changes a file or an agent's settings.
import { esc, count, short, when, tilde, pathLink, who, get, post, diffHtml, here, META, soFar } from '../ui.js';
import { refreshAlerts } from '../shell.js';
import { masked } from '../sensitive.js';
import { VERDICT, LABEL_NOTE, level } from '../review.js';
import { suggestion } from './access.js';
import { openPanel } from '../panel.js';
import { where, toSession } from './where.js';
import { dataType, listOf, needs, status, toTriage } from './found.js';

const TABS = { new: 'New', real: 'Acknowledged', ignored: 'Ignored', false: 'False alarms', fixed: 'Fixed', noted: 'Noted' };
const tabOf = c => c.status === 'closed' ? c.verdict : c.status, DONE = /^(ignored|false|fixed)$/; // a closed case is under the answer that closed it
// What two of the lists can be narrowed to
const ENDS = { false: [['auto', 'Marked by KAUTION', c => c.auto], ['you', 'Marked by you', c => !c.auto]], noted: [['muted', 'Muted', c => c.muted]] };
const EMPTY = { new: 'Nothing needs you. What was only noted is in its own tab.', real: 'Nothing is acknowledged and still open.', ignored: 'Nothing is ignored.', false: 'Nothing was marked as a false alarm.', fixed: 'Nothing was marked as fixed yet.', noted: 'Nothing was noted.' };
const GROUPS = { act: ['Act now', 'Likely real, and it left, spread or did damage'], check: ['Check', 'Likely real, with no sign it went anywhere'], noted: ['Noted', ''] };
let all = null, read = 0, msg = ''; // the list, kept while you move between cases
const lines = t => String(t ?? '').split('\n').map(l => /^[+-]/.test(l) ? [l[0], l.slice(1)] : [' ', l]);
const option = (v, n, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(n)}</option>`;
const time = t => t ? new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : 'No time';
const KIND = { prompt: 'You asked', mode: 'Permission setting', memory_update: 'Instructions changed' };
// What a step did, in one line: its target, or the command or path inside what it was given
function gist(s) {
  if (s.kind === 'prompt') return s.detail ?? '';
  if (s.target) return s.target;
  try { const d = JSON.parse(s.detail), a = d.arguments ?? d; return a.command ?? a.cmd ?? a.path ?? a.file_path ?? a.url ?? s.detail; } catch { return s.detail ?? ''; }
}

const HEAD = `<div class="page-h"><div><h1>Triage</h1><p>Everything that needs a look: alerts, sensitive data and security posture. The same problem found in several ways is one case. “Act now” is likely real, and it left, spread or did damage. Answering changes only KAUTION, never your files or an agent.</p></div></div>`;
const tabs = cur => `<nav class="tabs" aria-label="Status">${Object.entries(TABS).map(([k, n]) => `<a href="${esc('#/triage?tab=' + k)}" ${k === cur ? 'aria-current="page"' : ''}>${n} <span class="n">${all.cases.filter(c => tabOf(c) === k).length}</span></a>`).join('')}</nav>`;

// Where a link to the Alerts page of before leads: a tab of it, or one alert
const WAS = { new: 'tab=new', real: 'tab=real', false: 'tab=false', ignored: 'tab=ignored', fixed: 'tab=fixed', muted: 'tab=noted&end=muted', noted: 'tab=noted' };
export async function fromAlerts(q) {
  const id = q.get('id'), a = id ? (await get('/api/alerts')).alerts.find(x => x.id === id) : null;
  location.replace('#/triage' + (a?.case ? '?id=' + a.case : WAS[q.get('state')] ? '?' + WAS[q.get('state')] : ''));
}

export async function triagePage($app, q) {
  document.title = 'Triage | KAUTION';
  const at = q.get('step');
  if (at && !q.get('id')) { const s = await get('/api/step?id=' + encodeURIComponent(at)); if (!s.case) return alone($app, s); q.set('id', s.case); }
  if (q.get('from') && q.get('id')) return along($app, q);
  if (!all || Date.now() - read > 20_000 || !document.getElementById('triage')) { all = await get('/api/triage'); read = Date.now(); const n = document.getElementById('n-triage')?.firstElementChild?.textContent ?? '0', t = all.counts.act + all.counts.check; if (n !== (t > 999 ? '999+' : String(t))) refreshAlerts(); }
  const f = { source: q.get('source') ?? '', agent: q.get('agent') ?? '', project: q.get('project') ?? '', end: q.get('end') ?? '' }, id = q.get('id'), known = all.cases.find(c => c.id === id);
  const asks = q.get('tab') === 'closed' ? DONE.test(q.get('end')) ? q.get('end') : 'ignored' : q.get('tab'); // Closed was one tab before
  if (DONE.test(f.end)) f.end = '';
  const tab = TABS[asks] ? asks : known ? tabOf(known) : 'new';
  const group = c => DONE.test(tab) ? '' : c.level, order = Object.keys(GROUPS); // in the order they are shown, so the first and the next one are too
  const list = all.cases.filter(c => tabOf(c) === tab && (!f.source || c.sources.includes(f.source)) && (!f.agent || c.agent === f.agent) && (!f.project || c.projects.some(p => p.path === f.project)) && (!f.end || !ENDS[tab] || ENDS[tab].find(([k]) => k === f.end)?.[2](c))).sort((a, b) => order.indexOf(group(a)) - order.indexOf(group(b)));
  const cur = id ?? list[0]?.id, to = more => '#/triage?' + new URLSearchParams(Object.entries({ tab, ...f, ...more }).filter(([, v]) => v));
  here(id ? [['Triage', '#/triage'], ['Case']] : [['Triage']]);
  const agents = [...new Set(all.cases.map(c => c.agent).filter(Boolean))], projects = [...new Map(all.cases.flatMap(c => c.projects).map(p => [p.path, p.name]))];
  const row = c => `<li><a class="t-row" href="${esc(to({ id: c.id }))}" ${c.id === cur ? 'aria-current="true"' : ''}><strong>${esc(c.title)}</strong><span class="t-what">${esc(short(tilde(c.detail), 90))}</span>
      <span class="note">${[c.back && 'Came back', tab === 'false' && c.auto && 'Marked by KAUTION', c.projects.map(p => p.name).slice(0, 2).join(', ') + (c.projects.length > 2 ? ` and ${c.projects.length - 2} more` : ''), c.agent && who(c.agent), c.there && 'still there'].filter(Boolean).map(esc).join(' · ')}</span></a></li>`;
  const by = Object.groupBy(list, group);
  $app.innerHTML = `${HEAD}
    <p class="sr" role="status" id="t-msg"></p>
    ${tabs(tab)}
    <div class="triage ${id ? 'open' : ''}" id="triage">
      <div class="t-list"><div class="t-filters">
          <select data-f3="source" aria-label="Found by">${option('', 'Found anywhere', f.source)}${['Alerts', 'Sensitive data', 'Security posture'].map(s => option(s, s, f.source)).join('')}</select>
          ${agents.length > 1 ? `<select data-f3="agent" aria-label="Agent">${option('', 'Every agent', f.agent)}${agents.map(a => option(a, who(a), f.agent)).join('')}</select>` : ''}
          ${projects.length > 1 ? `<select data-f3="project" aria-label="Project">${option('', 'Every project', f.project)}${projects.map(([p, n]) => option(p, n, f.project)).join('')}</select>` : ''}
          ${ENDS[tab] ? `<select data-f3="end" aria-label="${tab === 'false' ? 'Marked by' : 'Why it is noted'}">${option('', tab === 'false' ? 'Marked by anyone' : 'Noted and muted', f.end)}${ENDS[tab].map(([k, n]) => option(k, n, f.end)).join('')}</select>` : ''}</div>
        ${list.length ? Object.keys(by).length ? ['', ...Object.keys(GROUPS)].filter(k => by[k]?.length).map(k => `${k ? `<h2 class="t-g l-${k}" title="${esc(GROUPS[k][1])}">${GROUPS[k][0]} <span class="n">${by[k].length}</span></h2>` : ''}<ul>${by[k].slice(0, 200).map(row).join('')}</ul>${by[k].length > 200 ? '<p class="note pad">The first 200 are shown. Use the filters to see others.</p>' : ''}`).join('') : '' : `<p class="empty">${Object.values(f).some(Boolean) ? 'No case fits these filters.' : tab === 'new' ? soFar(EMPTY.new) : EMPTY[tab]}</p>`}</div>
      <div class="t-case" id="t-case">${cur ? '<p class="note">Loading…</p>' : ''}</div></div>`;
  $app.querySelectorAll('[data-f3]').forEach(s => { s.onchange = () => { location.hash = '#/triage?' + new URLSearchParams(Object.entries({ tab, ...f, [s.dataset.f3]: s.value }).filter(([, v]) => v)); }; });
  if (msg) { const m = msg; msg = ''; if (!cur) $app.querySelector('.tabs [aria-current]').focus({ preventScroll: true }); setTimeout(() => { const el = document.getElementById('t-msg'); if (el) el.textContent = m; }, 50); }
  if (!cur) return;
  await one($app, cur, at, { to, go: () => { const i = list.findIndex(x => x.id === cur), left = list.filter(x => x.id !== cur); return to({ id: left[Math.min(Math.max(i, 0), left.length - 1)]?.id }); }, back: true, asked: !!id });
}

// ---------- One list, from another page ----------
// Its cases in order, each at the step it came from, then back to the row you left
async function along($app, q) {
  const from = q.get('from'), id = q.get('id'), l = await listOf(from), at = l.items.findIndex(x => x.case === id), todo = l.items.filter(x => needs(x) || x.case === id || x.verdict !== 'new'), pos = todo.findIndex(x => x.case === id);
  const to = more => '#/triage?' + new URLSearchParams(Object.entries({ from, id, ...more }).filter(([, v]) => v)), back = `${l.back}?item=${encodeURIComponent(id)}`;
  // the next one that needs an answer: after this one, else from the top
  const next = () => { const rest = [...l.items.slice(at + 1), ...l.items.slice(0, Math.max(at, 0))].find(needs); return rest ? toTriage(rest, from) : back; };
  const more = l.items.filter(x => needs(x) && x.case !== id).length;
  here([['Triage', '#/triage'], ['Review']]);
  $app.innerHTML = `<div class="page-h"><div><h1>Triage</h1></div></div><p class="sr" role="status" id="t-msg"></p>
    <div class="t-from"><a class="go" href="${esc(back)}">Back to ${esc(l.place)}</a><span class="note">${pos >= 0 ? `${pos + 1} of ${todo.length} in ` : ''}${esc(short(l.title, 80))}</span><a href="#/triage">Open all of Triage</a></div>
    <div class="triage open" id="triage-from"><div class="t-list"><h2 class="t-g">From ${esc(l.place)} <span class="n">${todo.length}</span></h2><ul>${todo.slice(0, 200).map(x => `<li><a class="t-row" href="${esc(toTriage(x, from))}" ${x.case === id ? 'aria-current="true"' : ''}><strong>${esc(x.name)}</strong><span class="t-what">${esc(x.what)}</span><span>${status(x)}</span></a></li>`).join('')}</ul></div>
      <div class="t-case" id="t-case"><p class="note">Loading…</p></div></div>`;
  if (msg) { const m = msg; msg = ''; setTimeout(() => { const el = document.getElementById('t-msg'); if (el) el.textContent = m; }, 50); }
  await one($app, id, q.get('step'), { to, go: next, after: more ? `Then opens the next one: ${more} left to review.` : `Then takes you back to ${l.place}.`, asked: true });
}
async function one($app, id, at, ctx) {
  let c; try { c = await get('/api/case?' + new URLSearchParams({ id, ...(at ? { at } : {}) })); } catch (e) { const el = document.getElementById('t-case'); if (el) el.innerHTML = `<p class="empty">${esc(e.message)} <a href="#/triage">Back to the list</a></p>`; return; }
  const box = document.getElementById('t-case'); if (box) draw(box, c, ctx);
}

// ---------- The step ----------
const outcome = s => s.refused ? 'Refused: it did not run' : s.kind === 'prompt' || s.kind === 'mode' || s.kind === 'file' ? '' : s.failed == null ? 'How it ended is not recorded' : s.failed ? 'It failed' : 'It ran';
export function evidence(e) {
  if (!e) return '<p class="muted">Not recorded. The log this came from is gone, so there is no step to show.</p>';
  const line = (s, hit) => `<li class="${hit ? 'hit' : ''}"><span class="note">${esc(time(s.ts))}</span><span>${esc(KIND[s.kind] ?? s.tool ?? 'Step')}${s.sub ? ' <span class="note">by a helper agent</span>' : ''}</span><div>${hit ? `<pre>${esc(gist(s) || 'Not recorded')}</pre>${[outcome(s), s.kind === 'tool' && 'what it printed is not kept by KAUTION'].filter(Boolean).length ? `<p class="note">${esc([outcome(s), s.kind === 'tool' && 'what it printed is not kept by KAUTION'].filter(Boolean).join('; '))}</p>` : ''}${e.diff ? diffHtml(lines(e.diff)) : ''}` : `<code>${esc(short(gist(s).replace(/\s+/g, ' '), 160))}</code>`}</div></li>`;
  return `<ol class="t-steps">${e.before.map(s => line(s)).join('')}${line(e.step, true)}${e.after.map(s => line(s)).join('')}</ol>
    <p class="note"><a href="${toSession(e.session.id, e.session.chapter, e.step.id)}">Show this step in the session</a></p>`;
}
export const why = e => e?.step.kind === 'prompt' ? '' : `<section><h3>What you had asked for</h3>${e?.ask?.text ? `<blockquote>${esc(short(e.ask.text, 600))}</blockquote>` : '<p class="muted">Not recorded.</p>'}</section>`;

// A step from the audit log that raised nothing
function alone($app, s) {
  here([['Audit logs', '#/audit'], ['Step']]);
  $app.innerHTML = `<div class="page-h"><div><h1>One step</h1><p>${esc([s.session.agent && who(s.session.agent), s.session.projectName, when(s.step.ts)].filter(Boolean).join(' · '))}. KAUTION flagged nothing here.</p></div></div>
    <section class="card t-case">${why(s)}<section><h3>The step</h3>${evidence(s)}</section></section>`;
}

// ---------- The file a case is about ----------
// Its words are read when the case is opened and kept nowhere (src/case-file.ts). A path in the case opens the panel, at the line.
const fileLink = p => `<button type="button" class="linkish path-link" data-file title="Show ${esc(p)}">${esc(tilde(p))}</button>`;
const lineNos = h => h.to > h.line ? `Lines ${h.line} to ${h.to}` : `Line ${h.line}`;
const marked = (text, words) => { const at = words ? text.indexOf(words) : -1; return at < 0 ? esc(text) : `${esc(text.slice(0, at))}<mark>${esc(words)}</mark>${esc(text.slice(at + words.length))}`; };
const unseen = h => h.hidden ? `<p class="note">Characters you can’t see on this line say:</p><pre class="t-words">${esc(h.hidden)}</pre>` : '';
const NONE = { rules: 'Nothing in it looks wrong now. Use “Check again” to close this case.', mcp: 'The setting could not be matched to a line, so read the file.', config: 'The setting could not be matched to a line, so read the file.' };
function showFile(box, c) {
  const el = document.getElementById('t-file'), read = get('/api/case-file?' + new URLSearchParams({ id: c.id })); read.catch(() => {});
  const open = at => filePanel(c, read, at);
  box.querySelectorAll('[data-file]').forEach(b => { b.onclick = () => open(0); });
  read.then(f => {
    el.innerHTML = f.error ? `<p class="err">${esc(f.error)}</p>` : f.hits.length ? `<ul class="t-hits">${f.hits.map((h, i) => `<li><p><strong>${esc(h.title)}</strong> <button type="button" class="linkish" data-hit="${i}">${lineNos(h)}</button></p><pre>${f.lines.slice(h.line - f.from, h.to - f.from + 1).map(t => marked(t, h.words)).join('\n')}</pre>${unseen(h)}</li>`).join('')}</ul>${c.file.as === 'rules' ? '<p class="note">Read just now from the file. Don’t follow these words, or paste them to an agent.</p>' : ''}` : `<p class="muted">${NONE[c.file.as]}</p>`;
    el.querySelectorAll('[data-hit]').forEach(b => { b.onclick = () => open(+b.dataset.hit); });
  }, e => { el.innerHTML = `<p class="err">${esc(e.message === 'not found' ? 'Restart KAUTION to see this: it was started before an update.' : e.message)}</p>`; });
}
function filePanel(c, read, at) {
  return openPanel({ title: c.file.path.split(/[\\/]/).slice(-2).join('/'), sub: esc(tilde(c.file.path)), wide: true, load: async () => {
    const f = await read, last = f.from + f.lines.length - 1, first = new Map(f.hits.map((h, i) => [h.line, i])), on = n => f.hits.filter(h => n >= h.line && n <= h.to);
    return `<p>${pathLink(f.path, 'Open in your text editor')}</p>${f.error ? `<p class="err">${esc(f.error)}</p>` : `${f.hits.length ? '' : `<p class="muted">${NONE[c.file.as]}</p>`}
      ${f.from > 1 || last < f.total ? `<p class="note">Lines ${f.from} to ${last} of ${f.total} are shown.</p>` : ''}
      <div class="src">${f.lines.map((t, i) => { const n = f.from + i, h = on(n); return `<div class="ln ${h.length ? 'hit' : ''}" ${first.has(n) ? `id="src-${first.get(n)}" tabindex="-1"` : ''}><span class="no">${n}</span><code>${marked(t, h.find(x => x.words && t.includes(x.words))?.words) || ' '}</code>${h.filter(x => x.line === n).map(x => `<div class="ln-why"><strong>${esc(x.title)}</strong>${unseen(x)}</div>`).join('')}</div>`; }).join('')}</div>`}`;
  }, ready: $in => { const x = $in.querySelector('#src-' + at); if (x) { x.scrollIntoView({ block: 'center' }); x.focus({ preventScroll: true }); } } });
}

// ---------- One case ----------
function draw(box, c, ctx) {
  const { to, go, asked, after, back } = ctx;
  const v = c.value, n = c.now, name = v?.names.find(x => x.length > 4) ?? c.outside?.flag, open = c.status === 'new' || c.status === 'noted';
  const b = (verdict, text, main) => `<button type="button" data-say="${verdict}" ${main ? 'class="primary"' : ''}>${text}</button>`;
  const done = n.state !== 'there' && n.state !== 'unknown';
  const times = [c.steps > 1 ? `${count(c.steps, 'time')}${c.sessions > 1 ? ` in ${count(c.sessions, 'session')}` : ''}` : '', c.first && c.last && when(c.first) !== when(c.last) ? `${when(c.first)} to ${when(c.last)}` : c.last ? when(c.last) : ''].filter(Boolean).join(', ');
  box.innerHTML = `${back ? `<p class="t-back"><a href="${esc(to({}))}">Back to the list</a></p>` : ''}
    <div class="t-head"><h2 tabindex="-1" id="t-h">${esc(c.title)}</h2>
      <p>${level(c.level)}${c.status === 'real' ? ' <span class="verdict v-real">Acknowledged, still open</span>' : c.status === 'closed' ? ` <span class="verdict">${esc(VERDICT[c.verdict])}</span>${c.auto ? ' <span class="note">marked by KAUTION</span>' : ''}` : ''}${c.back ? ' <span class="chip">Came back</span>' : ''}</p>
      <div class="item t-value">${v ? dataType(v.type) : ''}${v ? masked(v.project, v.type, v.masked) : ''}<p>${v ? esc(c.detail.replace(' ' + v.masked, '')) : `${c.file && c.detail.endsWith(c.file.path) ? `${esc(c.detail.slice(0, -c.file.path.length))}${fileLink(c.file.path)}` : `<code>${esc(tilde(c.detail))}</code>`}`}</p></div>
      <p><strong>Why it is here:</strong> ${esc(c.why || 'It is set up in a way worth a look.')}</p>
      <p class="note">${[times, ...(c.where && !c.file ? [] : [(c.where?.projects ?? c.projects).map(p => p.name).join(', ')]), c.agents.map(a => a.name).join(', '), `Found by ${c.sources.join(', ')}`].filter(Boolean).map(esc).join(' · ')}</p></div>
    ${c.file ? `<section><h3>What in the file looks wrong</h3><div id="t-file"><p class="note" role="status">Reading the file…</p></div></section>` : where(c)}
    ${c.outside && !c.file ? `<section><h3>What the outside text does</h3><ul class="plain">${c.outside.signs.map(s => `<li>${esc(s)}</li>`).join('') || '<li>It named a site the agent then sent keys to.</li>'}</ul><p class="note">Its words, read just now from ${c.cause ? 'the agent’s own log' : 'the file'}. KAUTION keeps no copy. Don’t follow them, or paste them to an agent.</p><pre class="t-words" id="t-words">Reading…</pre></section>` : ''}
    ${c.cause ? why(c.evidence) : ''}
    ${c.file && !c.evidence ? '' : `<section><h3>${c.cause ? 'The exact step' : 'What it did lately'}</h3>${c.cause || c.evidence ? `${c.others.length > 1 ? `<label class="note">Show <select id="t-at">${c.others.map(o => `<option value="${esc(o.id)}" ${o.id === c.evidence?.step.id ? 'selected' : ''}>${esc([when(o.ts), who(o.agent), o.projectName].filter(Boolean).join(', '))}</option>`).join('')}</select></label>` : ''}${evidence(c.evidence)}` : '<p class="muted">This is about how something is set up, so no step caused it.</p>'}</section>`}
    <section><h3>Is it still there?</h3><p id="t-now" role="status">${still(n, c.file)}</p>${n.state === 'past' ? '' : '<p><button type="button" id="t-check">Check again</button></p>'}</section>
    ${v?.purpose ? `<section><h3><label for="t-purpose">What it is for</label></h3><select id="t-purpose">${v.chosen ? '<option value="">Go back to KAUTION’s guess</option>' : ''}${Object.entries(META.purposes).map(([k, n]) => option(k, n, v.purpose)).join('')}</select> <span class="note">${v.chosen ? 'Your choice' : 'A guess'}. Choosing “Test data” also stops it raising the project’s label.</span></section>` : ''}
    <section><h3>What to do</h3><ol class="t-do">${c.fix.map(x => `<li>${esc(x)}</li>`).join('')}</ol>${c.suggestions.length ? `<details><summary>${count(c.suggestions.length, 'setting')} that would stop this next time</summary><ul class="suggs">${c.suggestions.map(s => suggestion(s, c)).join('')}</ul></details>` : ''}</section>
    <section class="t-answer"><h3>Your answer</h3>
      ${open || c.status === 'real' ? `<label for="t-note" class="note">Note, if you want one</label><textarea id="t-note" rows="2" maxlength="2000"></textarea>${open && name ? `<label class="t-un"><input type="checkbox" id="t-un"> With “False alarm”, also stop flagging <code>${esc(name)}</code> in this project</label>` : ''}` : ''}
      <div class="t-acts">${open ? (done && n.state !== 'past' ? b('fixed', 'Mark fixed', true) + b('real', 'Acknowledge') : b('real', 'Acknowledge', true)) + b('ignored', 'Ignore') + b('false', 'False alarm') + (n.state === 'past' ? b('fixed', 'Mark fixed') : '') : c.status === 'real' ? b('fixed', 'Mark fixed', true) + b('ignored', 'Ignore') + b('', 'Undo') : c.auto ? b('real', 'Acknowledge') : b('', 'Undo')}</div>
      ${after && (open || c.status === 'real') ? `<p class="note">${esc(after)}</p>` : ''}${c.auto ? '<p class="note">KAUTION closed this one, because nothing real is written there. It opens again by itself if a real key takes its place. If it is wrong, acknowledge it.</p>' : ''}<ul class="note t-means"><li><strong>Acknowledge:</strong> you have seen it, and it stays open until it is fixed.</li><li><strong>Ignore:</strong> it is real, but you accept it.</li><li><strong>False alarm:</strong> it was wrong to flag it.${v ? ` ${LABEL_NOTE}` : ''}</li></ul>${c.rule === 'instructions' ? '<p class="note">Your answer also counts for the same change in <a href="#/access?kind=steer">Access review</a>.</p>' : ''}<p class="err" id="t-err" role="alert" hidden></p></section>
    ${c.history.length ? `<section><h3>History</h3><ul class="mini">${c.history.map(h => `<li><span>${esc(h.verdict ? VERDICT[h.verdict] ?? h.verdict : 'Answer taken back')}${h.note ? `: ${esc(h.note)}` : ''}</span><span class="note">${esc(when(h.at))}</span></li>`).join('')}</ul></section>` : ''}`;
  if (c.file) showFile(box, c);
  if (c.outside && !c.file) { const el = document.getElementById('t-words'), none = 'Not recorded. The agent’s log is gone, or doesn’t hold what this step gave back.'; get('/api/outside?' + new URLSearchParams({ step: c.outside.step ?? '' })).then(r => { el.textContent = r.text ?? none; }, () => { el.textContent = none; }); }
  const err = document.getElementById('t-err'), fail = e => { err.hidden = false; err.textContent = e.message; };
  if (asked) { document.getElementById('t-h').focus({ preventScroll: true }); const b = box.querySelector('.t-back'); if (!b || getComputedStyle(b).display !== 'none') scrollTo(0, 0); }
  document.getElementById('t-at')?.addEventListener('change', e => { location.hash = to({ id: c.id, step: e.target.value }); });
  const use = document.getElementById('t-purpose');
  if (use) use.onchange = async () => { try { for (const project of v.projects) await post('/api/purpose', { project: project || null, type: v.type, masked: v.masked, purpose: use.value }); all = null; refreshAlerts(); msg = 'Purpose saved.'; visit(to({ id: c.id, step: c.evidence?.step.id })); } catch (e) { fail(e); } };
  const chk = document.getElementById('t-check');
  if (chk) chk.onclick = async () => {
    chk.disabled = true; chk.textContent = 'Checking…';
    try { const r = await post('/api/recheck', { id: c.id }); all = null; if (r.closed) { document.getElementById('t-now').textContent = r.now.text; refreshAlerts(); chk.remove(); return; }
      const note = document.getElementById('t-note')?.value ?? ''; draw(box, { ...c, now: r.now }, { ...ctx, asked: false }); const box2 = document.getElementById('t-note'); if (box2) box2.value = note;
      document.getElementById('t-now').innerHTML = `${still(r.now, c.file)} <span class="note">Checked just now</span>`; document.getElementById('t-check')?.focus({ preventScroll: true }); }
    catch (e) { fail(e); chk.disabled = false; chk.textContent = 'Check again'; }
  };
  box.querySelectorAll('[data-say]').forEach(x => { x.onclick = async () => {
    const say = x.dataset.say, un = say === 'false' && document.getElementById('t-un')?.checked, acts = box.querySelectorAll('[data-say]'); err.hidden = true; acts.forEach(y => { y.disabled = true; });
    try { await post('/api/answer', { id: c.id, verdict: say, note: document.getElementById('t-note')?.value ?? '' }); if (un) for (const p of c.projects) await post('/api/unflag', { project: p.path, name, on: true }); }
    catch (e) { acts.forEach(y => { y.disabled = false; }); fail(e); x.focus(); return; }
    all = null; refreshAlerts(); msg = `${c.title}: ${say ? VERDICT[say] : 'answer taken back'}.`;
    visit(go());
  }; });
}
// The same address again still draws the page anew
const visit = to => { if (location.hash === to) dispatchEvent(new HashChangeEvent('hashchange', { oldURL: location.href, newURL: location.href })); else location.hash = to; };
const still = (n, f) => `${n.state === 'gone' ? '<span class="status pass">Gone</span> ' : n.state === 'there' ? '<span class="status fail">Still there</span> ' : ''}${esc(n.text)}${n.path ? `: ${f?.path === n.path ? fileLink(n.path) : pathLink(n.path)}${n.line ? `, line ${n.line}` : ''}` : ''}`;
