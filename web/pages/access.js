// Access review: calls that touched secrets, config that runs code, or an agent's instructions and memory. You acknowledge
// each one or mark it as needing a guardrail. The suggestions are text to copy; the Guardrails page shows them the same way.
import { esc, count, short, file, when, tilde, pathLink, who, get, post, diffHtml, here, TINT, NAMES, soFar } from '../ui.js';
import { refreshAlerts } from '../shell.js';
import { toSession } from './where.js';
import { openPanel, closePanel, facts, part } from '../panel.js';

const CHIP = { secret: 'Secret', exec: 'Runs code', steer: 'Steers the agent' };
const VERB = { read: 'read', write: 'changed', run: 'ran a command on' };
const STATE = { pending: 'Not reviewed', guard: 'Needs a guardrail', ok: 'Acknowledged' };
const TABS = { ...STATE, all: 'All' };
const lines = t => String(t ?? '').split('\n').filter((l, i, a) => l || i < a.length - 1).map(l => /^[+-]/.test(l) ? [l[0], l.slice(1)] : [' ', l.replace(/^ /, '')]);
const option = (v, n, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(n)}</option>`;

// ---------- One suggestion ----------
export const refLinks = (ids, refs) => ids.map(r => refs[r]).filter(Boolean).map(r => r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)}</a>` : esc(r.name)).join(', ');
export const READING = 'Which guidance goes with which suggestion is KAUTION’s own reading of the documents, not a quote from them.';
let ids = 0;
export function suggestion(s, { refs, practices }, basis = '') {
  const id = 'sg' + ids++;
  return `<li class="sugg${s.inPlace ? ' set' : ''}"><h4>${esc(s.title)}${s.inPlace ? ' <span class="status pass">In place</span>' : s.best ? ' <span class="chip">Best fit</span>' : ''}</h4>
    ${basis}<p>${esc(s.why)}</p>${s.inPlace ? `<p class="note">${esc(s.inPlace)}</p>` : ''}
    <p class="note">Where: ${s.where.replace(/^(~\/[\w./-]+\.\w+)?([^]*)$/, (_, f, rest) => (f ? pathLink(f) : '') + esc(rest))}</p>
    <div class="copy"><pre class="snip" id="${id}">${esc(s.code)}</pre><button type="button" data-copy="${id}" aria-label="Copy: ${esc(s.title)}">Copy</button></div>
    <p class="note">${esc(practices[s.practice] ?? s.practice)}. Guidance: ${refLinks(s.refs, refs)}</p></li>`;
}

