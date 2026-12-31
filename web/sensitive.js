import { esc, count, short, file, pathLink, NAMES, META, who, get, post, soFar } from './ui.js';
import { VERDICT, LABEL_NOTE, RESTART, level } from './review.js';
import { dataType, land, purpose, reviewLink, status } from './pages/found.js';

const STATE = { there: 'Still there', removed: 'No longer in the file', gone: 'File deleted', unchecked: 'Could not check' };
const WAY = { typed: () => 'You typed it', history: () => 'You typed it', wrote: a => `${a} wrote it into a file`, read: a => `${a} read it from a file`, memory: a => `${a} saved it in its notes or instructions`,
  command: a => `${a} used it in a command`, output: () => 'A command printed it', web: a => `${a} saw it on a web page`, service: a => `A connected tool sent it to ${a}`, unknown: () => 'Not known' };
const few = (list, n, one) => list.slice(0, n).join('') + (list.length > n ? `<li><details><summary>${count(list.length - n, one)} more</summary><ul>${list.slice(n).join('')}</ul></details></li>` : '');

const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M4 20L20 4"/></svg>';
// A masked value with a button that shows the real one. An .env finding is only a file name, so there is nothing to show.
export const masked = (project, type, value) => `<span class="masked"><code>${esc(value)}</code>${type === 'env_file' ? '' : `<button class="eye" data-reveal='${esc(JSON.stringify([project ?? '', type, value]))}' aria-expanded="false" aria-label="Show the real value" title="Show the real value">${ICON}</button>`}</span>`;

function revealed(list) {
  if (!list.length) return `<p>The original is gone from this ${META.device}. Only the masked form is left.</p>`;
  return `${list.length > 1 ? `<p>This mask stands for ${list.length} different values.</p>` : ''}${list.map(s => `<div class="real"><p><code class="value">${esc(s.value)}</code></p>
    <p class="note">${s.file ? `In ${pathLink(s.file)}${s.line ? `, line ${s.line}` : ''}` : `In ${esc(who(s.agent))}’s log of <a href="#/s/${encodeURIComponent(s.session)}">${esc(short(s.title || 'an untitled session', 60))}</a>`}</p>
    <pre>${esc(s.before)}<mark>${esc(s.value)}</mark>${esc(s.after)}</pre></div>`).join('')}<p class="note">Read just now from where it was found. KAUTION does not save it.</p>`;
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-reveal]'); if (!b) return;
  const row = b.closest('tr'), set = on => { b.setAttribute('aria-expanded', on); b.title = on ? 'Hide the real value' : 'Show the real value'; b.setAttribute('aria-label', b.title); };
  if (b.getAttribute('aria-expanded') === 'true') { b.box?.remove(); return set(false); }
  set(true);
  const inner = Object.assign(document.createElement('div'), { className: 'reveal', textContent: 'Looking it up…' });
  inner.setAttribute('role', 'status');
  if (row) { b.box = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = row.cells.length; td.append(inner); b.box.append(td); row.after(b.box); }
  else { b.box = inner; b.closest('.item').append(inner); }
  const [project, type, value] = JSON.parse(b.dataset.reveal);
  try { inner.innerHTML = revealed(await post('/api/reveal', { project, type, masked: value })); } catch (err) { inner.textContent = `Could not look it up. ${err.message}`; }
});

function item(i, all, from) {
  const logs = new Map();
  for (const u of i.uses) if (u.log) logs.set(u.agent, (logs.get(u.agent) ?? new Set()).add(u.session));
  const stored = i.files.map(f => `<li><span class="path">${pathLink(f.path)}</span> <span class="${f.state === 'there' ? 'still' : 'note'}">${STATE[f.state]}${f.line ? `, line ${f.line}` : ''}</span></li>`);
  for (const [a, s] of logs) stored.push(`<li>${who(a)}’s own log of ${count(s.size, 'session')}</li>`);
  if (i.uses.some(u => u.how === 'history')) stored.push('<li>Claude’s list of past prompts</li>');
  const seen = new Set(), got = i.uses.filter(u => { const k = [u.session, u.chapter, WAY[u.how]('')].join(); return !seen.has(k) && seen.add(k); })
    .map(u => `<li>${esc(WAY[u.how](who(u.agent)))}, in <a href="#/s/${encodeURIComponent(u.session)}/chapters${u.chapter >= 0 ? `/${u.chapter + 1}${u.event ? `?step=${encodeURIComponent(u.event)}` : ''}` : ''}">${esc(short(u.title || 'an untitled session', 60))}</a>${u.chapter >= 0 ? `, chapter ${u.chapter + 1}` : ''}</li>`);
  const id = [i.project ?? '', i.type, i.masked];
  return `<li class="item" data-case="${esc(i.case ?? '')}"><div class="what"><h3>${dataType(i.type)} ${esc(NAMES[i.type] ?? i.type)}</h3>${masked(i.project, i.type, i.masked)}
      ${all && i.project ? `<p class="note">In <a href="#/p/${encodeURIComponent(i.project)}/sensitive">${esc(file(i.project))}</a></p>` : ''}
      ${i.why ? `<p>${level(i.level)}</p><p class="note">${esc(i.why)}</p>` : ''}
      <p class="note">Purpose: ${purpose(i)}${i.chosen ? ' (your choice)' : ''}</p>
      <p class="review">${status(i)} ${reviewLink(i, from, `${NAMES[i.type] ?? i.type} ${i.masked}`)}</p>
      ${i.hidden ? '<p class="note">Short values are hidden completely, so this can stand for several. It needs a new review if one is seen again, and always counts for the label.</p>' : ''}</div>
    <div><h4>Stored in</h4><ul>${few(stored, 4, 'place') || '<li class="note">Nowhere we know of. The session log is gone.</li>'}</ul></div>
    <div><h4>How it got there</h4><ul>${few(got, 3, 'time')}</ul></div></li>`;
}

