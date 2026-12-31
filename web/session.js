import { esc, when, dur, short, count, file, NAMES, pathLink, who, noCpu, labelEditor, chips, goneChip, get, post, diffHtml, figures, here, renameButton } from './ui.js';
import { masked } from './sensitive.js';
import { foundIn, land, needs } from './pages/found.js';
import { bar, timeline } from './charts.js';
import { openChapter as openPanelFor } from './pages/chapter.js';

const VIEWS = { chapters: 'Chapters', timeline: 'Timeline', compare: 'Before and after' };
const DECIDED = { answer: 'You answered', approved: 'You approved the plan', feedback: 'You asked for a change', stopped: 'You stopped it', declined: 'This step was declined' };
// Marked on the chapters and at the top: what still needs you, not a contact detail, test data, or what you called false, ignored or fixed.
const still = a => needs(a) || a.verdict === 'real';
async function story(id) { const s = await get('/api/story?id=' + encodeURIComponent(id)); s.chapters.forEach((c, i) => { c.alerts = s.alerts.filter(a => a.chapter === i && still(a)); }); return s; }
function found(s) {
  const open = s.alerts.filter(still), where = '<a href="#sensitive-list" id="to-sensitive">See the list</a>';
  if (!open.length) return `<p class="note">${s.alerts.length ? `Nothing needs a review. ${where}` : 'No sensitive data found in this session.'}</p>`;
  return `<p class="warn"><svg viewBox="0 0 16 14" aria-hidden="true"><path d="M8 0l8 14H0z"/></svg>${count(open.length, 'sensitive item')} found: ${[...new Set(open.map(a => a.type))].map(k => esc(NAMES[k] ?? k)).join(', ')}. ${where}</p>`;
}
let cur = null, openChapter = -1, lanes = null; // the loaded session; switching views never refetches

const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private window */ } };

export async function session($app, id, view, chapter, q) {
  if (!VIEWS[view]) view = VIEWS[pref('view')] ? pref('view') : 'chapters';
  pref('view', view);
  if (cur?.id !== id) { cur = await story(id); openChapter = -1; frame($app); }
  else if (!document.getElementById('view')) { cur = await story(id); frame($app); } // back from another page: you may have answered something there
  show(view);
  // from a link: after the panel has shut itself for the change of address
  if (chapter && cur.chapters[chapter - 1]) { const mine = cur; setTimeout(() => { if (cur !== mine || !document.getElementById('view')) return; const row = document.querySelector(`#view [data-chapter="${chapter - 1}"]`); row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'center' }); jump(chapter - 1, q?.get('step')); }); }
  if (q?.get('item')) land(q.get('item'));
}
const me = () => who(cur.agent);
const labels = s => `<summary>Labels ${chips(s.label)}</summary><div class="pad">${labelEditor('session', s.id, s.label)}</div>`;
export const forget = () => { cur = null; };

const title = i => cur.claude?.chapters?.[i] ?? cur.chapters[i].title;

