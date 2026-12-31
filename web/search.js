// Search: type a few words in the bar at the top and get the closest projects, sessions, MCP connectors, skills and
// alerts, narrowed by agent, label, project and dates.
// The address keeps what you searched (#/search?q=…), so Back and bookmarks work.
import { esc, day, count, chips, goneChip, file, short, who, get, here, META, agentOptions, tilde } from './ui.js';
import { setLive } from './shell.js';
import { VERDICT, level } from './review.js';

const KINDS = { all: 'Everything', projects: 'Projects', sessions: 'Sessions', mcp: 'MCP connectors', skills: 'Skills', alerts: 'Alerts' };
const SORTS = { best: 'Closest match', newest: 'Newest first', oldest: 'Oldest first' };
const KEYS = ['q', 'kind', 'agent', 'label', 'project', 'from', 'to', 'sort'];

// Your words, marked where they were found. The text is escaped first; the words are letters and digits only.
export function mark(text, hits) {
  const safe = esc(text), list = [...new Set(hits ?? [])].filter(h => /^[\p{L}\p{N}]+$/u.test(h)).sort((a, b) => b.length - a.length).slice(0, 30);
  return list.length ? safe.replace(new RegExp(`(?<![\\p{L}\\p{N}])(${list.join('|')})`, 'giu'), '<mark>$1</mark>') : safe;
}

