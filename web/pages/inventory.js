// Inventory: every agent, model, MCP connector and skill on this computer, as sortable tables.
import { esc, num, count, day, when, who, get, here, META, tilde, pathLink, short, TINT, prose } from '../ui.js';
import { F, qs, rangeName, picks } from '../shell.js';
import { sortable, hbars, donut, fit, stacked, tint } from '../viz.js';
import { prime, modelParts } from './home.js';
import { flow } from '../charts.js';
import { openPanel, rowsOpen, facts, part } from '../panel.js';

const head = (title, sub, right = '') => `<div class="page-h"><div><h1>${esc(title)}</h1><p>${sub}</p></div>${right}</div>`;
// a search result opens its page showing just that one
const only = (name, href, n) => name ? `<p class="filters"><span>Showing <strong>${esc(name)}</strong></span> <a href="${href}">Show all ${num(n)}</a></p>` : '';
const dot = cls => `<i class="${cls}" style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px"></i>`;

export async function agentsPage($app, id) {
  document.title = 'Agents | KAUTION';
  const [home, u, models] = await Promise.all([get('/api/home'), get('/api/usage?' + qs({ agent: '' })), get('/api/models?' + qs({ range: 'all', agent: '' }))]);
  prime(home, models);
  if (id) return agentPage($app, home, id);
  here([['Agents']]);
  const use = Object.fromEntries(u.byAgent.map(a => [a.key, a]));
  const shown = home.agents.filter(a => a.sessions); // an agent with no sessions has nothing to show
  const rows = shown.map(a => ({ ...a, state: a.sessions ? 'Read' : a.read || a.isNew ? 'No sessions yet' : 'Found only', tokens: use[a.id]?.tokens ?? 0, inRange: use[a.id]?.sessions ?? 0, place: [...new Set((a.places ?? []).map(p => p.label))].join(', '), ran: (a.via ?? []).map(v => v.name).join(' ') }));
  const cli = home.agents.reduce((n, a) => n + (a.cli ?? 0), 0), cliTools = [...new Set(home.agents.flatMap(a => (a.via ?? []).filter(v => v.cli).map(v => v.name)))];
  $app.innerHTML = `${head('Agents', `${count(shown.length, 'agent')} with sessions on this ${META.device}. ${cli ? `${count(cli, 'session')} ran in a command-line tool (${esc(cliTools.join(', '))}). ` : ''}Usage ${esc(rangeName())}.`, picks({ agent: false }))}
    <section class="card"><div id="t"></div></section>
    ${home.projects.length ? `<section class="card" style="margin-top:16px"><h2>Who worked on what <span class="note">Each band joins an agent to a project; the wider it is, the more sessions. Choose a project to open it.</span></h2><div id="flow"></div></section>` : ''}
    <section class="card" style="margin-top:16px" id="cover"><h2>Discovery check <span class="note">Searches every agent's folders for skills and connectors. Those it finds are on the Skills and MCP pages; anything listed here is not, because it could not be read or its folder says it is not in use. Also lists tool calls that look like a connector's but were not counted.</span></h2><p class="muted">Checking…</p></section>
    <p class="note">KAUTION reads each agent's own history files and never changes them. Agents with no sessions are not listed.</p>`;
  sortable(document.getElementById('t'), 'agents', [
    ['name', 'Agent', { html: r => `<span class="nw">${dot(r.sessions ? TINT[r.id] : 'm0')}<a href="#/agents/${encodeURIComponent(r.id)}">${esc(r.name)}</a></span>` }],
    ['ran', 'Ran in', { html: r => `<span class="ran">${ran(r.via)}</span>` }],
    ['place', 'Found in', { html: r => `<span class="wide">${esc(r.place)}</span>` }], ['projects', 'Projects', { num: 1 }], ['sessions', 'Sessions', { num: 1 }], ['inRange', 'In range', { num: 1 }],
    ['tokens', 'Tokens', { num: 1, fmt: num }], ['last', 'Last used', { num: 1, fmt: v => v ? day(v) : '—' }],
  ], rows, { key: 'sessions', dir: -1 });
  const $f = document.getElementById('flow');
  if ($f) fit($f, w => flow(home.agents.filter(a => a.sessions), home.projects, w));
  get('/api/coverage').then(c => { const $c = document.getElementById('cover'); if ($c) $c.innerHTML = $c.firstElementChild.outerHTML + coverHtml(c); }, () => {});
}

