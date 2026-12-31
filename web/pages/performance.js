// Performance: whether the work held up (its last test, lines still in the files, files done again, your rating), then how
// smoothly it went. Overview shows it over time and by agent; Compare puts agents, models or projects side by side.
import { esc, num, count, day, who, get, here, tilde, META } from '../ui.js';
import { qs, rangeName, picks } from '../shell.js';
import { sortable, fit } from '../viz.js';
import { TESTS, results, resultsClick, timeline } from './results.js';
import { RESTART } from '../review.js';
import { speedBox, setup, telemetryClick } from './telemetry.js';

const pct = v => v == null ? '—' : v > 0 && v < 0.01 ? '<1%' : Math.round(v * 100) + '%';
const ago = ms => ms == null ? '—' : ms < 60_000 ? Math.round(ms / 1000) + 's' : ms < 3_600_000 ? Math.round(ms / 60_000) + 'm' : (ms / 3_600_000).toFixed(1) + 'h';
export const secs = ms => ms == null ? '—' : ms < 9950 ? (ms / 1000).toFixed(1) + ' s' : Math.round(ms / 1000) + ' s';
const proj = p => p ? tilde(p).split(/[\\/]/).pop() : 'No project';
const share = (a, b) => b ? a / b : null;
const FEW = 3; // a share of fewer than this many is shown, not compared

// Every measure in one place: its name, what it means, its value and what that is out of, and which way is better.
// spread: how far from the average counts as a clear difference
const MEASURES = [
  { key: 'tests', name: 'Passed last test', about: 'Sessions whose last test or build after their last change passed', of: x => { const t = x.tests, n = t.passed + t.failed; return { v: share(t.passed, n), n, base: `${t.passed} of ${n}` }; }, fmt: pct, max: 1, spread: 0.2 },
  { key: 'lines', name: 'Lines still there', about: 'Lines of code written at least a day ago that are still in the files now', of: x => ({ v: share(x.lines.kept, x.lines.added), n: x.lines.sessions, base: `${num(x.lines.added)} lines` }), fmt: pct, max: 1, spread: 0.2 },
  { key: 'files', name: 'Files redone', low: true, about: 'Files where a later request replaced a quarter or more of the lines within a day', of: x => ({ v: share(x.files.redone, x.files.all), n: x.files.all, base: `${x.files.redone} of ${x.files.all}` }), fmt: pct, max: 0.5, spread: 0.1 },
  { key: 'rated', name: 'You rated good', about: 'Of the sessions you rated on their own page', of: x => ({ v: share(x.rated.good, x.rated.all), n: x.rated.all, base: `${x.rated.good} of ${x.rated.all}` }), fmt: pct, max: 1, spread: 0.3 },
  { key: 'speed', name: 'First response', low: true, sent: true, about: 'Typical wait until the first part of an answer arrives', of: x => ({ v: x.speed?.typical ?? null, n: x.speed?.calls ?? 0, base: count(x.speed?.calls ?? 0, 'call') }), fmt: secs, max: null, spread: 1000 },
  { key: 'service', name: 'API problems', low: true, sent: true, about: 'Calls to the model that ended in an error or a refusal', of: x => ({ v: share((x.service?.errors ?? 0) + (x.service?.refused ?? 0), x.service?.calls ?? 0), n: x.service?.calls ?? 0, base: `${(x.service?.errors ?? 0) + (x.service?.refused ?? 0)} of ${num(x.service?.calls ?? 0)}` }), fmt: pct, max: 0.1, spread: 0.02 },
];

function figure(m, all) {
  const { v, n, base } = m.of(all), bad = v != null && n >= FEW && (m.low ? v > 0.25 : v < 0.6);
  const what = { tests: `${base} with a result`, lines: `of ${base} written`, files: `${base} files, lower is better`, rated: `${base} rated` }[m.key];
  const none = { tests: 'No test or build result yet', lines: 'Counted a day after a change', files: 'No code changed', rated: 'Rate a session on its page' }[m.key];
  return `<section class="card fig${bad ? ' hot' : ''}" data-tip="${esc(m.about)}" tabindex="0"><h2>${m.name}</h2><p class="big">${m.fmt(v)}</p>
    <div class="meter" aria-hidden="true"><i style="width:${v ? Math.max(1, v * 100) : 0}%"></i></div><p class="note">${n ? what : none}</p></section>`;
}

