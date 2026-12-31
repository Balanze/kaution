// Kaution MCP: one connector for any coding agent. Turn it on, add it, see which agents have it, and choose what is left out.
import { esc, num, when, file, count, pathLink, tilde, get, post, here } from '../ui.js';

let way = 'ask'; // the way to add it that is open, kept while you move between pages
let picking = false; // choosing projects while every one is shared
const names = { list_projects: 'the project list', project_overview: 'a project’s overview', project_history: 'a project’s history', session_brief: 'a session', session_transcript: 'a whole session', search_history: 'search', alerts: 'alerts', security_posture: 'security posture', access_review: 'the access review', guardrails: 'guardrails', audit_log: 'the audit log', token_usage: 'token usage', inventory: 'the inventory' };

// What can stop it from starting, and what to do
const TROUBLE = [
  ['Node isn’t on the PATH', 'That’s fine. The setup names Node by its full path, so an app opened from the Dock, Finder or Start menu finds it too.'],
  ['You updated or removed Node, or moved KAUTION', 'The old path may be gone. Start KAUTION again, copy the setup from this page and replace the old one.'],
  ['The agent runs somewhere else', 'In WSL, a dev container, over SSH or in the cloud, the agent can’t reach a program on this computer. Install KAUTION where the agent runs and add it from there.'],
  ['On a Mac, KAUTION is in Documents, Desktop or Downloads', 'macOS may ask whether the agent’s app can use that folder. Allow it, or move KAUTION to another folder.'],
  ['On Linux, the agent is a Snap or Flatpak app', 'These run closed off from the rest of the computer, and may not be allowed to start Node. Use the agent’s ordinary package instead.'],
  ['It starts, but answers that sharing is off', 'Choose which projects to share at the top of this page.'],
];

// A form the agent shows, field by field, in its own order
const form = w => `<dl class="form-k">${w.fields.map((f, i) => `<dt>${esc(f.name)}</dt><dd>${f.pick ? `Choose <strong>${esc(f.text)}</strong>` : f.text ? `<div class="copy"><pre class="snip" id="way-${w.id}-${i}">${esc(f.text)}</pre><button type="button" data-copy="way-${w.id}-${i}" aria-label="Copy: ${esc(f.name)}">Copy</button></div>` : '<span class="note">Leave empty</span>'}</dd>`).join('')}</dl>`;