function coverHtml(c) {
  const ok = !c.missed.length && !c.tools.length;
  return `<p><span class="status ${ok ? 'pass' : 'warn'}">${ok ? 'Nothing missed' : `${c.missed.length + c.tools.length} to look at`}</span> ${num(c.files)} skill and config files checked in ${count(c.checked.length, 'folder')}.</p>`
    + (c.missed.length ? `<h3>Files not read</h3><ul class="mini">${c.missed.map(m => `<li><span>${m.kind === 'skill' ? 'Skill' : 'MCP config'}</span><span class="note">${pathLink(m.path)}</span></li>`).join('')}</ul>` : '')
    + (c.tools.length ? `<h3>Calls not counted</h3><ul class="mini">${c.tools.map(t => `<li><span>${esc(who(t.agent))}: <code>${esc(t.tool)}</code> × ${num(t.calls)}</span><span class="note">looks like ${esc(t.looksLike)}</span></li>`).join('')}</ul>` : '')
    + `<details><summary class="note">Folders checked</summary><ul class="mini">${c.checked.map(f => `<li><span class="note">${pathLink(f)}</span></li>`).join('')}</ul></details>`;
}

// The tools an agent's sessions ran in: a command-line tool is marked CLI
const ran = via => (via ?? []).map(v => `<span class="chip${v.cli ? ' cli' : ''}" title="${v.sessions} sessions">${esc(v.name)} <b>${num(v.sessions)}</b></span>`).join('') || '<span class="muted">—</span>';

async function agentPage($app, home, id) {
  const a = home.agents.find(x => x.id === id);
  if (!a) throw new Error('That agent is not on this ' + META.device + '.');
  here([['Agents', '#/agents'], [a.name]]);
  document.title = `${a.name} | KAUTION`;
  const [u, ev, mcp, skills] = await Promise.all([get('/api/usage?' + qs({ agent: id })), get('/api/evals?' + qs({ agent: id })), get('/api/mcp'), get('/api/skills')]);
  const its = list => withReaders(list, home).filter(x => x.ids.includes(id));
  const e = ev.byAgent[0];
  $app.innerHTML = `${head(a.name, `${esc(rangeName())} · ${a.read ? 'read by KAUTION' : a.isNew ? 'found, no sessions yet' : 'found, not read yet'}`, picks({ agent: false }))}
    <div class="grid">
      <section class="card w3 kpi"><h2>Sessions</h2><p class="big">${num(u.total.sessions)}</p><p>of ${a.sessions ?? 0} recorded</p></section>
      <section class="card w3 kpi"><h2>Tokens</h2><p class="big">${num(u.total.tokens)}</p><p>${esc(rangeName())}</p></section>
      <section class="card w3 kpi"><h2>Done in one request</h2><p class="big">${e ? Math.round(e.oneShot * 100) + '%' : '—'}</p><p>of sessions</p></section>
      <section class="card w3 kpi"><h2>Steps that failed</h2><p class="big">${e ? Math.round(e.failRate * 100) + '%' : '—'}</p><p>${e ? `of ${num(e.toolCalls)} steps` : ''}</p></section>
    </div>
    <div class="grid"><section class="card w8"><h2>Tokens per day by model</h2><div id="d"></div></section><section class="card w4"><h2>Models</h2>${donut(modelParts(u.byModel), { middle: num(u.total.tokens) })}</section></div>
    <div class="grid">${kept('Skills', 'skill', '#/skills', a.under ?? id, its(skills).sort((x, y) => y.uses - x.uses || x.name.localeCompare(y.name)), x => [x.description, x.uses ? count(x.uses, 'use') : 'not used'])}
      ${kept('MCP connectors', 'connector', '#/mcp', a.under ?? id, its(mcp).sort((x, y) => y.calls - x.calls || x.name.localeCompare(y.name)), x => [x.transport === 'stdio' ? [x.command, ...x.args].filter(Boolean).join(' ') : x.url, x.calls ? count(x.calls, 'call') : 'not used'])}</div>
    <div class="grid"><section class="card w6"><h2>Projects</h2>${hbars(u.byProject.slice(0, 10).map(p => ({ key: p.key, name: tilde(p.key).split(/[\\/]/).pop(), value: p.tokens })), { href: r => '#/p/' + encodeURIComponent(r.key) })}</section>
      <section class="card w6"><h2>Ran in <span class="note">The tool each session was started from, as its log says. All time.</span></h2>${(a.via ?? []).length ? hbars(a.via.map(v => ({ key: v.name, name: v.name + (v.cli ? ' (command line)' : ''), value: v.sessions }))) : '<p class="muted">No sessions yet.</p>'}</section>
      <section class="card w6"><h2>Where it keeps its history</h2><ul class="mini">${(a.places ?? []).map(p => `<li><span>${esc(p.label)}</span><span class="note">${pathLink(p.path)}</span></li>`).join('') || '<li class="muted">—</li>'}</ul></section></div>`;
  fit(document.getElementById('d'), w => stacked(u.days, 'model', w, 200));
}

