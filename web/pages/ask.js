// The data chat: a question in, a table (and a chart where it helps) out, from local records only.
import { esc, num, get } from '../ui.js';
import { qs } from '../shell.js';
import { hbars } from '../viz.js';

export async function askBox(el) {
  const { suggested = [] } = await get('/api/ask');
  el.innerHTML = `<form id="ask-f"><input id="ask-q" maxlength="300" placeholder="For example: tokens by model this month" aria-label="Your question"><button type="submit">Ask</button></form>
    <div class="chipsrow">${suggested.map(s => `<button type="button" data-ask="${esc(s)}">${esc(s)}</button>`).join('')}</div><div id="ask-a" aria-live="polite"></div>`;
  const run = async q => {
    const out = el.querySelector('#ask-a');
    if (!q.trim()) return;
    out.innerHTML = '<p class="note">Looking…</p>';
    try { out.innerHTML = answer(await get('/api/ask?' + qs({ q }))); } catch (e) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  el.querySelector('#ask-f').onsubmit = e => { e.preventDefault(); run(el.querySelector('#ask-q').value); };
  el.onclick = e => { const b = e.target.closest('[data-ask]'); if (b) { el.querySelector('#ask-q').value = b.dataset.ask; run(b.dataset.ask); } };
}

function answer(a) {
  const cell = v => typeof v === 'number' ? num(v) : esc(v ?? '—');
  const chart = a.chart === 'bar' && a.rows?.length > 1 && typeof a.rows[0][1] === 'number' ? hbars(a.rows.slice(0, 10).map(r => ({ key: String(r[0]), name: String(r[0]), value: r[1] }))) : '';
  return `<div class="answer"><h3>${esc(a.title)}</h3><p>${esc(a.text)}</p>${chart}
    ${a.rows?.length ? `<details ${chart ? '' : 'open'}><summary class="note">Table</summary><div class="table"><table><thead><tr>${a.columns.map((c, i) => `<th class="${i && typeof a.rows[0][i] === 'number' ? 'n' : ''}">${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${a.rows.map(r => `<tr>${r.map((v, i) => `<td class="${i && typeof v === 'number' ? 'n' : ''}">${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>` : ''}
    ${a.links?.length ? `<p class="note">${a.links.map(l => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join(' · ')}</p>` : ''}</div>`;
}
