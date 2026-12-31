// Audit logs, Token usage, Security posture and Guardrails.
import { esc, num, count, day, when, who, get, here, META, tilde, short, pathLink, soFar } from '../ui.js';
import { F, qs, rangeName, picks } from '../shell.js';
import { sortable, donut, ring, stacked, fit, heatYear } from '../viz.js';
import { prime, modelParts } from './home.js';
import { costs } from './costs.js';
import { evals } from './performance.js';
import { land, reviewLink, status, toTriage } from './found.js';
import { suggestion, refLinks, READING } from './access.js';
import { LABEL_NOTE, RESTART, level } from '../review.js';
import { grid } from '../grid.js';
import { openPanel, rowsOpen, facts, part } from '../panel.js';
import { evidence, why } from './triage.js';

const head = (title, sub, right = '') => `<div class="page-h"><div><h1>${esc(title)}</h1><p>${sub}</p></div>${right}</div>`;
const pct = v => v == null ? '—' : Math.round(v * 100) + '%';
const proj = p => p ? tilde(p).split(/[\\/]/).pop() : '';

// ---------- Audit logs ----------
const KIND_NAMES = { prompt: 'Requests', tool: 'Tool calls', mcp: 'MCP calls', file: 'File changes', mode: 'Permission changes', decision: 'Decisions', memory_update: 'Instruction changes', memory_read: 'Kaution MCP', audit: 'Your actions here' };
// What each kind is, said in the details of an entry
const KIND_ABOUT = { prompt: 'What you typed to the agent.', tool: 'The agent used a tool it comes with, such as reading a file or running a command.', mcp: 'The agent used a tool from an MCP connector: a separate program or service you added to it.', file: 'A file was made, changed or deleted.',
  mode: 'How much the agent may do without asking you changed.', decision: 'You answered something the agent asked.', memory_update: 'A file that steers the agent changed: its instructions, memory or hooks.', memory_read: 'An agent read KAUTION’s records through Kaution MCP.', audit: 'Something you did in KAUTION.' };