// What one agent has: every skill or connector it can use, the most used first
function kept(title, one, href, id, list, about) {
  const row = x => { const [what, used] = about(x); return `<li><span><a href="${href}?name=${encodeURIComponent(x.name)}">${esc(x.name)}</a> <span class="note">${esc(x.scope === 'global' ? x.source === 'yours' ? '' : x.source : 'in ' + tilde(x.scope).split(/[\\/]/).pop())}</span>${what ? `<br><span class="note">${esc(short(what, 110))}</span>` : ''}</span><span class="note nw">${esc(used)}</span></li>`; };
  return `<section class="card w6"><h2>${title} ${list.length ? `<a href="${href}" data-agent="${esc(id)}">${count(list.length, one)}</a>` : ''}</h2>${list.length ? `<ul class="mini">${list.slice(0, 8).map(row).join('')}</ul>${list.length > 8 ? `<details><summary class="note">${count(list.length - 8, one)} more</summary><ul class="mini">${list.slice(8).map(row).join('')}</ul></details>` : ''}` : `<p class="muted">None found for this agent.</p>`}</section>`;
}

export async function modelsPage($app) {
  document.title = 'Models | KAUTION'; here([['Models']]);
  const [home, list, all, u] = await Promise.all([get('/api/home'), get('/api/models?' + qs()), get('/api/models?' + qs({ range: 'all' })), get('/api/usage?' + qs())]);
  prime(home, all);
  const rows = list.map(m => ({ ...m, agentNames: m.agents.map(who).join(', ') }));
  $app.innerHTML = `${head('Models', `${count(list.length, 'model')} used ${esc(rangeName())}.`, picks())}
    <div class="grid"><section class="card w8"><h2>Tokens per day by model</h2><div id="d"></div></section><section class="card w4"><h2>Share of tokens</h2>${donut(modelParts(u.byModel), { middle: num(u.total.tokens) })}</section></div>
    <section class="card"><div id="t"></div></section>`;
  fit(document.getElementById('d'), w => stacked(u.days, 'model', w, 200));
  sortable(document.getElementById('t'), 'models', [
    ['model', 'Model', { html: r => `${dot(TINTm(r.model))}${esc(r.model)}` }], ['vendor', 'Maker'], ['agentNames', 'Used by'],
    ['sessions', 'Sessions', { num: 1 }], ['calls', 'Calls', { num: 1, fmt: num }], ['tokens', 'Tokens', { num: 1, fmt: num }],
    ['last', 'Last used', { num: 1, fmt: v => v ? day(v) : '—' }],
  ], rows, { key: 'tokens', dir: -1 });
}
const TINTm = m => tint('model', m);

// One connector can be set up in several files (an older server gives one row for each). Up to three shown, more on a click.
const places = r => r.places ?? [r], few = (l, one) => l.length > 3 ? `<details><summary>${count(l.length, one)}</summary>${l.join('<br>')}</details>` : l.join('<br>');