function overview(e) {
  const a = e.all, agents = e.byAgent.filter(x => TESTS.some(([k]) => x.tests[k]));
  return `<div class="figs">${MEASURES.filter(m => !m.sent).map(m => figure(m, a)).join('')}</div>
    <div class="grid">
      ${results(e)}
      <section class="card w6"><h2>By agent</h2>${agents.length ? `<ul class="ends">${agents.map(x => { const p = MEASURES[0].of(x); return `<li><span class="n">${esc(who(x.key))}</span><span class="st">${TESTS.map(([k, n, c]) => x.tests[k] ? `<i class="${c}" style="flex:${x.tests[k]}" data-tip="${esc(`${who(x.key)}: ${n} ${x.tests[k]}`)}">${x.tests[k]}</i>` : '').join('')}</span><span class="v">${p.n >= FEW ? pct(p.v) : p.n ? p.base : '—'}</span></li>`; }).join('')}</ul><p class="note">At the right, the share that passed, of those with a result.</p>` : '<p class="muted">Nothing in this range.</p>'}</section>
      <section class="card w6"><h2>Wait for the first response</h2>${speedBox(e, secs)}</section>
      <section class="card"><h2>How smoothly it went</h2><dl class="row-facts">${[['Done in one request', pct(a.oneShot)], ['Steps failed', pct(a.failRate)], ['Retries', num(a.retries)], ['You declined', num(a.declined)], ['File changes', num(a.changes)]].map(([n, v]) => `<div><dt>${n}</dt><dd>${v}</dd></div>`).join('')}</dl></section>
    </div>`;
}