// ---------- The page ----------
// a project's file from the project folder down, any other from your home folder
const inside = i => { const s = t => t.replace(/\\/g, '/').toLowerCase(), root = i.project && s(i.project).replace(/\/+$/, '') + '/'; return root && s(i.target).startsWith(root) ? i.target.slice(root.length) : tilde(i.target); };
const refused = i => [i.declined && (i.declined === i.count ? 'You declined it' : `You declined ${i.declined} of ${i.count}`), i.blocked && (i.blocked === i.count ? 'A rule or check blocked it' : `A rule or check blocked ${i.blocked} of ${i.count}`)].filter(Boolean).join(' · ');
const inSession = x => `<a href="${x.at ? toSession(x.id, x.at.chapter, x.at.step) : `#/s/${encodeURIComponent(x.id)}`}">${esc(short(x.title || 'an untitled session', 70))}</a>`;
// What it did to the file, most serious first. An older server says only the tool: then as before
const DID = { sent: 'sent', deleted: 'deleted', wrote: 'wrote to', copied: 'copied', read: 'read', loaded: 'loaded', used: 'used' }, OP = { sent: 'Sent out', deleted: 'Deleted', wrote: 'Write', copied: 'Copy', read: 'Read', loaded: 'Read', used: 'Used' };
const TRY = { sent: 'send', deleted: 'delete', wrote: 'write to', copied: 'copy', read: 'read', loaded: 'load', used: 'use' }; // every time was refused
const verb = i => { const no = i.declined + i.blocked >= i.count; return i.ops?.length ? `${no ? 'tried to ' : ''}${i.ops.slice(0, 2).map(o => (no ? TRY : DID)[o]).join(' and ')}` : VERB[i.action]; };
const badge = ops => [...new Set((ops ?? []).map(o => OP[o]))].map(o => `<span class="chip op">${o}</span>`).join('');
const answers = i => { const b = (to, text) => `<button type="button" data-answer="${to}">${text}</button>`; return i.state === 'pending' ? b('ok', 'Acknowledge') + b('guard', 'Needs a guardrail') : b('', 'Undo'); };
const titleOf = i => `${who(i.agent)} ${verb(i)} ${i.action === 'run' ? i.matched : inside(i)}`;
// One line for each. Choosing it opens the rest under it, and the details beside it
function item(i, d, open) {
  const no = refused(i), more = [
    i.fresh ? `<p class="note">${count(i.fresh, 'new time')} since you answered it.</p>` : '',
    i.inSessions > 1 ? `<details><summary>${count(i.inSessions - 1, 'other session')}</summary><ul class="mini">${i.sessions.slice(1).map(x => `<li>${inSession(x)}<span class="note">${x.count > 1 ? `${x.count} times, last ` : ''}${when(x.last || null)}</span></li>`).join('')}</ul>${i.inSessions > i.sessions.length ? `<p class="note">The latest ${i.sessions.length} are shown.</p>` : ''}</details>` : '',
    i.action === 'run' ? `<pre class="snip">${esc(i.target)}</pre>` : i.diff ? `<details open><summary>The latest change</summary>${diffHtml(lines(i.diff))}</details>` : `<p class="note">${pathLink(i.target)}</p>`,
    `<details data-guards><summary>Check guardrails</summary><ul class="suggs">${i.suggestions.map(s => suggestion(s, d)).join('')}</ul></details>`].join('');
  return `<li class="acc${open ? ' open' : ''}" data-key="${esc(i.key)}" data-last="${i.last}"><div class="line"><div>
      <h3><span class="chip k-${esc(i.tier)}" title="${esc(d.names[i.tier].name)}">${CHIP[i.tier]}</span>${badge(i.ops)} <i class="dot ${TINT[i.agent] ?? 'm0'}"></i><button type="button" class="linkish" data-row aria-expanded="${!!open}">${esc(short(titleOf(i), 170))}</button></h3>
      <p class="note">${i.count > 1 ? `${i.count} times${i.inSessions > 1 ? ` in ${count(i.inSessions, 'session')}` : ''}, last ` : ''}${when(i.last || null)} in ${inSession(i.sessions?.[0] ?? { id: i.session, title: i.title })}${i.project ? ` · <a href="#/p/${encodeURIComponent(i.project)}">${esc(i.projectName ?? file(i.project))}</a>` : ''}${no ? ` · <strong>${no}</strong>` : ''}</p></div>
    <span class="review" role="group" aria-label="Review: ${esc(titleOf(i))}"><span class="verdict v-${i.state === 'guard' ? 'real' : i.state === 'ok' ? 'fixed' : 'new'}">${STATE[i.state]}</span>
      ${answers(i)}</span></div>
    <div class="more" ${open ? '' : 'hidden'}>${more}</div></li>`;
}