export async function mcpPage($app, name) {
  document.title = 'MCP connectors | KAUTION'; here([['MCP connectors']]);
  const [all, home] = await Promise.all([get('/api/mcp'), get('/api/home')]), every = withReaders(all, home), list = byAgent(every, name), risky = list.filter(s => s.risk.length), mine = list.filter(s => !s.configured && s.account).length, seen = list.filter(s => !s.configured).length - mine;
  $app.innerHTML = `${head('MCP connectors', `${count(list.length - seen - mine, 'connector')} set up in config files${mine ? `, ${mine} added in your Claude account` : ''}${seen ? `, ${seen} built into an app or with no config file here` : ''}${risky.length ? `; ${risky.length} to look at` : ''}. Choose one to see what it is for and every tool it has.`, name ? '' : picks({ range: false, also: also(every, home) }))}
    ${only(name, '#/mcp', every.length)}
    <section class="card"><div id="t"></div></section>`;
  const shown = list.filter(s => !name || s.name === name).map(s => ({ ...s, toolCount: s.tools?.total ?? 0 }));
  sortable(document.getElementById('t'), 'mcp', [
    ['name', 'Connector', { html: r => `<button type="button" class="linkish" data-row><strong>${esc(r.name)}</strong></button><br><span class="note">${esc(r.transport === 'stdio' ? [r.command, ...r.args].join(' ') : r.url ?? '')}</span>` }],
    ['toolCount', 'Tools', { html: toolCell }], ['readers', 'Used by'], ['source', 'From', { html: r => few([...new Set(places(r).map(p => p.source))].map(esc), 'source') }], ['transport', 'Runs as', { fmt: (v, r) => !(r?.checked ?? r?.configured) ? '—' : v === 'stdio' ? 'Program' : 'Web address' }],
    ['calls', 'Calls', { num: 1 }], ['lastUsed', 'Last used', { num: 1, fmt: v => v ? day(v) : '—' }],
    ['risk', 'Check', { html: r => !(r.checked ?? r.configured) ? '<span class="muted" title="Seen in the logs, but no file on this computer says how it is set up">can’t check: no settings file</span>' : r.risk.length ? r.risk.map(x => `<span class="status fail">${esc(x)}</span>`).join(' ') : '<span class="status pass">ok</span>' }],
    ['file', 'Config file', { html: r => few([...new Set(places(r).map(p => p.file).filter(Boolean))].map(f => pathLink(f, r.account && /^local_/.test(f.split(/[\\/]/).pop()) ? 'Claude app session file' : f.split(/[\\/]/).pop())), 'file') || '—' }], // the whole path on hover
  ], shown, { key: 'calls', dir: -1 });
  rowsOpen(document.getElementById('t'), () => shown, connectorPanel);
}
// The two most used tools and how many more there are. An older server says nothing of tools
const toolCell = r => { const t = r.tools; if (!t) return '—'; if (!t.total) return `<span class="muted">${t.signIn ? 'After you sign in' : 'Not known yet'}</span>`;
  return `<span class="tools-c">${t.top.map(n => `<code>${esc(n)}</code>`).join('')}${t.total > t.top.length ? `<button type="button" class="linkish" data-row aria-label="All ${t.total} tools of ${esc(r.name)}">${t.total - t.top.length} more</button>` : ''}</span>`; };
