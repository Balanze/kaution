// "Did the work pass its last test or build?": the answer and what to act on, beside every session on a timeline by agent.
import { esc, count, day, who } from '../ui.js';
import { legend } from '../viz.js';

// result, its name, its colour, the sign that goes with the colour
export const TESTS = [['passed', 'Passed', 'tp', '✓'], ['failed', 'Failed', 'tf', '✕'], ['untested', 'Not tested', 'tu', '!'], ['unrecorded', 'No result recorded', 'tn', '?']];
const OF = Object.fromEntries(TESTS.map(t => [t[0], t]));
const FIRST = 3, LANES = 7, BOX = 20, DAY = 86_400_000;
const link = s => `<a href="#/s/${encodeURIComponent(s.id)}">${esc(s.title || 'Untitled session')}</a>`;
const midnight = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };
const short = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// ---------- what to act on ----------
const gone = s => s.added >= 10 && s.kept < 0.4;
const LISTS = [
  ['failed', 'Failed', s => s.tested === 'failed', s => `${esc(who(s.agent))} · ${day(s.started)}`],
  ['untested', 'Not tested after the last change', s => s.tested === 'untested', s => `${count(s.changes, 'change')} · ${esc(who(s.agent))} · ${day(s.started)}`],
  ['gone', 'Most of its lines are gone', gone, s => `${s.kept ? Math.round(s.kept * 100) + '% left' : 'none left'} · ${esc(who(s.agent))} · ${day(s.started)}`]];
let all = new Set(); // lists shown whole
const lists = (l, keys) => LISTS.filter(([k]) => keys.includes(k)).map(([k, name, is, says]) => {
  const own = l.filter(s => is(s) && s.good !== true); if (!own.length) return ''; // one you rated good needs no look
  if (k === 'untested') own.sort((a, b) => b.changes - a.changes);
  return `<div class="act"><h3>${name} <span class="note">${own.length}</span></h3><ul class="mini">${own.slice(0, all.has(k) ? undefined : FIRST).map(s => `<li>${link(s)}<span class="note">${says(s)}</span></li>`).join('')}</ul>${own.length > FIRST ? `<button type="button" class="linkish" data-all="${k}" aria-expanded="${all.has(k)}">${all.has(k) ? 'Show fewer' : `Show all ${own.length}`}</button>` : ''}</div>`;
}).join('');

function answer(t) {
  const n = t.passed + t.failed, said = [n ? `<span>${n === 1 ? 'session' : 'sessions'} with a clear result passed.</span>` : '', t.untested ? `<strong>${count(t.untested, n ? 'more' : 'session', n ? 'more' : 'sessions')} ${t.untested === 1 ? 'was' : 'were'} not tested.</strong>` : ''].join(' ');
  return `<p class="answer"><b>${n ? `${t.passed} of ${n}` : 'No result yet'}</b> ${said}</p>
    <div class="whole" role="img" aria-label="${TESTS.map(([k, name]) => `${name} ${t[k]}`).join(', ')}">${TESTS.filter(([k]) => t[k]).map(([k, name, c]) => `<i class="${c}" style="flex:${t[k]}" data-tip="${name} ${t[k]}">${t[k]}</i>`).join('')}</div>${legend(TESTS.map(([k, name, c, sign]) => [`${sign} ${name}`, c, null]))}`;
}