// ---------- The details, at the right ----------
const TYPE = t => NAMES[t] ?? String(t).replace(/_/g, ' '), keysOf = l => `<ul class="mini">${l.map(s => `<li><span>${s.name ? `<code>${esc(s.name)}</code> ` : ''}<span class="note">${esc(TYPE(s.type))}</span></span><code>${esc(s.masked)}</code></li>`).join('')}</ul>`;
const reads = c => c.ops.some(o => /^(read|loaded|sent|copied|used)$/.test(o)), writes = c => c.ops.includes('wrote'), STOOD = { refused: '<span class="status warn">Refused, so it did not run</span>', failed: '<span class="status fail">It failed, so part of this may not have happened</span>', unknown: 'How it ended is not recorded', ran: '' };
// One time it happened: read or write, how, and what is known of the contents
function once(c) {
  const no = c.state === 'refused', saw = c.saw.filter(s => s.type !== 'env_file'), put = c.put.filter(s => s.type !== 'env_file');
  const read = !reads(c) || no ? '' : part('What it read', `${c.lines ? `<p>Lines ${c.lines.from}${c.lines.to ? ` to ${c.lines.to}` : ' on'}.</p>` : ''}${saw.length ? `<p>These were in what came back to the agent. If it was more than one file, some can be from another.</p>${keysOf(saw)}` : '<p>KAUTION saw no key or personal data in what came back to the agent.</p>'}<p class="note">KAUTION doesn’t keep what a file held, only the keys and personal data it recognised, masked.</p>`);
  const wrote = !writes(c) || no ? '' : part('What it wrote', c.diff ? diffHtml(lines(c.diff)) : c.wrote ? `<pre>${esc(c.wrote)}</pre>${c.cut ? '<p class="note">The command was long, and only its start is kept, so this can be cut short.</p>' : ''}` : `<p>${put.length ? 'These were in the command:' : 'The command doesn’t say the words it wrote, so they are not known. The command is below.'}</p>${put.length ? keysOf(put) : ''}`);
  return `${facts([['Did', `${badge(c.ops)}${STOOD[c.state] ? ` ${STOOD[c.state]}` : ''}`], ['How', c.how.map(esc).join('<br>')], ['File', [...new Set(c.files)].map(f => pathLink(f)).join('<br>')], ['When', esc(when(c.ts || null))], ['Session', inSession({ id: c.session, title: c.title, at: c.at })]])}
    ${read}${wrote}
    ${c.ops.includes('deleted') && c.diff ? part('What was in it', diffHtml(lines(c.diff))) : ''}
    ${c.command ? `<details class="more-in"><summary>The command</summary><pre>${esc(c.command)}</pre>${c.cut ? '<p class="note">Only its first 2,000 characters are kept.</p>' : ''}</details>` : ''}`;
}
async function details(i, d) {
  const x = await get('/api/access-one?key=' + encodeURIComponent(i.key)), [last, ...rest] = x.calls;
  return `<p>${esc(d.names[i.tier].why)}</p>
    ${once(last)}
    ${x.now?.names.length ? part('In the file now', `<p>${x.now.names.map(n => `<code>${esc(n)}</code>`).join(', ')}</p><p class="note">The names set in ${pathLink(x.now.path)} at this moment, without their values. It can have been different then.</p>`) : ''}
    ${rest.length ? part(`${count(rest.length + x.more, 'earlier time')}`, rest.map(c => `<details class="time"><summary>${badge(c.ops)} ${esc(when(c.ts || null))}</summary>${once(c)}</details>`).join('') + (x.more ? `<p class="note">The latest ${x.calls.length} are shown.</p>` : '')) : ''}
    <section class="p-answer"><h3>Your answer</h3><p><span class="verdict v-${i.state === 'guard' ? 'real' : i.state === 'ok' ? 'fixed' : 'new'}">${STATE[i.state]}</span> ${answers(i)}</p></section>`;
}