const runsAs = c => c.url ? `<code>${esc(c.url)}</code>` : c.command ? `<code>${esc([c.command, ...c.args].join(' '))}</code>` : '';
const words = n => n.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim(); // "find_ticket" read as words, for a tool nothing describes
function toolRow(t) {
  const args = t.args.length ? `<details><summary class="note">Takes ${count(t.args.length, 'input')}</summary><dl class="args">${t.args.map(a => `<dt><code>${esc(a.name)}</code>${a.required ? ' <span class="note">needed</span>' : ''}</dt><dd>${esc(a.about) || '<span class="muted">Not described</span>'}</dd>`).join('')}</dl></details>` : '';
  return `<li data-find="${esc((t.name + ' ' + t.about).toLowerCase())}"><p><code>${esc(t.name)}</code><span class="note">${t.calls ? `${count(t.calls, 'call')}${t.last ? `, last ${day(t.last)}` : ''}` : 'not used'}</span></p><p>${t.about ? esc(short(t.about, 600)) : `<span class="muted">${esc(words(t.name))}</span>`}</p>${args}</li>`;
}
// Everything about one connector: what it is for, how it is set up, every tool, and at the end the files behind it
function connectorPanel(row) {
  if (!row.id) return openPanel({ title: row.name, load: () => { throw new Error('not found'); } });
  return openPanel({ title: row.name, sub: esc(`MCP connector · ${row.readers}`), load: async () => {
    const c = await get('/api/mcp-one?id=' + encodeURIComponent(row.id)), a = c.about, bare = c.tools.filter(t => !t.about).length, known = c.checked ?? c.configured;
    const how = c.signIn ? 'It lists its tools only after you sign in to it in your agent.' : !c.tools.length ? 'No agent has written down this connector’s tools here, and none was called yet. KAUTION doesn’t start connectors to ask them; the tools show up once an agent uses it.'
      : [c.listed ? '' : 'Only the tools your agents have used are known. It may have more.', bare ? `${bare === c.tools.length ? 'No agent saved descriptions of them' : `${bare} have no saved description`}, so ${bare === c.tools.length ? 'only names are' : 'only the name is'} shown.` : ''].filter(Boolean).join(' ');
    const file = d => `<li><span>${esc(d.label)}</span><span class="note">${pathLink(d.path)}</span></li>`;
    return `${part('What it is for', a.purpose ? `<div class="say">${prose(a.purpose)}</div><p class="note">From ${esc(a.from)}.</p>` : '<p class="muted">Nothing on this computer describes it.</p>')}
      ${part('Key information', facts([['Runs as', c.url ? 'A web address' : c.command ? 'A program on this ' + esc(META.device) : 'Not known: no settings file here'], [c.url ? 'Address' : 'Command', runsAs(c)], ['Used by', esc(row.readers)], ['Comes from', esc(c.source === 'yours' ? 'You' : c.source)],
        ['Set up for', [...new Set(places(c).map(p => p.scope))].map(s => s === 'global' ? 'Every project' : pathLink(s)).join('<br>')], ['Settings', c.envKeys.length ? `${c.envKeys.map(k => `<code>${esc(k)}</code>`).join(' ')}<br><span class="note">Names only. KAUTION never shows the values.</span>` : ''],
        ['Used', c.calls ? `${count(c.calls, 'call')}${c.lastUsed ? `, last ${when(c.lastUsed)}` : ''}` : 'Not used yet'], ['Check', !known ? '<span class="muted">Can’t check: no settings file</span>' : c.risk.length ? c.risk.map(x => `<span class="status fail">${esc(x)}</span>`).join(' ') : '<span class="status pass">Nothing found</span>']]))}
      <section><h3>Tools <span class="n">${c.tools.length || ''}</span></h3>${how ? `<p class="note">${how}</p>` : ''}${c.tools.length > 12 ? '<input type="search" class="find" placeholder="Find a tool" aria-label="Find a tool">' : ''}<ul class="tools">${c.tools.map(toolRow).join('')}</ul></section>
      ${a.instructions ? `<details class="more-in"><summary>What it tells agents, in full</summary><div class="say">${prose(a.instructions, true)}</div></details>` : ''}
      ${part('Files behind this', a.docs.length ? `<ul class="mini">${a.docs.slice(0, 5).map(file).join('')}</ul>${a.docs.length > 5 ? `<details><summary class="note">${count(a.docs.length - 5, 'more file')}</summary><ul class="mini">${a.docs.slice(5).map(file).join('')}</ul></details>` : ''}` : '<p class="muted">No file on this computer: it is built into the app that uses it.</p>')}`; },
  ready: $in => { const f = $in.querySelector('.find'); if (f) f.oninput = () => $in.querySelectorAll('[data-find]').forEach(li => { li.hidden = !li.dataset.find.includes(f.value.trim().toLowerCase()); }); } });
}

// The agents on this computer that load it: a folder like ~/.agents/skills or a project's .mcp.json is read by several
function withReaders(list, home) {
  const found = new Set((home.agents ?? []).map(a => a.id)), under = Object.fromEntries((home.agents ?? []).filter(a => a.under).map(a => [a.id, a.under]));
  return list.map(s => {
    const r = [...new Set([s.agent, ...(s.readBy ?? [])])].filter(a => a !== 'shared' && (a === s.agent || found.has(a)));
    return { ...s, ids: [...new Set([s.agent, ...(s.readBy ?? [])].flatMap(a => under[a] ? [a, under[a]] : [a]))], // one that runs on another's engine counts under that one, and is still named
      readers: r.length ? r.map(who).join(', ') : 'Any agent that reads ~/.agents' };
  });
}

// The agent filter at the top, unless a search result asked for one by name. also: how many each agent has here. Skills
// and connectors offer the same agents: every one with sessions, skills or connectors, a 0 where it has none. One that only
// runs on another's engine (home.agents[].under) is counted under that one.
const byAgent = (list, name) => name || !F.agent ? list : list.filter(s => s.ids.includes(F.agent));
const also = (list, home) => Object.fromEntries([...new Set([...home.agents.filter(a => a.sessions).map(a => a.id), ...(home.kit ?? list.map(s => s.agent).filter(a => a !== 'shared'))])].map(id => [id, list.filter(s => s.ids.includes(id)).length]));