function frame($app) {
  const s = cur, e = s.effort, c = s.claude, pname = s.projectName || file(s.project || '');
  here([[pname || 'No project', '#/p/' + encodeURIComponent(s.project || '')], [s.title || 'Untitled session']]);
  document.title = `${s.title || 'Session'} | KAUTION`;
  $app.innerHTML = `
    <section class="lead glass">
      <h1>${esc(s.title || 'Untitled session')}</h1>
      <p class="note">${me()}${s.model ? ` (${esc(s.model)})` : ''}, ${when(s.started)} to ${when(s.ended)}${s.parent ? `. Continued from <a href="#/s/${encodeURIComponent(s.parent)}">an earlier session</a>` : ''}${s.renamed ? `. Your name for it; recorded as “${esc(short(s.recorded || 'Untitled session', 80))}”` : ''} ${renameButton('session', s.id, s.title || '', s.renamed ? s.recorded || 'Untitled session' : '')}</p>
      ${s.gone ? `<p class="note">${goneChip(s)} ${me()} no longer has this session: it was deleted, or cleaned up as an old one. ${s.gone.at ? `KAUTION noticed on ${when(s.gone.at)}.` : 'It was already gone when KAUTION first checked.'} This is KAUTION’s copy.</p>` : ''}
      ${permissions(s)}
      <div id="rating">${rating(s)}</div>
      <div class="want">
        <div><h2>You wanted</h2><p>${esc(c?.goal ?? s.goal) || '<span class="muted">This session has no typed request.</span>'}</p></div>
        <div><h2>${c ? 'You got' : 'Where it ended'}</h2><p>${esc(c?.result ?? s.result) || `<span class="muted">${me()} did not write a closing message.</span>`}</p></div>
      </div>
      ${c ? `<p class="summary">${esc(c.summary)}</p>` : ''}
      <p class="note"><button id="improve">${c ? 'Write it again' : 'Write a clearer summary'}</button>
        <span id="improve-note">${c ? (c.stale ? 'Written by Claude, before this session’s latest work.' : 'Written by Claude.') : `Taken from your first message and ${me()}’s last one. Claude can write a better version. It uses your tokens and sends ${s.agent === 'claude-code' ? 'a masked outline' : `a masked outline of this ${me()} session to Claude`}.`}</span></p>
    </section>

    <section class="glass effort" aria-label="Effort">
      ${figures(e, me(), noCpu(s.agent, s.via))}
      <div id="found">${found(s)}</div>
    </section>

    <h2 class="views-title" id="replay-title">Session replay</h2>
    <nav class="seg views" aria-labelledby="replay-title">${Object.entries(VIEWS).map(([k, n]) => `<a href="#/s/${encodeURIComponent(s.id)}/${k}" data-view="${k}">${n}</a>`).join('')}</nav>
    <section id="view" class="solid"></section>
    <section class="solid" id="sensitive-list" tabindex="-1">${sensitive()}</section>
    <details class="solid" id="labels">${labels(s)}</details>
    <details class="solid"><summary>Instructions in effect when it started</summary><div class="pad">${s.context.length ? `<ul class="plain">${s.context.map(x => `<li>${pathLink(x.path)} <span class="note">from ${when(x.ts)}</span></li>`).join('')}</ul>` : '<p class="note">No instructions, memory or hooks were recorded before this session.</p>'}</div></details>`;

  document.getElementById('improve').onclick = improve;
  document.getElementById('rating').onclick = rate;
  document.getElementById('found').addEventListener('click', ev => { if (!ev.target.closest('#to-sensitive')) return; ev.preventDefault(); const el = document.getElementById('sensitive-list'); el.scrollIntoView(); el.focus(); });
}
// Whether its last test or build passed, and what you thought of the work (both on Performance)
function rating(s) {
  const c = (s.checks ?? []).findLast(c => c.failed != null), n = c?.bad ? `, ${c.bad} not passing` : '';
  const test = c ? `<strong>Last test or build</strong> ${c.failed ? '<strong class="warn-text">Failed</strong>' : 'Passed'}${n}: <code>${esc(short(c.what, 80))}</code>` : s.checks?.length ? '<strong>Last test or build</strong> Its result was not recorded' : '';
  return `${test ? `<p class="note">${test}</p>` : ''}${s.good === undefined ? '' : `<p class="note rate"><strong id="rate-q">Was this work good?</strong> <span role="group" aria-labelledby="rate-q">${[[true, 'Good'], [false, 'Not good']].map(([v, t]) => `<button type="button" data-good="${v}" aria-pressed="${s.good === v}">${t}</button>`).join(' ')}</span> <span id="rate-note" role="status"></span></p>`}`;
}
async function rate(ev) {
  const b = ev.target.closest('[data-good]'); if (!b) return;
  const want = b.dataset.good === 'true', good = cur.good === want ? null : want;
  try { await post('/api/rating', { id: cur.id, good }); cur.good = good; } catch (e) { document.getElementById('rate-note').textContent = `Could not save it: ${e.message}`; return; }
  const box = document.getElementById('rating'); box.innerHTML = rating(cur); box.querySelector(`[data-good="${want}"]`).focus();
  document.getElementById('rate-note').textContent = good === null ? 'Taken back.' : 'Saved. It counts on Performance.';
}
// What the agent could do without asking, and what was refused. Approvals aren't logged by any agent, only refusals.
function permissions(s) {
  const p = s.permissions ?? { modes: [], refused: [] };
  const where = { antigravity: 'Antigravity doesn’t log its approval settings.', copilot: 'In VS Code, Copilot’s approval settings live in VS Code, not in its chat log.' };
  const modes = p.modes.length ? p.modes.map(m => `${m.open ? '<strong class="warn-text">' : ''}${esc(m.label)}${m.open ? '</strong>' : ''}${p.modes.length > 1 ? ` <span class="note">${dur(m.ms)}</span>` : ''}`).join('; ')
    : `<span class="muted">${where[s.agent] ?? 'Not recorded.'}</span>`;
  const no = p.refused.map(r => `${r.who === 'you' ? 'you said no to' : `${esc(r.who)} blocked`} ${count(r.n, 'step')}`).join(', ');
  return `<p class="note"><strong>Permissions</strong> ${modes}${no ? `. ${no[0].toUpperCase() + no.slice(1)}.` : p.modes.length ? '. Nothing was refused.' : ''}</p>`;
}

