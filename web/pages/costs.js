// Cost center: what the tokens would cost at published prices, by project, model, agent, session and day.
import { esc, num, count, get, here, tilde, short, who } from '../ui.js';
import { qs, rangeName, picks } from '../shell.js';
import { sortable, donut, stacked, fit } from '../viz.js';

export const usd = v => v == null ? '—' : v === 0 ? '$0' : v < 0.01 ? 'under $0.01' : '$' + v.toLocaleString('en-US', { minimumFractionDigits: v < 1000 ? 2 : 0, maximumFractionDigits: v < 1000 ? 2 : 0 });
const rate = v => '$' + v.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 4 });
const file = p => p && p !== 'unknown' ? tilde(p).split(/[\\/]/).pop() || tilde(p) : 'No project';
// Nothing priced is "no price", not free; partly priced says so
const cost = r => r.unpriced && r.unpriced === r.tokens ? '<span class="muted">No price</span>' : `${usd(r.cost)}${r.unpriced ? '<span class="muted" title="Some of its tokens have no published price">+</span>' : ''}`;

export async function costs($app) {
  document.title = 'Cost center | KAUTION'; here([['Cost center']]);
  const head = right => `<div class="page-h"><div><h1>Cost center</h1><p>What your tokens would cost ${esc(rangeName())} at published API prices.</p></div>${right}</div>`;
  let c;
  try { c = await get('/api/costs?' + qs()); }
  catch (e) { if (e.message !== 'not found') throw e; $app.innerHTML = `${head('')}<section class="card"><p>Restart KAUTION to see costs: it was started before this page was added.</p></section>`; return; }
  const t = c.total, share = v => t.cost ? Math.round(v / t.cost * 100) + '%' : '—', part = r => ({ ...r, share: t.cost ? r.cost / t.cost : 0 });
  const COST = ['cost', 'Cost', { num: 1, html: cost }], SHARE = ['share', 'Share', { num: 1, fmt: v => v && v < 0.01 ? 'under 1%' : Math.round(v * 100) + '%' }], TOKENS = ['tokens', 'Tokens', { num: 1, fmt: num }], SESSIONS = ['sessions', 'Sessions', { num: 1 }];
  const link = (to, text) => `<a href="${to}">${esc(text)}</a>`, top = { key: 'cost', dir: -1 };
  $app.innerHTML = `${head(picks())}
    <p class="note cost-note">An estimate, not a bill. A subscription such as Claude Max or GitHub Copilot charges in its own way, so what you pay can be very different.</p>
    <div class="grid">
      <section class="card w4 kpi"><h2>Cost</h2><p class="big">${usd(t.cost)}</p><p>${count(t.sessions, 'session')}, ${num(t.tokens)} tokens</p></section>
      <section class="card w4 kpi"><h2>This month</h2><p class="big">${usd(c.month.soFar)}</p><p>heading for ${usd(c.month.projected)}</p></section>
      <section class="card w4 kpi"><h2>Average session</h2><p class="big">${usd(t.priced ? t.cost / t.priced : 0)}</p><p>${share(c.parts.read)} of the cost is context re-read from cache</p></section>
    </div>
    <div class="grid"><section class="card w8"><h2>Per day by model</h2><div id="c-day"></div></section>
      <section class="card w4"><h2>What the cost is for</h2>${donut([{ name: 'New input', value: c.parts.input, cls: 'm1' }, { name: 'Output', value: c.parts.output, cls: 'm2' }, { name: 'Re-read from cache', value: c.parts.read, cls: 'm3' }, { name: 'Saved to cache', value: c.parts.write, cls: 'm4' }], { fmt: usd, middle: usd(t.cost) })}</section></div>
    <section class="card cost-gap"><h2>By project</h2><div id="c-project"></div></section>
    <div class="grid"><section class="card w6"><h2>By model</h2><div id="c-model"></div></section><section class="card w6"><h2>By agent</h2><div id="c-agent"></div></section></div>
    <section class="card cost-gap"><h2>By session</h2><div id="c-session"></div>${c.more ? `<p class="note">The ${c.sessions.length} that cost most. ${count(c.more, 'more session')} not listed here ${c.more === 1 ? 'is' : 'are'} in the totals.</p>` : ''}</section>
    ${c.missing.length ? `<section class="card cost-gap"><h2>Left out: no published price</h2><p class="note">These tokens are not in any cost above; a + beside a cost means some of its tokens are here. To count them, add the price to <code>${esc(c.ownFile)}</code>, like this: <code>{"models": [{"id": "name", "input": 1, "read": 0.1, "write": 1, "output": 5}]}</code></p><div id="c-missing"></div></section>` : ''}
    <section class="card"><h2>Prices used</h2><div id="c-prices"></div>
      <p class="note">Dollars for a million tokens, checked ${esc(new Date(c.checked + 'T12:00').toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }))}. Sources: ${Object.entries(c.sources).map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noreferrer">${esc(n)}</a>`).join(', ')}.</p>
      ${c.estimated ? `<p class="note">${usd(c.estimated)} comes from tokens worked out from text length, because those agents don't record counts.</p>` : ''}</section>`;
  const el = id => document.getElementById(id);
  fit(el('c-day'), w => stacked(c.days, 'model', w, 220, false, { fmt: usd, what: 'Cost' }));
  sortable(el('c-project'), 'cp', [['name', 'Project', { html: r => r.key === 'unknown' ? esc(r.name) : link('#/p/' + encodeURIComponent(r.key), r.name) }], COST, SHARE, TOKENS, SESSIONS], c.byProject.map(r => ({ ...part(r), name: file(r.key) })), top);
  sortable(el('c-model'), 'cm', [['key', 'Model'], COST, SHARE, TOKENS], c.byModel.map(part), top);
  sortable(el('c-agent'), 'ca', [['name', 'Agent'], COST, SHARE, SESSIONS], c.byAgent.map(r => ({ ...part(r), name: who(r.key) })), top);
  sortable(el('c-session'), 'cs', [['title', 'Session', { html: r => link('#/s/' + encodeURIComponent(r.key), short(r.title || 'Untitled session', 70)) }], COST, ['where', 'Project'], ['name', 'Agent'], TOKENS], c.sessions.map(r => ({ ...r, where: file(r.project), name: who(r.agent) })), top);
  if (c.missing.length) sortable(el('c-missing'), 'cx', [['model', 'Model'], ['calls', 'Calls', { num: 1 }], TOKENS], c.missing, { key: 'tokens', dir: -1 });
  const R = (k, n) => [k, n, { num: 1, fmt: rate }];
  sortable(el('c-prices'), 'cr', [['id', 'Model', { html: r => `${esc(r.id)}${r.over ? `<br><span class="muted">${rate(r.over.input)} in, ${rate(r.over.output)} out above ${num(r.over.above)} tokens</span>` : ''}` }], ['maker', 'From'], R('input', 'New input'), R('read', 'Re-read'), ['write', 'Saved', { num: 1, html: r => rate(r.write) + (r.writeHour ? `<br><span class="muted">${rate(r.writeHour)} for an hour</span>` : '') }], R('output', 'Output')], c.prices, { key: 'output', dir: -1 });
}