const kept = { only: false, show: 'open' }; // the filters, kept while this page is redrawn or left
// Draws into $el: every project, or one.
export async function sensitivePage($el, project, item1 = null) {
  const items = await get('/api/sensitive' + (project ? '?project=' + encodeURIComponent(project) : ''));
  const from = project ? 'p:' + project : 'sensitive', came = item1 && items.find(i => i.case === item1);
  let only = kept.only && (!came || came.there), show = !came || kept.show === 'all' || kept.show === came.verdict || (kept.show === 'open' && /^(new|real)$/.test(came.verdict)) ? kept.show : 'all'; // back from Triage: the filters may not hide the row you left
  const mine = i => show === 'all' || (show === 'open' ? !i.verdict || i.verdict === 'new' || i.verdict === 'real' : i.verdict === show);
  const weak = i => i.level === 'noted' && i.verdict === 'new'; // a weak match: listed apart, not counted
  const draw = () => {
    const shown = items.filter(i => (!only || i.there) && mine(i)), test = shown.filter(i => i.purpose === 'test'), contact = shown.filter(i => i.purpose !== 'test' && i.rank === 1), real = shown.filter(i => i.purpose !== 'test' && i.rank !== 1 && !weak(i)), faint = shown.filter(i => i.purpose !== 'test' && i.rank !== 1 && weak(i));
    const there = real.filter(i => i.there).length, waiting = items.filter(i => i.purpose !== 'test' && i.rank !== 1 && i.verdict === 'new' && !weak(i)).length;
    $el.innerHTML = `<section class="lead glass">${project ? '' : '<h1>Sensitive data</h1>'}<p class="intro">${real.length ? `${count(real.length, 'item')} ${show === 'open' ? 'to look at' : 'shown'}${waiting && show === 'open' ? `, ${waiting} not reviewed yet` : ''}. ${there ? `${there} ${there === 1 ? 'is' : 'are'} still in a file on this ${META.device}.` : 'None are still in the files we checked.'}` : soFar(show === 'open' ? 'Nothing to look at.' : 'None here.')}</p>
      ${items.every(i => i.verdict) ? '' : RESTART}
      <p class="note">Values are masked, and KAUTION keeps only the masked form. Use the eye to look one up where it was found. KAUTION never changes your files: to remove something, edit the file or delete the session log yourself.</p>
      <p class="note">Review opens the value in Triage, where you say whether it is real. ${LABEL_NOTE}</p>
      <div class="filters"><label>Show <select id="f-verdict">${[['open', 'To look at'], ...Object.entries(VERDICT).filter(([k]) => k !== 'muted'), ['all', 'All']].map(([k, n]) => `<option value="${k}" ${k === show ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label><input type="checkbox" id="f-there" ${only ? 'checked' : ''}> Only what is still in a file</label></div></section>
      ${real.length ? `<ul class="items solid">${real.map(i => item(i, !project, from)).join('')}</ul>` : ''}
      ${faint.length ? `<details class="solid" id="weak-data"><summary>${count(faint.length, 'weak match', 'weak matches')}, probably not a real key</summary><p class="note pad">Kept so nothing is hidden from you, and still masked everywhere. They raise no alert and cost no points.</p><ul class="items">${faint.map(i => item(i, !project, from)).join('')}</ul></details>` : ''}
      ${contact.length ? `<details class="solid" id="contact-data"><summary>${count(contact.length, 'contact detail')}, such as email addresses</summary><p class="note pad">Common in ordinary work, so they are listed here and not counted as something to look at.</p><ul class="items">${contact.map(i => item(i, !project, from)).join('')}</ul></details>` : ''}
      ${test.length ? `<details class="solid" id="test-data"><summary>${count(test.length, 'item')} that ${test.length === 1 ? 'looks' : 'look'} like test data</summary><p class="note pad">Setting an item to “Test data” yourself also stops it raising the project’s label. A guess never does.</p><ul class="items">${test.map(i => item(i, !project, from)).join('')}</ul></details>` : ''}`;
    document.getElementById('f-there').onchange = e => { only = kept.only = e.target.checked; draw(); document.getElementById('f-there').focus(); };
    document.getElementById('f-verdict').onchange = e => { show = kept.show = e.target.value; draw(); document.getElementById('f-verdict').focus(); };
  };
  draw(); land(item1);
}