const isFileRow = r => /^(file|memory_update)$/.test(r.kind) || /^(Opened a|Showed a file)/.test(r.what) || (r.kind === 'tool' && /^(Read|Edit|Write|MultiEdit|NotebookEdit)/.test(r.what));
const PAGE = 500, MOST = 5000; // rows at first and with each "Show more"; the server gives no more than MOST in one answer
async function audit($app, p) {
  document.title = 'Audit logs | KAUTION'; here([['Audit logs']]);
  const f = Object.fromEntries(['kind', 'q', 'day', 'who', 'what', 'project'].map(k => [k, p.get(k) ?? ''])); // kept in the address, so a link shows the same list
  let sort = { key: 'ts', dir: -1 }, turn = 0, limit = PAGE;
  const ask = more => qs({ kind: f.kind, q: f.q, who: f.who, what: f.what, project: f.project, from: f.day, to: f.day, ...more });
  const list = () => get('/api/audit?' + ask({ limit, order: sort.key === 'ts' && sort.dir > 0 ? 'asc' : '' }));
  const address = more => { const s = new URLSearchParams(Object.entries({ ...f, ...more }).filter(([, v]) => v)).toString(); return '#/audit' + (s ? '?' + s : ''); };
  const exports = () => `<a href="/api/audit?${ask({ format: 'csv' })}" download>Export CSV</a> · <a href="/api/audit?${ask({ format: 'jsonl' })}" download>JSONL</a>`;
  const tabs = () => `<a href="${address({ kind: '' })}" ${!f.kind ? 'aria-current="page"' : ''}>All</a>${Object.entries(KIND_NAMES).map(([k, n]) => `<a href="${address({ kind: k })}" ${f.kind === k ? 'aria-current="page"' : ''}>${n}</a>`).join('')}`;
  const more = l => l.more ? `Showing the ${sort.key === 'ts' && sort.dir > 0 ? 'oldest' : 'newest'} ${l.entries.length}${sort.key === 'ts' ? '' : ', sorted'}. Filters look through every entry; export for all of them.` : l.entries.length ? `${count(l.entries.length, 'entry', 'entries')}.` : '';
  const [l, home] = await Promise.all([list(), get('/api/home')]); let cur = l;
  // Every project by the name KAUTION shows for it; two with the same name are told apart by the folder they are in
  const names = new Map(home.projects.map(p => [p.path, p.name || proj(p.path)])), nameOf = p => names.get(p) ?? proj(p), twice = n => [...names.values()].filter(x => x === n).length > 1;
  const options = [...names].map(([path, n]) => [path, twice(n) ? `${n} (${tilde(path)})` : n]).sort((a, b) => a[1].localeCompare(b[1])); if (f.project && !names.has(f.project)) options.unshift([f.project, proj(f.project)]);
  $app.innerHTML = `${head('Audit logs', `Everything agents did ${esc(rangeName())}${F.agent ? ` with ${esc(who(F.agent))}` : ''}, and what you did in KAUTION. Choose a row for its details. Sensitive values stay masked.`, `<div class="right">${picks()}<p id="a-out">${exports()}</p></div>`)}
    <nav class="tabs" id="a-tabs" aria-label="Kind">${tabs()}</nav>
    <form class="filters" id="aq" style="margin-bottom:12px"><input name="q" value="${esc(f.q)}" placeholder="Search every column" aria-label="Search every column"><button>Search</button><button type="button" id="a-clear">Clear filters</button></form>
    <section class="card"><div id="t"></div><p class="note" id="a-more" role="status">${more(l)}</p><button type="button" id="a-next">Show ${PAGE} more</button></section>`;
  const $ = id => document.getElementById(id), clear = () => { $('a-clear').hidden = !Object.entries(f).some(([k, v]) => v && k !== 'kind'); };
  clear(); $('a-clear').onclick = () => { location.hash = f.kind ? '#/audit?kind=' + f.kind : '#/audit'; };
  $('aq').onsubmit = e => { e.preventDefault(); location.hash = address({ q: new FormData(e.target).get('q').trim() }); };
  // The list again, without drawing the page anew: what you are typing in keeps its place
  const next = () => { $('a-next').hidden = !cur.more || limit >= MOST; }; next();
  $('a-next').onclick = async () => { limit = Math.min(limit + PAGE, MOST); $('a-next').disabled = true; await again(); if ($('a-next')) $('a-next').disabled = false; };
  const again = async () => { const mine = ++turn; let n; try { n = await list(); } catch (e) { if (mine === turn && $('a-more')) $('a-more').textContent = e.message; return; }
    if (mine !== turn || !$('a-more')) return; cur = n; next(); t.set(n.entries); $('a-more').textContent = more(n); $('a-out').innerHTML = exports(); $('a-tabs').innerHTML = tabs(); clear(); history.replaceState(null, '', address()); };
  const t = grid($('t'), { id: 'audit', rows: l.entries, sort, empty: 'No entry fits these filters.', filters: { ts: f.day, kind: f.kind, who: f.who, what: f.what, project: f.project },
    onFilter: (k, v) => { f[k === 'ts' ? 'day' : k] = v; limit = PAGE; again(); },
    onSort: s => { const time = s.key === 'ts' || sort.key === 'ts' && sort.dir > 0; sort = s; $('a-more').textContent = more(cur); if (time) { t.sortBy(s); again(); } return time; }, // the oldest first is another list, not this one turned round
    cols: [
      { key: 'ts', title: 'When', weight: 17, min: 150, filter: { type: 'date' }, html: r => `<span class="nw">${esc(when(r.ts))}</span>` },
      { key: 'kind', title: 'Kind', weight: 13, min: 120, value: r => KIND_NAMES[r.kind] ?? r.kind, filter: { type: 'select', options: Object.entries(KIND_NAMES) }, html: r => esc(KIND_NAMES[r.kind] ?? r.kind) },
      { key: 'who', title: 'Who', weight: 12, min: 110, value: r => whoOf(r), filter: { type: 'text' }, html: r => esc(whoOf(r)) },
      { key: 'what', title: 'What', weight: 33, min: 200, filter: { type: 'text' }, html: r => `<button type="button" class="linkish one" data-row>${esc(r.what)}</button>${r.detail ? `<span class="note one">${esc(short(tilde(r.detail).replace(/\s+/g, ' '), 200))}</span>` : ''}` },
      { key: 'project', title: 'Project', weight: 25, min: 170, value: r => nameOf(r.project), filter: { type: 'select', options }, html: r => `<span class="one">${esc(nameOf(r.project) || '—')}</span>${r.session ? `<a class="note" href="#/s/${encodeURIComponent(r.session)}">Open session</a>` : ''}` },
    ] });
  rowsOpen($('t'), t.rows, entry);
}
const whoOf = r => /^(audit|memory_read)$/.test(r.kind) ? r.who : who(r.who); // these say it in words, or by the name the agent gave
const said = d => { try { return JSON.stringify(JSON.parse(d), null, 2); } catch { return d; } };
// One entry: what is known of it, then the step itself with what you had asked for and what came before and after
function entry(r) {
  const [, table, id] = /^(\w+):(.*)$/.exec(r.id ?? '') ?? [], step = /^(events|file_changes|shell_facts)$/.test(table) ? id.replace(/#\d+$/, '') : null;
  const m = r.kind === 'mcp' ? /^mcp__(.+?)__(\S+)/.exec(r.what) : null;
  return openPanel({ title: m ? m[2] : r.what, sub: esc([KIND_NAMES[r.kind], when(r.ts)].filter(Boolean).join(' · ')), load: async () => {
    const s = step ? await get('/api/step?id=' + encodeURIComponent(step)).catch(() => null) : null; // its log can be gone: what the list says is still shown
    return `<p>${KIND_ABOUT[r.kind] ?? ''}</p>
      ${facts([['When', esc(new Date(r.ts).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' }))], ['Who', esc(whoOf(r))], ['Connector', esc(m?.[1] ?? '')], ['Tool', esc(m?.[2] ?? '')], ['Result', r.failed ? '<span class="status fail">Failed</span>' : s?.step.refused ? '<span class="status warn">Refused, so it did not run</span>' : ''],
        ['Project', r.project && `<a href="#/p/${encodeURIComponent(r.project)}">${esc(proj(r.project))}</a><br><span class="note">${pathLink(r.project)}</span>`], ['Session', r.session && `<a href="#/s/${encodeURIComponent(r.session)}">${esc(short(s?.session.title || 'Open the session', 120))}</a>`], ['File', isFileRow(r) && r.detail && pathLink(r.detail)]])}
      ${s?.case ? `<p><a href="#/triage?id=${encodeURIComponent(s.case)}">KAUTION flagged this. Open its case in Triage</a></p>` : ''}
      ${s ? why(s) + part('The step, with what came before and after', evidence(s)) : r.detail && !isFileRow(r) ? part('Details', `<pre class="snip">${esc(said(r.detail))}</pre>`) : ''}
      ${step && !s ? '<p class="note">The step itself is no longer recorded.</p>' : ''}
      <p class="note">Record <code>${esc(r.id ?? '')}</code></p>`; } });
}

// ---------- Token usage ----------
// The latest day far above the week before it. Worth knowing, and not a security matter, so it is a note here and no alert.
function spike(days) {
  const at = new Map(days.map(d => [d.day, d.tokens])), back = (d, n) => { const t = new Date(d + 'T12:00'); t.setDate(t.getDate() - n); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
  const d = [...days].reverse().find(d => { const l = [1, 2, 3, 4, 5, 6, 7].map(n => at.get(back(d.day, n)) ?? 0), avg = l.reduce((a, b) => a + b, 0) / 7; return l.filter(Boolean).length >= 3 && d.tokens > 1e6 && d.tokens > 3 * avg; });
  return d ? `<p class="note">The latest unusually busy day was ${day(new Date(d.day + 'T12:00'))}, with ${num(d.tokens)} tokens: more than 3 times the average of the week before it.</p>` : '';
}
async function usage($app) {
  document.title = 'Token usage | KAUTION'; here([['Token usage']]);
  const [home, u, all, models] = await Promise.all([get('/api/home'), get('/api/usage?' + qs()), get('/api/usage?' + qs({ range: 'all' })), get('/api/models?' + qs({ range: 'all' }))]);
  prime(home, models);
  const t = u.total;
  $app.innerHTML = `${head('Token usage', `Tokens used ${esc(rangeName())}.`, picks())}
    <div class="grid">
      <section class="card w4 kpi"><h2>Tokens</h2><p class="big">${num(t.tokens)}</p><p>${count(t.sessions, 'session')}</p></section>
      <section class="card w4 kpi"><h2>This month</h2><p class="big">${num(all.month.soFar)}</p><p>tokens, heading for ${num(all.month.projected)}</p></section>
      <section class="card w4 kpi"><h2>Cache</h2><p class="big">${pct(t.cacheHit)}</p><p>of input re-read from cache</p></section>
    </div>
    <div class="grid"><section class="card w8"><h2>Per day by agent</h2><div id="d1"></div></section>
      <section class="card w4"><h2>Kinds of token</h2>${donut([{ name: 'Input', value: t.input, cls: 'm1' }, { name: 'Output', value: t.output, cls: 'm2' }, { name: 'Cache read', value: t.cacheRead, cls: 'm3' }, { name: 'Cache write', value: t.cacheWrite, cls: 'm4' }], { middle: num(t.tokens) })}</section></div>
    <div class="grid"><section class="card w8"><h2>Per day by model</h2><div id="d2"></div></section><section class="card w4"><h2>Models</h2>${donut(modelParts(u.byModel), { middle: num(t.tokens) })}</section></div>
    <section class="card" style="margin-bottom:16px"><h2>The last year</h2>${heatYear(all.days)}${spike(all.days)}</section>
    <div class="grid"><section class="card w6"><h2>By project</h2><div id="tp"></div></section><section class="card w6"><h2>By model</h2><div id="tm"></div></section></div>
    ${t.estimated ? `<p class="note">${num(t.estimated)} tokens were worked out from text length, because those agents don't record counts.</p>` : ''}`;
  fit(document.getElementById('d1'), w => stacked(u.days, 'agent', w, 220));
  fit(document.getElementById('d2'), w => stacked(u.days, 'model', w, 200));
  sortable(document.getElementById('tp'), 'up', [['name', 'Project'], ['sessions', 'Sessions', { num: 1 }], ['tokens', 'Tokens', { num: 1, fmt: num }]], u.byProject.map(r => ({ ...r, name: proj(r.key) })), { key: 'tokens', dir: -1 });
  sortable(document.getElementById('tm'), 'um', [['key', 'Model'], ['tokens', 'Tokens', { num: 1, fmt: num }], ['cacheRead', 'Cache read', { num: 1, fmt: num }]], u.byModel, { key: 'tokens', dir: -1 });
}

// ---------- Security posture ----------
async function posture($app, q) {
  document.title = 'Security posture | KAUTION'; here([['Security posture']]);
  if (META.first) { $app.innerHTML = `${head('Security posture', 'How exposed your agents are, from what they did in the last 30 days and how they are set up.')}<section class="card"><p>The score shows here once every log is read. A score from only some of them could look better than it is.</p></section>`; return; }
  const p = await get('/api/posture'), by = s => p.checks.filter(c => c.status === s).length, order = { fail: 0, warn: 1, pass: 2, optional: 3 }, MANY = 25;
  const open = new Set([...$app.querySelectorAll('details[data-check][open]')].map(d => d.dataset.check)); // stay open after an answer
  const found = c => !c.items?.length ? '' : `<details data-check="${esc(c.id)}" ${open.has(c.id) ? 'open' : ''}><summary>${c.items.some(i => i.verdict === 'new' && i.level !== 'noted') ? `Review ${count(c.items.filter(i => i.verdict === 'new' && i.level !== 'noted').length, 'item')}` : count(c.items.length, 'item') + ', nothing left to look at'}</summary>
      <ul class="mini concerns">${c.items.slice(0, MANY).map(i => `<li data-case="${esc(i.case ?? '')}"><span>${i.level ? level(i.level) + ' ' : ''}${i.case || i.link ? `<a href="${i.case ? esc(toTriage(i, 'posture')) : esc(i.link)}">${esc(short(tilde(i.label), 120))}</a>` : esc(i.label)}${i.note || i.path ? `<br><span class="note">${esc(tilde(i.note ?? ''))}${i.path ? `${i.note ? ' · ' : ''}${pathLink(i.path)}` : ''}</span>` : ''}${i.why ? `<br><span class="note">${esc(i.why)}</span>` : ''}</span><span class="review">${i.verdict === 'new' && i.level === 'noted' ? '<span class="verdict">Noted</span>' : status(i)}${i.auto ? ' <span class="note">marked by KAUTION</span>' : ''} ${reviewLink(i, 'posture', i.label)}</span></li>`).join('')}</ul>
      ${c.items.length > MANY ? `<p class="note">The first ${MANY} of ${c.items.length}, unanswered ones first. <a href="${esc(c.link)}">See them all</a></p>` : ''}${c.id === 'secrets' ? `<p class="note">${LABEL_NOTE}</p>` : ''}</details>`;
  $app.innerHTML = `${head('Security posture', 'How exposed your agents are, from what they did in the last 30 days and how they are set up. Open a check to review what it found: one you acknowledge fails it until it is fixed, one not reviewed yet costs half, and one that is only noted, or that you mark a false alarm, ignored or fixed, costs nothing.')}
    ${p.checks.every(c => c.items) ? '' : RESTART}
    <div class="grid"><section class="card w4" style="display:flex;align-items:center;gap:18px">${ring(p.score)}<div><p><strong>${by('pass')}</strong> passed</p><p><strong>${by('warn')}</strong> to look at</p><p><strong>${by('fail')}</strong> failed</p>${p.score < 100 && p.checks[0].gain != null ? `<p class="note">Reviewing and fixing what is left can add up to ${100 - p.score} points.</p>` : ''}</div></section>
      <section class="card w8"><h2>Checks</h2><ul class="mini checks">${p.checks.sort((a, b) => order[a.status] - order[b.status] || b.weight - a.weight).map(c => `<li><div class="line"><span><span class="status ${c.status}">${c.status === 'pass' ? 'Pass' : c.status === 'warn' ? 'Look' : c.status === 'optional' ? 'Optional' : 'Fail'}</span> <strong>${esc(c.title)}</strong><br><span class="note">${esc(tilde(c.detail))}${c.ignored ? ` · ${c.ignored} ignored` : ''}</span></span><span class="nw">${c.gain ? `<span class="gain" title="Points this check adds once nothing in it is left open">+${c.gain}</span> ` : ''}${c.link ? `<a href="${esc(c.link)}">Open</a>` : ''}</span></div>${found(c)}</li>`).join('')}</ul></section></div>`;
  land(q?.get('item'));
}

// ---------- Guardrails ----------
// One list per agent found: what your access reviews call for, best first, then best practice, then what is already set.
const because = s => s.from === 'practice' ? '<p class="note">Best practice</p>'
  : `<p class="note">Based on ${count(s.items, 'item')} in Access review${s.wanted ? `, ${s.wanted} marked Needs a guardrail` : ''}${s.pending ? `, ${s.pending} not reviewed` : ''}: ${esc(s.because.join('; '))}</p>`;
const keysOf = a => a.list.filter(s => s.key && !s.inPlace);
// Agents with nothing pressing share one card, so each installed agent is still accounted for
const rest = g => {
  const l = g.agents.filter(a => !keysOf(a).length); if (!g.agents.length) return `<p class="empty">No agents found on this ${esc(META.device)}.</p>`;
  return l.length ? `<section class="card agent-s"><h2>${l.length === g.agents.length ? 'Your agents' : 'Other agents'} <span class="note">no key suggestions</span></h2>${l.map(a => `<details><summary>${esc(a.name)} <span class="note">${a.list.some(s => s.inPlace) ? 'the key limits are in place' : 'only general advice'}</span></summary><ul class="suggs">${a.list.map(s => suggestion(s, g, because(s))).join('')}</ul></details>`).join('')}</section>` : '';
};
const added = g => `<h2 class="sect">What to add</h2>
    <p class="note">For each agent found on this ${esc(META.device)}, the few steps that matter most: at most three, starting with what you marked “Needs a guardrail” in <a href="#/access">Access review</a>. Merge a snippet into what the file already has; pasting over the whole file would drop your own settings.</p>
    ${g.agents.filter(a => keysOf(a).length).map(a => { const key = keysOf(a), more = a.list.filter(s => !s.inPlace && !key.includes(s)), set = a.list.filter(s => s.inPlace), all = l => `<ul class="suggs">${l.map(s => suggestion(s, g, because(s))).join('')}</ul>`;
      return `<section class="card agent-s"><h2>${esc(a.name)} <span class="note">${count(key.length, 'key suggestion')}</span></h2>${a.note ? `<p class="note">${esc(a.note)}</p>` : ''}
      ${all(key)}
      ${more.length ? `<details><summary>${count(more.length, 'more suggestion')}, if you want to go further</summary>${all(more)}</details>` : ''}
      ${set.length ? `<details><summary>${count(set.length, 'suggestion')} already in place</summary>${all(set)}</details>` : ''}</section>`; }).join('')}
    ${rest(g)}
    <section class="card"><h2>Where these come from</h2><ul class="plain">${Object.values(g.practices).map(p => `<li>${esc(p)}</li>`).join('')}</ul><p class="note">Guidance: ${refLinks(Object.keys(g.refs), g.refs)}. ${READING}</p></section>`;
async function guardrails($app) {
  document.title = 'Guardrails | KAUTION'; here([['Guardrails']]);
  const g = await get('/api/guardrails');
  const list = (l, cls) => l.length ? l.map(x => `<code class="${cls}">${esc(x)}</code>`).join(' ') : '<span class="muted">none</span>';
  $app.innerHTML = `${head('Guardrails', 'The limits each agent was given in its own settings. KAUTION only reads them; to change one, paste a suggestion into the file yourself.')}
    <section class="card" style="margin-bottom:16px"><h2>What is set now</h2>${g.guards.length ? `<div class="table"><table><thead><tr><th>Agent</th><th>Asks first?</th><th>Never allowed</th><th>Always allowed</th><th>Asks about</th><th>Hooks</th><th>Sandbox</th></tr></thead><tbody>
      ${g.guards.map(x => `<tr><td><strong>${esc(who(x.agent))}</strong><br><span class="note">${esc(x.scope === 'global' ? 'Everywhere' : proj(x.scope))} · ${pathLink(x.file)}</span></td><td>${x.open ? '<span class="status fail">No</span>' : '<span class="status pass">Yes</span>'}${x.mode ? `<br><span class="note">${esc(x.mode)}</span>` : ''}</td>
        <td>${list(x.deny)}</td><td>${list(x.allow)}</td><td>${list(x.ask)}</td><td>${list(x.hooks)}</td><td>${esc(x.sandbox ?? '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No agent settings with limits found.</p>'}
      ${g.hooks?.length ? `<h3>Hooks found</h3><ul class="mini">${g.hooks.map(h => `<li><span><strong>${esc(who(h.agent))}</strong> <span class="note">${esc(h.scope === 'global' ? 'Everywhere' : proj(h.scope))}${h.source === 'settings' ? '' : ` · ${esc(h.source)}`} · ${pathLink(h.file)}</span><br>${h.blocks.length ? `Can stop a step: ${list(h.blocks)}` : ''}${h.blocks.length && h.other.length ? ' · ' : ''}${h.other.length ? `<span class="note">Runs, but can’t stop a step:</span> ${list(h.other)}` : ''}</span></li>`).join('')}</ul>` : ''}</section>
    ${g.agents ? added(g) : RESTART}`;
}

export const PAGES = { audit, evals, usage, costs, posture, guardrails };