// "80 skills and 113 packs of 5,218 more": a pack is one row, however many it holds
const skillCount = list => { const packs = list.filter(s => s.pack), n = list.length - packs.length; return !packs.length ? count(n, 'skill') : `${n ? count(n, 'skill') + ' and ' : ''}${count(packs.length, 'pack')} of ${packs.reduce((t, s) => t + s.pack, 0).toLocaleString()}${n ? ' more' : ' skills'}`; };

export async function skillsPage($app, name) {
  document.title = 'Skill library | KAUTION'; here([['Skill library']]);
  const [all, home] = await Promise.all([get('/api/skills'), get('/api/home')]), every = withReaders(all, home), list = byAgent(every, name);
  $app.innerHTML = `${head('Skill library', `${skillCount(list)} ${F.agent && !name ? `for ${esc(who(F.agent))}` : 'installed'}; ${list.filter(s => s.uses).length} used. Choose one to read it.`, name ? '' : picks({ range: false, also: also(every, home) }))}${only(name, '#/skills', every.length)}<section class="card"><div id="t"></div></section>`;
  const shown = list.filter(s => !name || s.name === name);
  sortable(document.getElementById('t'), 'skills', [
    ['name', 'Skill', { html: r => `<button type="button" class="linkish" data-row><strong>${esc(r.name)}</strong></button><br><span class="note">${esc(r.description)}</span>` }],
    ['readers', 'Used by'], ['source', 'From'], ['scope', 'Where', { html: r => r.scope === 'global' ? 'Everywhere' : pathLink(r.scope) }],
    ['uses', 'Uses', { num: 1 }], ['lastUsed', 'Last used', { num: 1, fmt: v => v ? day(v) : '—' }], ['path', 'File', { html: r => pathLink(r.path) }],
  ], shown, { key: 'uses', dir: -1 });
  rowsOpen(document.getElementById('t'), () => shown, skillPanel);
}
// What a skill's heading block sets, in words. A name not listed here is shown as it is written
const SETS = { 'allowed-tools': 'May use without asking', 'argument-hint': 'Asks for', 'disable-model-invocation': 'Only runs when you ask', 'user-invocable': 'You can start it by name', model: 'Model', license: 'Licence', version: 'Version', compatibility: 'Needs', metadata: 'More' };
// One skill: what it does and when it is used, what it may do, then its whole file, and the files that come with it
function skillPanel(row) {
  return openPanel({ title: row.name, sub: esc(`${row.pack ? 'Pack of skills' : 'Skill'} · ${row.readers}`), load: async () => {
    const s = await get('/api/skill?path=' + encodeURIComponent(row.path)), rel = f => f.slice(s.folder.length + 1);
    return `${part('What it does, and when an agent uses it', s.description ? `<p>${esc(s.description)}</p>` : '<p class="muted">Its file has no description, so an agent may not know when to use it.</p>')}
      ${part('Key information', facts([['Used by', esc(row.readers)], ['Comes from', esc(s.source === 'yours' ? 'You' : s.source)], ['Works in', s.scope === 'global' ? 'Every project' : pathLink(s.scope)], ['Used', s.uses ? `${count(s.uses, 'time')}${s.lastUsed ? `, last ${when(s.lastUsed)}` : ''}` : 'Not used yet'], ...s.sets.map(([k, v]) => [SETS[k] ?? k, esc(v === 'true' ? 'Yes' : v === 'false' ? 'No' : v)])]))}
      ${s.error ? `<p class="err">${esc(s.error)}</p>` : ''}
      ${s.members ? part(`Its ${count(s.members.length, 'skill')}`, `<ul class="tools">${s.members.map(m => `<li><p>${pathLink(m.path, m.name)}</p><p>${esc(m.about)}</p></li>`).join('')}</ul>`) : s.error ? '' : part('What it tells the agent to do', s.text ? `<div class="say doc">${prose(s.text, true)}</div>${s.cut ? '<p class="note">Only the first part is shown. Open the file for the rest.</p>' : ''}` : '<p class="muted">Its file holds only the heading.</p>')}
      ${s.files.length ? `<details class="more-in"><summary>${count(s.files.length + s.more, 'other file')} in its folder</summary><ul class="mini">${s.files.map(f => `<li>${pathLink(f, rel(f))}</li>`).join('')}</ul>${s.more ? `<p class="note">${s.more} more in the folder.</p>` : ''}</details>` : ''}
      ${part('File', `<p>${pathLink(s.path)}</p><p class="note">Folder: ${pathLink(s.folder)}</p>`)}`; } });
}