// ---------- the timeline ----------
// Columns of a day or more, as wide as a square needs. A column with more than 4 of an agent's sessions shows one square a result.
let shown = []; // what each square stands for, by its number
export function timeline(list, width, now = Date.now()) {
  shown = [];
  const count = new Map(); for (const s of list) count.set(s.agent, (count.get(s.agent) ?? 0) + 1);
  const agents = [...count.keys()].sort((a, b) => count.get(b) - count.get(a)), top = agents.length > LANES ? agents.slice(0, LANES - 1) : agents, lanes = [...top, ...(agents.length > LANES ? [null] : [])];
  const plot = Math.max(160, width - 88), times = list.map(s => s.started), last = midnight(Math.max(now, ...times)), at = t => Math.round((last - midnight(t)) / DAY), days = Math.max(14, at(Math.min(...times)) + 1);
  const most = Math.floor(plot / (BOX + 3)), per = Math.ceil(days / most), cols = Math.ceil(days / per), col = plot / cols, x = c => (cols - 1 - c) * col + (col - BOX) / 2;
  const start = c => { const d = new Date(last); d.setDate(d.getDate() - c * per - per + 1); return +d; }, end = c => { const d = new Date(last); d.setDate(d.getDate() - c * per); return +d; };
  const rows = lanes.map(a => {
    const slots = new Map(); for (const s of list) if (a === null ? !top.includes(s.agent) : s.agent === a) { const c = Math.floor(at(s.started) / per); slots.get(c)?.push(s) ?? slots.set(c, [s]); }
    let high = 1;
    const boxes = [...slots].sort((p, q) => q[0] - p[0]).map(([c, l]) => {
      const groups = l.length <= 4 ? l.map(s => [s]) : TESTS.map(([k]) => l.filter(s => s.tested === k)).filter(g => g.length); high = Math.max(high, groups.length);
      return groups.map((g, i) => { const [, name, cls, sign] = OF[g[0].tested], when = g.length === 1 ? short(g[0].started) : per === 1 ? short(end(c)) : `${short(start(c))} to ${short(end(c))}`, says = g.length === 1 ? `${g[0].title || 'Untitled session'}\n${who(g[0].agent)}, ${when}: ${name}` : `${a === null ? 'Other agents' : who(a)}, ${when}: ${name} ${g.length}`;
        shown.push(g); return `<button type="button" class="box ${cls}" data-box="${shown.length - 1}" aria-pressed="false" aria-label="${esc(says.replace('\n', ', '))}" data-tip="${esc(says)}" style="left:${x(c).toFixed(1)}px;bottom:${4 + i * (BOX + 3)}px">${g.length === 1 ? sign : g.length > 99 ? '99+' : g.length}</button>`; }).join('');
    }).join('');
    return `<div class="lane"><span class="n">${a === null ? 'Others' : esc(who(a))}</span><div style="height:${high * (BOX + 3) + 5}px">${boxes}</div></div>`;
  }).join('');
  const marks = Math.max(2, Math.min(6, Math.floor(plot / 70))), ticks = Array.from({ length: marks }, (_, i) => Math.round((marks - 1 - i) * (cols - 1) / (marks - 1)));
  return `${rows}<div class="lane axis-l"><span></span><div>${[...new Set(ticks)].map((c, i, l) => `<span style="${i === l.length - 1 ? 'right:0' : i ? `left:${(x(c) + BOX / 2).toFixed(1)}px;transform:translateX(-50%)` : 'left:0'}">${short(i === l.length - 1 ? end(c) : start(c))}</span>`).join('')}</div></div>
    ${per > 1 ? `<p class="note">Each column is ${per} days.</p>` : ''}`;
}
function details(l) {
  const [, name, c] = OF[l[0].tested];
  return l.length === 1 ? `<i class="${c}"></i>${link(l[0])}<span class="note">${name} · ${esc(who(l[0].agent))} · ${day(l[0].started)} · ${count(l[0].changes, 'change')}</span>`
    : `<p><i class="${c}"></i><strong>${name}: ${count(l.length, 'session')}</strong></p><ul class="mini">${l.slice(0, 8).map(s => `<li>${link(s)}<span class="note">${esc(who(s.agent))} · ${day(s.started)}</span></li>`).join('')}</ul>${l.length > 8 ? `<p class="note">and ${l.length - 8} more</p>` : ''}`;
}

export function results(e) {
  const t = e.all.tests, l = e.coded;
  return `<section class="card"><h2>Did the work pass its last test or build?</h2>${!l ? '<p class="note">Restart KAUTION to see this: it was started before an update.</p>' : !l.length ? '<p class="muted">No session changed code in this range.</p>'
    : `<div class="two"><div>${answer(t)}${lists(l, ['failed', 'untested'])}</div><div><h3>Every session, by agent</h3><div id="lanes"></div><div id="box-is" aria-live="polite"><p class="note">Choose a square to see its session.</p></div>${lists(l, ['gone'])}</div></div>`}
    <p class="note">Sessions that changed code, not only notes, settings or data. “Not tested” means none ran after the last change.</p></section>`;
}
// Clicks in this card. True when it was one of ours
export function resultsClick(ev, e) {
  const b = ev.target.closest('[data-box]'), more = ev.target.closest('[data-all]');
  if (b) { document.querySelectorAll('[data-box]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); document.getElementById('box-is').innerHTML = details(shown[+b.dataset.box]); return true; }
  if (more) { const k = more.dataset.all; if (all.has(k)) all.delete(k); else all.add(k); more.closest('.act').outerHTML = lists(e.coded, [k]); document.querySelector(`[data-all="${k}"]`).focus(); return true; }
  return false;
}