export async function connectorPage($app) {
  document.title = 'Kaution MCP | KAUTION';
  here([['Kaution MCP']]);
  const d = await get('/api/connector'), on = d.state === 'on', part = d.state === 'part', title = p => p.name || file(p.path);
  const again = async () => { const y = scrollY; await connectorPage($app); scrollTo(0, y); };
  const act = body => post('/api/share', body).then(again).catch(e => alert(e.message));
  const shut = d.projects.filter(p => p.closed), open = d.projects.filter(p => !p.closed); // shut: you set the project to Restricted, so nothing in it is shared
  const hidden = open.reduce((n, p) => n + p.restricted, 0), out = open.filter(p => !p.included), few = d.projects.filter(p => p.read);
  const choose = !on || picking, before = new Set(on ? few.map(p => p.path) : part ? few.map(p => p.path) : d.kept.projects); // the boxes: one project each to share, or, with every one shared, to leave out
  const using = d.agents.filter(a => a.setUp || a.last), status = a => a.last ? `<span class="status pass">Connected</span> <span class="note">last ${when(a.last)}</span>` : a.setUp ? '<span class="chip">Added</span> <span class="note">not started yet</span>' : '<span class="note">Not added</span>';

  $app.innerHTML = `<div class="page-h"><div><h1>Kaution MCP</h1><p>Add it to any coding agent, then ask that agent about your other projects, sessions, drill down on alerts and enforce guardrails.</p></div></div>
    <section class="solid pad mcp-on"><div><h2>${on ? 'On for every project' : part ? `On for ${count(few.length, 'project')}` : 'Off'}</h2>
      <p class="note">${on ? `Agents you add it to can read ${count(few.length, 'project')}${out.length ? `, ${out.length} left out` : ''}${shut.length ? `, ${shut.length} Restricted` : ''}. They can’t change anything.` : part ? `You chose: ${few.map(p => esc(title(p))).join(', ')}. New projects stay out. Posture, guardrails and what is set up are about the whole computer, so they need every project.` : 'No agent can read anything until you choose what to share.'}</p></div>
      <p class="acts">${on ? picking ? '' : '<button id="k-pick">Choose projects</button>' : `<button id="k-pick" class="${part ? '' : 'primary'}">Choose projects</button><button id="k-on">Share every project</button>`}${on || part ? '<button id="k-off">Turn off</button>' : ''}</p></section>

    <section class="solid pad"><h2>Add it to your agent</h2>
      <div class="tabs" role="group" aria-label="How to add it">${d.ways.map(w => `<button type="button" data-way="${w.id}" aria-pressed="${w.id === way}">${esc(w.name)}</button>`).join('')}</div>
      ${d.ways.map(w => `<div data-panel="${w.id}" ${w.id === way ? '' : 'hidden'}><p class="note">${esc(w.note)}</p>${w.fields ? form(w) : `<div class="copy"><pre class="snip" id="way-${w.id}">${esc(w.text)}</pre><button type="button" data-copy="way-${w.id}" aria-label="Copy: ${esc(w.name)}">Copy</button></div>`}${w.examples ? `<p class="note">Some agents can add it from a terminal. For example:</p>${w.examples.map((x, i) => `<p><strong>${esc(x.name)}</strong> <span class="note">${esc(x.note)}</span></p><div class="copy"><pre class="snip" id="ex${i}">${esc(x.text)}</pre><button type="button" data-copy="ex${i}" aria-label="Copy: ${esc(x.name)}">Copy</button></div>`).join('')}` : ''}</div>`).join('')}
      <p class="note">KAUTION never changes an agent’s settings. The agent starts the connector on this computer, so agents that run only in the cloud can’t use it.</p>
      <details class="fix-k"><summary>If it doesn’t start</summary><dl>${TROUBLE.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details></section>

    <section class="solid pad"><h2>Then ask</h2><ul class="asks-k">${d.tools.map((t, i) => `<li><span><strong>${esc(t.title)}</strong><span id="q${i}">${esc(t.ask)}</span></span><button type="button" data-copy="q${i}" aria-label="Copy: ${esc(t.ask)}">Copy</button></li>`).join('')}</ul>
      <p class="note">For guardrails, your agent shows you the exact change, makes it once you agree, and checks with KAUTION that it is in place.</p></section>

    <section class="solid pad"><h2>Agents on this computer</h2>${d.agents.length || d.others.length ? `<div class="table mcp-agents"><table><thead><tr><th>Agent</th><th>Kaution MCP</th><th>Its MCP settings</th></tr></thead><tbody>
      ${[...using, ...d.agents.filter(a => !using.includes(a))].map(a => `<tr><td>${esc(a.name)}</td><td>${status(a)}</td><td>${a.file ? a.there ? pathLink(a.file) : `${esc(tilde(a.file))} <span class="note">not made yet</span>` : '<span class="note">See the agent’s own documentation</span>'}</td></tr>`).join('')}
      ${d.others.map(o => `<tr><td>${esc(o.name)}</td><td>${status(o)}</td><td></td></tr>`).join('')}</tbody></table></div>` : '<p class="note">No agent found yet. You can still add it to one.</p>'}</section>

    <details class="solid" id="k-which" ${out.length || shut.length || choose ? 'open' : ''}><summary>Projects it can read <span class="chip">${choose && !on ? part ? `${few.length} chosen` : 'None yet' : out.length ? `${out.length} left out` : 'None left out'}</span>${shut.length ? ` <span class="chip Restricted">${shut.length} Restricted</span>` : ''}</summary><div class="pad">
      <p class="note">${choose ? 'Tick the projects connected agents may read, then share them. New projects stay out until you tick them.' : 'Untick a project to leave it out. New projects are included.'}${hidden ? ` What was said in ${count(hidden, 'Restricted session')} is never shared.` : ''}</p>
      <ul class="picks">${d.projects.map((p, i) => p.closed ? '' : `<li><label><input type="checkbox" data-${choose ? 'c' : 'p'}="${i}" ${(choose ? before.has(p.path) : p.included) ? 'checked' : ''}> <span>${esc(title(p))} <span class="note">${count(p.sessions, 'session')}${p.restricted ? `, ${p.restricted} Restricted` : ''}</span></span></label></li>`).join('') || '<li class="note">No projects recorded yet.</li>'}</ul>
      ${choose && open.length ? `<p class="actions"><button type="button" id="k-save" class="primary">Share ticked projects</button>${picking ? '<button type="button" id="k-back">Cancel</button>' : ''} <span class="note" id="k-none" role="status"></span></p>` : ''}
      <h3 class="shut-h">Restricted projects</h3>
      ${shut.length ? `<p class="note">You set ${shut.length === 1 ? 'this one' : 'these'} to Restricted, so nothing in ${shut.length === 1 ? 'it' : 'them'} is shared, not even the name. To share one, open it and change its label.</p><ul class="shut-k">${shut.map(p => `<li><a href="#/p/${encodeURIComponent(p.path)}">${esc(title(p))}</a> <span class="note">${count(p.sessions, 'session')}</span></li>`).join('')}</ul>`
        : '<p class="note">None. To keep a whole project back, open it and set its label to Restricted.</p>'}</div></details>

    <details class="solid"><summary>What agents read <span class="chip">${d.reads.length === 50 ? 'Last 50' : d.reads.length}</span></summary><div class="pad">${d.reads.length ? `<ul class="plain">${d.reads.map(r => `<li>${when(r.ts)}: ${esc(r.client)} read ${esc(names[r.tool] ?? r.tool)}${r.project ? ` in ${esc(file(r.project))}` : ''}${r.session_id ? ` (<a href="#/s/${encodeURIComponent(r.session_id)}">session</a>)` : ''} <span class="note">${num(r.bytes)} bytes</span></li>`).join('')}</ul>` : '<p class="note">Nothing yet. Every read is listed here and in Audit logs.</p>'}</div></details>

    <dialog id="k-warn" aria-labelledby="k-warn-h"><form method="dialog"><h2 id="k-warn-h"></h2>
      <dl><dt>Sent to</dt><dd>Each agent you add it to, and so the company whose model it uses.</dd>
        <dt>What</dt><dd>Session titles, goals, results, decisions, file paths, commands, failed steps, and what you asked and the agent answered, in full. Also <span id="k-also"></span>. Sensitive values stay masked.</dd>
        <dt>Which</dt><dd id="k-list" hidden></dd><dd id="k-every">${out.length ? `Every project but the ${out.length} you left out` : 'Every project'}${shut.length ? `${out.length ? ' and' : ' but'} the ${shut.length} you set to Restricted` : ''}, and new ones as you start them.</dd>
        <dt>Never sent</dt><dd>Real values of keys or personal data, and what was said in Restricted sessions${hidden ? ` (${hidden} now)` : ''}.</dd></dl>
      <p class="actions"><button value="cancel" autofocus>Cancel</button><button value="on" class="primary">Share</button></p></form></dialog>`;

  const $ = id => document.getElementById(id), dlg = $('k-warn');
  let list = null; // the projects being shared; null is every one
  const warn = l => { list = l; $('k-warn-h').textContent = l ? `Let the agents you add it to read ${count(l.length, 'project')}?` : 'Let the agents you add it to read every project?';
    $('k-also').textContent = l ? 'the alerts, access reviews, audit log and token use of these projects' : 'alerts, access reviews, guardrails, the audit log, token use, and your connectors and skills';
    $('k-list').hidden = !l; $('k-every').hidden = !!l; $('k-list').textContent = l ? `${l.map(title).join(', ')}. New projects stay out.` : ''; dlg.returnValue = ''; dlg.showModal(); };
  $('k-on')?.addEventListener('click', () => warn(null));
  $('k-pick')?.addEventListener('click', async () => { if (on) { picking = true; await again(); } $('k-which').open = true; $('k-which').scrollIntoView({ block: 'start' }); $app.querySelector('[data-c]')?.focus({ preventScroll: true }); });
  $('k-back')?.addEventListener('click', () => { picking = false; again(); });
  $('k-save')?.addEventListener('click', () => { const l = [...$app.querySelectorAll('[data-c]:checked')].map(x => d.projects[x.dataset.c]); if (l.length) warn(l); else $('k-none').textContent = on || part ? 'Tick at least one, or use Turn off.' : 'Tick at least one.'; });
  $('k-off')?.addEventListener('click', () => act({ all: true, on: false }));
  dlg.addEventListener('close', () => { if (dlg.returnValue === 'on') { picking = false; act(list ? { projects: list.map(p => p.path) } : { all: true, on: true }); } });
  $app.querySelectorAll('[data-way]').forEach(b => { b.onclick = () => { way = b.dataset.way;
    $app.querySelectorAll('[data-way]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); $app.querySelectorAll('[data-panel]').forEach(x => { x.hidden = x.dataset.panel !== way; }); }; });
  $app.querySelectorAll('[data-p]').forEach(c => { c.onchange = async () => { const p = d.projects[c.dataset.p];
    try { await post('/api/share', { project: p.path, include: c.checked }); const open = [...$app.querySelectorAll('details')].map(x => x.open); await again(); $app.querySelectorAll('details').forEach((x, i) => { x.open = open[i]; }); $app.querySelector(`[data-p="${c.dataset.p}"]`)?.focus({ preventScroll: true }); }
    catch (e) { c.checked = !c.checked; alert(e.message); } }; });
}