const view = () => document.querySelector('.views [aria-current]')?.dataset.view;

// A chapter's steps, in the panel on the right (pages/chapter.js). The address says which is open, so a refresh or a shared link shows it too.
const address = (n = '') => history.replaceState(history.state, '', `#/s/${encodeURIComponent(cur.id)}/${view()}${n}`);
function current() { document.querySelectorAll('#view [data-chapter]').forEach(b => +b.dataset.chapter === openChapter ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')); }
function jump(i, step = null) {
  if (!cur.chapters[i]) return;
  openChapter = i; address(`/${i + 1}${step ? '?step=' + encodeURIComponent(step) : ''}`); current();
  if (view() === 'timeline') lanes?.();
  openPanelFor({ s: cur, n: i, title: title(i), step, go: jump, closed: here => { openChapter = -1; current(); lanes?.(); if (here) address(); } });
}

async function improve(ev) {
  const note = document.getElementById('improve-note'), id = cur.id;
  ev.target.disabled = true; note.textContent = 'Claude is reading the outline. This takes about 10 to 30 seconds.';
  try { await post('/api/summarize?id=' + encodeURIComponent(id)); if (cur?.id !== id) return; const v = view(); cur = await story(id); frame(document.getElementById('app')); show(v); }
  catch (e) { note.textContent = `Claude could not write the summary. ${e.message}`; ev.target.disabled = false; }
}

function show(v) {
  document.querySelectorAll('.views a').forEach(a => a.dataset.view === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  const $v = document.getElementById('view');
  if (!cur.chapters.length) { $v.innerHTML = '<p class="pad muted">Nothing happened in this session. It was opened and closed without a request.</p>'; return; }
  ({ chapters: chaptersView, timeline: timelineView, compare: compareView })[v]($v);
}

// ---------- Chapters ----------
function chaptersView($v) {
  const max = Math.max(...cur.chapters.map(c => c.working ?? 0)); lanes = null;
  const steps = c => c.items.reduce((n, x) => n + (x.steps ?? []).reduce((a, g) => a + g.n, 0), 0), values = c => new Set(c.alerts.map(a => `${a.type}|${a.masked}`)).size;
  $v.innerHTML = `<ol class="chapters">${cur.chapters.map((c, i) => { const bad = [[values(c), 'sensitive item'], [c.access, 'access review'], [c.failed, 'failed step']].filter(([n]) => n); return `<li><button type="button" class="chap" data-chapter="${i}" aria-haspopup="dialog">
      <span class="no">${i + 1}</span><span class="t">${esc(title(i))}<span class="sub">${count(steps(c), 'step')}${c.files ? `, ${count(c.files, 'file')} changed` : ''}</span></span>
      <span class="bads">${bad.map(([n, ...w], k) => `<span class="badge${w[0] === 'failed step' ? ' soft' : ''}">${count(n, ...w)}</span>`).join(' ')}</span>
      ${bar(c.working, max)}<span class="v" title="Time ${esc(me())} worked">${c.working == null ? 'Not recorded' : dur(c.working)}</span></button></li>`; }).join('')}</ol>`;
  $v.querySelectorAll('.chap').forEach(b => { b.onclick = () => jump(+b.dataset.chapter); });
  current();
}

// ---------- Timeline ----------
function timelineView($v) {
  $v.innerHTML = `<div class="pad"><div id="lanes"></div><p class="note">Silences longer than 15 minutes are left out, so the time can jump. Choose a chapter to see its steps.</p></div>`;
  const $l = document.getElementById('lanes'), draw = () => {
    $l.innerHTML = timeline(cur, $l.clientWidth, openChapter);
    $l.querySelectorAll('[data-chapter]').forEach(g => {
      const pick = () => { const n = +g.dataset.chapter; openChapter = n; draw(); $l.querySelector(`[data-chapter="${n}"]`).focus(); jump(n); };
      g.onclick = pick; g.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
    });
  };
  lanes = () => { const had = $l.contains(document.activeElement); draw(); if (had) $l.querySelector(`[data-chapter="${openChapter}"]`)?.focus({ preventScroll: true }); }; draw();
  let w = $l.clientWidth;
  new ResizeObserver((_, o) => { if (!$l.isConnected) return o.disconnect(); if ($l.clientWidth !== w) { w = $l.clientWidth; draw(); } }).observe($l);
}

// ---------- Before and after ----------
function compareView($v) {
  lanes = null;
  const s = cur, mine = s.files.filter(f => f.inProject), rest = s.files.filter(f => !f.inProject);
  const asked = s.chapters.map((c, i) => [c, i]).filter(([c]) => c.kind === 'prompt' || c.kind === 'feedback' || c.kind === 'command');
  const row = f => `<li><details data-file="${s.files.indexOf(f)}"><summary><span class="tag">${f.deleted ? 'Deleted' : f.created ? 'New' : f.shell ? 'Written' : 'Changed'}</span><span class="t">${f.inProject ? pathLink(f.path, f.path.slice(s.project.length + 1)) : pathLink(f.path)}</span>
    <span class="v">${f.shell ? 'by a command' : `<span class="plus">+${f.added}</span> <span class="minus">−${f.removed}</span>`}</span></summary><div></div></details></li>`;
  $v.innerHTML = `<div class="compare pad"><div><h2>What you asked for</h2><ol class="asks">${asked.map(([c, i]) => `<li value="${i + 1}"><button class="link" data-chapter="${i}">${esc(title(i))}</button>${c.decisions.filter(d => d.text).map(d => `<p class="note">${DECIDED[d.what] ?? 'You decided'}: ${esc(short(d.text.split('\n').at(-1), 160))}</p>`).join('')}</li>`).join('') || '<li class="muted">No typed requests.</li>'}</ol></div>
    <div><h2>What exists now</h2>
      ${s.prs.filter(u => /^https:\/\//.test(u)).map(u => `<p>Pull request <a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace('https://github.com/', ''))}</a></p>`).join('')}
      ${mine.length ? `<p>${[[mine.filter(f => f.created).length, 'new file'], [mine.filter(f => !f.created).length, 'changed file']].filter(x => x[0]).map(x => count(...x)).join(' and ')} in the project.</p><ul class="files">${mine.map(row).join('')}</ul>` : `<p class="muted">${me()} edited no files in the project.</p>`}
      ${rest.length ? `<details class="rest"><summary>${count(rest.length, 'file')} outside the project, such as plans and notes</summary><ul class="files">${rest.map(row).join('')}</ul></details>` : ''}
      <p class="note">Shows files as this session left them. Files written by commands are worked out from the command, so one may be missing.</p></div></div>`;
  $v.querySelectorAll('[data-file]').forEach(d => { d.ontoggle = () => {
    const box = d.querySelector('div'), f = s.files[d.dataset.file];
    if (d.open && !box.innerHTML) box.innerHTML = f.shell ? '<p class="note pad">A command wrote this file, so there is no before and after.</p>' : (f.edits ? '<p class="note pad">The log does not hold this whole file, so these are its edits, in order.</p>' : '')
      + (f.diff.length ? diffHtml(f.diff) : f.edits ? '' : '<p class="note pad">It ended up the same as it started.</p>') + (f.cut ? '<p class="note pad">Only the first part is shown.</p>' : '');
  }; });
  $v.querySelectorAll('button[data-chapter]').forEach(b => { b.onclick = () => jump(+b.dataset.chapter); });
}

// ---------- Sensitive data in this session ----------
const place = a => a.field === 'prompt' ? 'Typed by you' : a.field === 'context' ? 'In a memory or instructions file' : a.field === 'file_path' || /^(Edit|MultiEdit|Write|NotebookEdit|FileChange)$/.test(a.tool) ? `In a file ${me()} wrote` : a.tool === 'Read' ? `In a file ${me()} read`
  : `In ${a.field === 'tool_result' ? 'the output of ' : ''}${/^(Bash|Command|CommandRead)$/.test(a.tool) ? 'a command' : esc(a.tool ?? 'a tool')}`;
const sensitive = () => foundIn(cur, place);