const GROUPS = [['agent', 'Agents', 'byAgent', 'Agent'], ['model', 'Models', 'byModel', 'Model'], ['project', 'Projects', 'byProject', 'Project']];
const called = (g, k) => g === 'agent' ? who(k) : g === 'project' ? proj(k === 'unknown' ? null : k) : k === 'unknown' ? 'Not recorded' : k;
const tone = (m, x, avg) => { const { v, n } = m.of(x); if (v == null || n < FEW || avg == null) return 'none'; const d = (v - avg) / m.spread * (m.low ? -1 : 1); return d > 0.75 ? 'good2' : d > 0.2 ? 'good1' : d < -0.75 ? 'bad2' : d < -0.2 ? 'bad1' : 'same'; };
const SAYS = { good2: 'much better than average', good1: 'better than average', same: 'about average', bad1: 'weaker than average', bad2: 'much weaker than average', none: 'not compared' };
function compare(e, g, pick) {
  const [, , list, title] = GROUPS.find(x => x[0] === g), rows = e[list].slice(0, 12), ms = MEASURES.filter(m => !m.sent || e.telemetry?.last), avg = new Map(ms.map(m => [m, m.of(e.all).v])), sel = rows.find(r => r.key === pick) ?? rows[0];
  const seg = `<div class="seg small" role="group" aria-label="Compare">${GROUPS.map(([k, n]) => `<button type="button" data-g="${k}" aria-pressed="${k === g}">${n}</button>`).join('')}</div>`;
  if (!sel) return `${seg}<section class="card"><p class="muted">Nothing in this range.</p></section>`;
  return `${seg}<section class="card"><div class="cmp"><table><thead><tr><th>${title}</th>${ms.map(m => `<th data-tip="${esc(m.about)}">${m.name}${m.low ? '<br><small>lower is better</small>' : ''}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(r => `<tr><th><button type="button" data-row="${esc(r.key)}" aria-pressed="${r === sel}">${esc(called(g, r.key))}<small>${count(r.sessions, 'session')}</small></button></th>${ms.map(m => { const o = m.of(r), t = tone(m, r, avg.get(m)); return `<td class="${t}" data-tip="${esc(`${m.name}: ${m.fmt(o.v)}, ${SAYS[t]}`)}"><b>${m.fmt(o.v)}</b><small>${o.n ? o.base : 'not recorded'}</small></td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="note cmp-key"><span>Weaker</span><i class="bad2"></i><i class="bad1"></i><i class="same"></i><i class="good1"></i><i class="good2"></i><span>Better than the average</span><i class="none"></i><span>Not recorded, or fewer than ${FEW}</span></p></section>
    <section class="card"><h2 id="against">${esc(called(g, sel.key))} against the average</h2><ul class="against">${ms.map(m => { const o = m.of(sel), a = avg.get(m), t = tone(m, sel, a), max = m.max ?? Math.max(o.v ?? 0, a ?? 0) * 1.4, w = v => Math.min(100, v / max * 100); return `<li><span>${m.name}</span><span class="line">${o.v == null ? '' : `<i class="${t}" style="width:${Math.max(1, w(o.v))}%"></i>`}${a == null ? '' : `<b style="left:${w(a)}%" data-tip="Average ${m.fmt(a)}"></b>`}</span><span class="v">${m.fmt(o.v)}</span><span class="note">${o.v == null ? 'Not recorded' : SAYS[t]}</span></li>`; }).join('')}</ul></section>
    <section class="card"><h2>Every figure</h2><div id="t"></div></section>`;
}

const recall = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch { /* not kept */ } };
export async function evals($app, p) {
  document.title = 'Performance | KAUTION'; here([['Performance']]);
  const e = await get('/api/evals?' + qs());
  const head = (sub, right = '') => `<div class="page-h"><div><h1>Performance</h1><p>${sub}</p></div>${right}</div>`;
  if (!e.all) { $app.innerHTML = head('Whether the work held up, and how it went.') + RESTART; return; } // a server from before this page
  if (p?.get('tab')) recall('perf-tab', p.get('tab'));
  let tab = recall('perf-tab') === 'compare' ? 'compare' : 'overview', g = GROUPS.some(x => x[0] === recall('evals-tab')) ? recall('evals-tab') : 'agent', row = null;
  $app.innerHTML = `<div class="perf">${head(`Whether the work held up ${esc(rangeName())}: ${count(e.sessions, 'session')}. Worked out on this ${esc(META.device)} from logs and files. No model grades anything.`, picks())}
    <nav class="tabs">${[['overview', 'Overview'], ['compare', 'Compare']].map(([k, n]) => `<button type="button" data-tab="${k}">${n}</button>`).join('')}</nav><div id="body"></div></div>`;
  const body = document.getElementById('body');
  const draw = (focus = null) => {
    $app.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    body.innerHTML = tab === 'overview' ? overview(e) + setup(e) : compare(e, g, row);
    const lanes = document.getElementById('lanes'), t = document.getElementById('t'); if (lanes) fit(lanes, w => timeline(e.coded, w));
    if (t) sortable(t, 'evals', [['key', GROUPS.find(x => x[0] === g)[3], { html: r => esc(called(g, r.key)) }], ['sessions', 'Sessions', { num: 1 }], ['oneShot', 'Done in one request', { num: 1, fmt: pct }], ['failRate', 'Steps failed', { num: 1, fmt: pct }], ['retries', 'Retries', { num: 1 }], ['declined', 'You declined', { num: 1 }],
      ['changes', 'File changes', { num: 1 }], ['tokensPerChange', 'Tokens per change', { num: 1, fmt: num }], ['toFirstEdit', 'To first edit', { num: 1, fmt: ago }]], e[GROUPS.find(x => x[0] === g)[2]], { key: 'sessions', dir: -1 });
    if (focus) body.querySelector(focus)?.focus();
  };
  $app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; recall('perf-tab', tab); draw(); });
  body.onclick = async ev => {
    if (resultsClick(ev, e) || await telemetryClick(ev, draw)) return;
    const b = ev.target.closest('[data-g], [data-row]'); if (!b) return;
    if (b.dataset.g) { g = b.dataset.g; row = null; recall('evals-tab', g); draw(`[data-g="${g}"]`); } else { row = b.dataset.row; draw(`[data-row="${CSS.escape(row)}"]`); }
  };
  draw();
  if (p?.get('setup')) document.getElementById('speed-setup')?.scrollIntoView();
}