const option = (v, n, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(n)}</option>`;
const select = (id, label, cur, list) => `<label>${label} <select id="s-${id}">${list.map(([v, n]) => option(v, n, cur)).join('')}</select></label>`;

// How close a result is, in words.
const closeness = r => !r.of ? '' : r.found === r.of ? (r.of > 1 ? `Has all ${r.of} words` : '') : `Closest match: ${r.found} of ${r.of} words`;
const readAs = r => (r.close ?? []).map(([t, w]) => `“${esc(t)}” read as “${esc(w)}”`).join(', ');

// Connectors, skills and alerts: the best few, each opening its own page on just that one.
const more = { mcp: ['connector', x => '#/mcp?name=' + encodeURIComponent(x.name)], skills: ['skill', x => '#/skills?name=' + encodeURIComponent(x.name)], alerts: ['alert', x => x.case ? '#/triage?id=' + x.case : '#/triage'] };
const about = (k, x) => (k === 'alerts' ? [x.agent && who(x.agent), x.project && file(x.project), day(x.at), x.state !== 'new' && (VERDICT[x.state] ?? x.state).toLowerCase()]
  : [x.agent !== 'shared' && who(x.agent), x.source !== 'yours' && x.source, x.project && file(x.project), x.uses ? count(x.uses, k === 'mcp' ? 'call' : 'use') : 'not used', x.count > 1 && `in ${x.count} places`]).filter(Boolean).join(', ');
const section = (r, k, one) => { // one: only this kind is shown, so all of it is
  const list = one ? r[k] : r[k].slice(0, 5), n = r.total[k];
  return list.length ? `<section class="solid results"><h2 class="pad">${KINDS[k]} <span class="note">${count(n, more[k][0])}${n > list.length ? one ? `, the first ${list.length} shown` : `, the first ${list.length} shown. <button type="button" class="linkish" data-kind="${k}">Show all</button>` : ''}</span></h2>
    <ul class="rows">${list.map(x => `<li><a class="row hit" href="${more[k][1](x)}"><span class="main"><strong>${mark(x.name, x.hits)}</strong> <span class="note">${esc(about(k, x))}</span>
      ${x.line ? `<span class="line">${mark(tilde(x.line), x.hits)}</span>` : ''}</span><span class="marks">${x.level ? level(x.level) : ''}</span></a></li>`).join('')}</ul></section>` : '';
};

export async function searchPage($app, query) {
  const f = Object.fromEntries(KEYS.map(k => [k, query.get(k) ?? '']));
  f.kind ||= 'all'; f.sort ||= 'best';
  document.title = `${f.q ? f.q + ' | ' : ''}Search | KAUTION`;
  here([['Search']]);
  const projects = (await get('/api/projects')).filter(p => p.sessions).sort((a, b) => (a.name || file(a.path)).localeCompare(b.name || file(b.path)));
  $app.innerHTML = `<section class="lead glass search">
      <h1>${f.kind === 'sessions' && !f.q ? 'Sessions' : 'Search'}</h1>
      <p class="note">Type in the bar at the top. Finds the closest words, even misspelt or partly typed. Use "quotes" for an exact phrase and -word to leave a word out. Press / anywhere to search.</p>
      <div class="filters">
        ${select('kind', 'Show', f.kind, Object.entries(KINDS))}
        ${select('agent', 'Agent', f.agent, agentOptions(f.agent))}
        ${select('label', 'Label', f.label, [['', 'All'], ...[...META.sens, ...META.priv.slice(1)].map(v => [v, v])])}
        <label>Project <select id="s-project">${option('', 'All', f.project)}${projects.map(p => option(p.path, short(p.name || file(p.path), 50), f.project)).join('')}</select></label>
        <label>From <input type="date" id="s-from" value="${esc(f.from)}"></label><label>To <input type="date" id="s-to" value="${esc(f.to)}"></label>
        ${select('sort', 'Order', f.sort, Object.entries(SORTS))}
        <button type="button" id="s-clear">Clear</button>
      </div></section>
    <div id="s-out" aria-live="polite"></div>`;
  const $q = document.getElementById('top-q'), $out = document.getElementById('s-out');
  let seq = 0, timer;
  $q.value = f.q;
  const run = async () => {
    if (!$out.isConnected) return; // you have left the page
    document.getElementById('s-label').parentElement.hidden = !!more[f.kind]; // labels are for projects and sessions
    const mine = ++seq, p = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && !(k === 'kind' && v === 'all') && !(k === 'sort' && v === 'best')));
    history.replaceState(null, '', '#/search' + (p.size ? '?' + p : '')); // keeps your place without drawing the page again
    document.title = `${f.q ? f.q + ' | ' : ''}Search | KAUTION`;
    let r;
    try { r = await get('/api/search?' + p); } catch (e) { $out.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
    if (mine !== seq || !$out.isConnected) return; // a newer search already ran
    draw(r);
  };
  const draw = r => {
    const any = r.terms.length || r.phrases.length, none = !['sessions', 'projects', 'mcp', 'skills', 'alerts'].some(k => r[k]?.length);
    const mean = r.suggest.length ? `<p class="pad">Did you mean <button type="button" class="linkish" id="s-mean">${esc(r.suggest.reduce((q, [t, w]) => q.replace(new RegExp(t, 'i'), w), f.q))}</button>?</p>` : '';
    $out.innerHTML = `${mean}
      ${r.mcp ? '' : '<p class="note" role="status">Restart KAUTION to search MCP connectors, skills and alerts too: it was started before an update.</p>'}
      ${r.projects.length ? `<section class="solid results"><h2 class="pad">${any ? 'Projects' : 'Projects, most recent first'} <span class="note">${count(r.total.projects, 'project')}${f.kind !== 'projects' && r.projects.length > 5 ? ', the first 5 shown. <button type="button" class="linkish" data-kind="projects">Show all</button>' : ''}</span></h2>
        <ul class="rows">${r.projects.slice(0, f.kind === 'projects' ? 100 : 5).map(p => `<li><a class="row hit" href="#/p/${encodeURIComponent(p.path)}">
          <span class="main"><strong>${mark(p.name || file(p.path), p.hits)}</strong> <span class="note">${esc(p.agents.map(who).join(', '))}, ${count(p.sessions, 'matching session')}, last used ${day(p.last)}</span>
          ${p.top.length ? `<span class="line note">${p.top.map(s => mark(short(s.title || 'Untitled session', 70), p.hits)).join(' · ')}</span>` : ''}</span></a></li>`).join('')}</ul></section>` : ''}
      ${Object.keys(more).map(k => r[k] ? section(r, k, f.kind === k) : '').join('')}
      ${r.sessions.length ? `<section class="solid results"><h2 class="pad">${any ? 'Sessions' : 'Sessions, most recent first'} <span class="note">${count(r.total.sessions, 'session')}${r.total.sessions > r.sessions.length ? `, the first ${r.sessions.length} shown` : ''}</span></h2>
        <ul class="rows">${r.sessions.map(s => `<li><a class="row hit" href="#/s/${encodeURIComponent(s.id)}">
          <span class="main"><strong>${mark(short(s.title || 'Untitled session', 120), s.hits)}</strong>
            <span class="note">${esc(who(s.agent))}, ${esc(s.projectName || file(s.project || '') || 'no project')}, ${day(s.ended || s.started)}${s.recorded ? `, renamed from “${esc(short(s.recorded, 60))}”` : ''}</span>
            ${s.snippet ? `<span class="line"><span class="note">${any ? `In ${esc(s.snippetFrom)}: ` : ''}</span>${mark(s.snippet, s.hits)}</span>` : ''}
            ${any ? `<span class="line note">${[closeness(s), s.matched.length ? `found in ${esc(s.matched.slice(0, 3).join(', '))}` : '', readAs(s)].filter(Boolean).join(' · ')}</span>` : ''}</span>
          <span class="marks">${goneChip(s)}${s.label_sens === 'Internal' ? '' : chips(s)}</span></a></li>`).join('')}</ul></section>` : ''}
      ${none ? `<p class="solid pad muted">${any ? 'Nothing close to that. Try fewer or shorter words, or clear a filter.' : 'Nothing matches these filters.'}</p>` : ''}`;
    $out.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => { document.getElementById('s-kind').value = f.kind = b.dataset.kind; run(); scrollTo(0, 0); });
    document.getElementById('s-mean')?.addEventListener('click', e => { $q.value = f.q = e.target.textContent; run(); $q.focus(); });
  };
  setLive((q, now) => { f.q = q; clearTimeout(timer); timer = setTimeout(run, now ? 0 : 180); });
  for (const k of KEYS.slice(1)) document.getElementById('s-' + k).addEventListener('change', e => { f[k] = e.target.value; run(); });
  document.getElementById('s-clear').addEventListener('click', () => { for (const k of KEYS) { f[k] = k === 'kind' ? 'all' : k === 'sort' ? 'best' : ''; const el = k === 'q' ? $q : document.getElementById('s-' + k); el.value = f[k]; } run(); $q.focus(); });
  if (f.kind !== 'sessions' || f.q) { $q.focus(); $q.setSelectionRange($q.value.length, $q.value.length); }
  await run();
}
