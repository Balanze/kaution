// Speed and errors, from what agents send KAUTION over OpenTelemetry (src/telemetry.ts), and how to turn it on.
import { esc, num, count, when, who } from '../ui.js';

const LIMIT = 8;
export function speedBox(e, secs) {
  const t = e.telemetry; if (!t) return '<p class="muted">Restart KAUTION to see this: it was started before an update.</p>';
  if (!t.last) return '<p class="muted">Agents’ logs don’t say how fast they answer. Some agents can send it to KAUTION, on this computer only.</p><p><a href="#speed-setup" data-jump>Set it up</a></p>';
  const list = t.agents.filter(a => a.speed.calls || a.service.calls).slice(0, LIMIT); if (!list.length) return '<p class="muted">Nothing was sent in this range.</p>';
  const max = Math.max(1000, ...list.map(a => a.speed.slow ?? a.speed.typical ?? 0)), at = v => Math.min(97, v / max * 97);
  return `<ul class="waits">${list.map(a => { const { typical: m, slow: s, calls } = a.speed, bad = a.service.errors + a.service.refused;
    return `<li><span class="n">${esc(who(a.key))}</span>${m == null ? '<span class="note">Doesn’t say how long it takes</span><span></span>' : `<span class="track" data-tip="${esc(`${who(a.key)}: half of its answers began within ${secs(m)}${s == null ? '' : `, 95% within ${secs(s)}`}\n${count(calls, 'call')}`)}" tabindex="0">${s == null ? '' : `<i style="left:${at(m)}%;width:${at(s) - at(m)}%"></i><u style="left:${at(s)}%"></u>`}<b style="left:${at(m)}%"></b></span><span class="v">${secs(m)}${s == null ? '' : ` / ${secs(s)}`}</span>`}
      <span class="note under">${count(a.service.calls, 'call')}, ${bad ? `${count(a.service.errors, 'error')}, ${count(a.service.refused, 'refusal')}` : 'no errors or refusals'}</span></li>`; }).join('')}</ul>
    <p class="note keys"><span><b></b> Typical</span><span><u></u> Slowest 5%, from 20 calls</span></p>${kept(t)}`;
}
// What you did with an agent's edits, from agents that report it
function kept({ all: { edits: d, survive: s, votes: v } }) {
  const l = [d.all && `You kept ${d.kept} of ${count(d.all, 'edit')}`, s.n && `${Math.round(s.share * 100)}% of its edits were still there when it checked`, v.all && `${v.good} of ${count(v.all, 'rating')} in the agent’s own app were good`].filter(Boolean);
  return l.length ? `<p class="note">${l.join(' · ')}</p>` : '';
}

let open = null;
export function setup(e) {
  const t = e.telemetry; if (!t?.ways) return '';
  const way = t.ways.find(w => w.id === open) ?? t.ways[0];
  return `<details class="card" id="speed-setup" ${t.last ? '' : 'open'}><summary>Set up speed and errors <span class="note">with OpenTelemetry</span></summary>
    <p class="note">${t.last ? `Last received ${when(t.last)}: ${t.senders.map(s => `${esc(who(s.agent))} ${when(s.last)}`).join(', ')}.` : 'Nothing received yet.'}${t.refused ? ` <strong class="warn-text">An agent sent data KAUTION can’t read (${when(t.refused)}). Set its format, or protocol, to JSON.</strong>` : ''}</p>
    <p>This uses OpenTelemetry, an open standard that many agents can already send their timings in. Choose an agent and add its settings yourself. It then sends KAUTION its waits, errors and refusals, over this computer’s own address. Prompts and answers stay switched off, and KAUTION wouldn’t keep them.</p>
    <div class="seg small" role="group" aria-label="Agent">${t.ways.map(w => `<button type="button" data-way="${w.id}" aria-pressed="${w === way}">${esc(w.name)}</button>`).join('')}</div>
    <p class="note">${way.file ? `<code>${esc(way.file)}</code> ` : ''}${esc(way.note)}</p>
    <div class="copy"><pre class="snip" id="way-text">${esc(way.text)}</pre><button type="button" data-copy-way aria-label="Copy the settings for ${esc(way.name)}">Copy</button></div>
    <ul class="note limits"><li>Only new sessions count, and only while KAUTION is running.</li><li>If your workplace already set up telemetry for an agent, don’t replace it. Ask them first.</li><li>Cursor has no setting of its own for this that we found.</li></ul></details>`;
}
// Clicks inside the box and the setup steps. again: draws the page's body again. True when it was one of ours
export async function telemetryClick(ev, again) {
  const jump = ev.target.closest('[data-jump]'), w = ev.target.closest('[data-way]'), c = ev.target.closest('[data-copy-way]');
  if (jump) { ev.preventDefault(); const d = document.getElementById('speed-setup'); d.open = true; d.scrollIntoView(); d.querySelector('summary').focus({ preventScroll: true }); return true; }
  if (w) { open = w.dataset.way; again(`[data-way="${open}"]`); return true; }
  if (c) { try { await navigator.clipboard.writeText(document.getElementById('way-text').textContent); c.textContent = 'Copied'; } catch { c.textContent = 'Select it and copy'; } return true; }
  return false;
}