const PICKS = ['state', 'kind', 'agent', 'project', 'session'];
export async function accessPage($app, p) {
  document.title = 'Access review | KAUTION'; here([['Access review']]);
  const f = { state: p.get('state') ?? 'pending', kind: p.get('kind') ?? '', agent: p.get('agent') ?? '', project: p.get('project') ?? '', session: p.get('session') ?? '' };
  let key = p.get('key'); // the one a session's step links to
  const link = more => { const q = new URLSearchParams(Object.entries({ ...f, ...more }).filter(([k, v]) => v && !(k === 'state' && v === 'pending'))).toString(); return '#/access' + (q ? '?' + q : ''); };
  const opened = new Set(); // rows left open, also after an answer
  const draw = async () => {
    const d = await get('/api/access?' + new URLSearchParams(PICKS.map(k => [k, k === 'state' && f.state === 'all' ? '' : f[k]])));
    const n = k => k === 'all' ? Object.values(d.states).reduce((a, b) => a + b, 0) : d.states[k] ?? 0, some = Object.values(d.states).length, picked = f.kind || f.agent || f.project || f.session;
    const sel = (k, label, opts) => `<label>${label} <select data-pick="${k}">${option('', 'All', f[k])}${opts.map(([v, t]) => option(v, t, f[k])).join('')}</select></label>`;
    ids = 0;
    $app.innerHTML = `<div class="page-h"><div><h1>Access review</h1><p>Each time an agent read or used a secret, or changed config that runs code or the instructions and memory that steer it. Choose one to see whether it read or wrote, and what. Acknowledge what you expected, and mark the rest “Needs a guardrail”. This changes only KAUTION, never an agent.</p></div><p><a href="#/guardrails">See guardrails per agent</a></p></div>
      <nav class="tabs" aria-label="Review state">${Object.entries(TABS).map(([k, t]) => `<a href="${link({ state: k })}" ${k === f.state ? 'aria-current="page"' : ''}>${t} <span class="n">${n(k)}</span></a>`).join('')}</nav>
      ${d.agents.length ? `<div class="filters">${sel('kind', 'Kind', Object.entries(d.names).map(([k, t]) => [k, `${t.name} (${d.kinds[k] ?? 0})`]))}${d.agents.length > 1 ? sel('agent', 'Agent', d.agents.map(a => [a, who(a)])) : ''}${d.projects.length > 1 ? sel('project', 'Project', d.projects.map(x => [x.path, x.name ?? file(x.path)])) : ''}</div>` : ''}
      ${f.session ? `<p class="note">Only from one session. <a href="${link({ session: '' })}">Show every session</a> or <a href="#/s/${encodeURIComponent(f.session)}">go back to it</a></p>` : ''}
      <section class="card" id="view">${d.items.length ? `<ul class="accs">${d.items.map(i => item(i, d, opened.has(i.key))).join('')}</ul>${d.total > d.items.length ? `<p class="note">Showing the first ${d.items.length} of ${d.total}, secrets first. Answer these or filter to see the rest.</p>` : ''}`
        : `<p class="empty">${!d.agents.length ? soFar('No agent has touched a secret, config or instruction file in what KAUTION has read.') : picked && !some ? 'Nothing matches these filters.' : f.state === 'pending' ? soFar('Nothing left to review.') : 'Nothing here.'}</p>`}</section>
      <p class="note" style="margin-top:12px">Each file is listed once for a project and agent, with its sessions inside; a new call to it needs a new look. A command is listed only when it used a secret or changed one of the other files, not when it only names one. A change to <code>package.json</code> is listed when it touches a script that runs by itself. A change to an instruction file can also be an alert: answering it here answers the alert too, and the other way round. ${READING}</p>`;
    $app.querySelectorAll('[data-pick]').forEach(s => { s.onchange = () => { location.hash = link({ [s.dataset.pick]: s.value }); }; });
    $app.querySelectorAll('[data-answer]').forEach(b => { b.onclick = () => answer(b); });
    const list = $app.querySelector('.accs');
    if (list) list.onclick = e => {
      const own = e.target.closest('a, button, summary, input, select, pre'), line = e.target.closest('.line'); if (!line || own && !own.matches('[data-row]') || !own && String(getSelection())) return;
      const li = line.closest('.acc'), i = d.items.find(x => x.key === li.dataset.key), open = !li.classList.contains('open'), b = li.querySelector('[data-row]');
      li.classList.toggle('open', open); li.querySelector('.more').hidden = !open; b.setAttribute('aria-expanded', String(open)); open ? opened.add(i.key) : opened.delete(i.key);
      if (!open) return closePanel();
      b.focus({ preventScroll: true });
      openPanel({ title: titleOf(i), sub: esc(`${CHIP[i.tier]} · ${i.projectName ?? (i.project ? file(i.project) : 'No project')}`), wide: true, load: () => details(i, d), ready: $in => { $in.querySelectorAll('[data-answer]').forEach(x => { x.onclick = async () => { const real = [...$app.querySelectorAll('.acc')].find(y => y.dataset.key === i.key)?.querySelector(`.review [data-answer="${x.dataset.answer}"]`); closePanel(false); if (real) await answer(real); }; }); } });
    };
  };
  const answer = async b => {
    const all = () => [...$app.querySelectorAll('.acc')], li = b.closest('.acc'), at = all().indexOf(li), key = li.dataset.key, buttons = li.querySelectorAll('[data-answer]');
    buttons.forEach(x => { x.disabled = true; });
    try { await post('/api/access-review', { keys: [key], state: b.dataset.answer || null, seen: { [key]: +li.dataset.last } }); }
    catch (e) { buttons.forEach(x => { x.disabled = false; }); alert(e.message); b.focus(); return; }
    refreshAlerts(); await draw();
    // stay on it, or on the one that took its place when it moved to another tab
    const now = all(), next = now.find(x => x.dataset.key === key) ?? now[Math.min(at, now.length - 1)];
    (next?.querySelector('[data-answer]') ?? $app.querySelector('.tabs [aria-current]'))?.focus({ preventScroll: !!next });
  };
  await draw();
  const li = key && [...$app.querySelectorAll('.acc')].find(x => x.dataset.key === key); key = null;
  if (li) { li.classList.add('back-here'); li.scrollIntoView({ block: 'center' }); li.querySelector('button')?.focus({ preventScroll: true }); }
}
