import { esc, num, count } from './ui.js';
// Dashboard charts as SVG strings: calendar heatmaps, stacked daily bars, horizontal bars, a donut, a score ring,
// area lines and tables. Every mark carries data-tip for the hover layer; every chart has a legend or labels and a
// table beside it, so colour never carries meaning alone. Series colours are var(--m1..m8), set per theme.

import { tint, band as bandOf } from './ui.js';
export { tint, learn } from './ui.js';

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const longDay = s => new Date(s + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
// five steps of one hue for magnitude; zero is its own step so an idle day reads as idle
const step = (v, max) => !v ? 0 : Math.min(5, 1 + Math.floor(4 * Math.sqrt(v / max)));
const scaleKey = () => `<span class="scale" aria-hidden="true">Less ${[0, 1, 2, 3, 4, 5].map(i => `<i class="h${i}"></i>`).join('')} More</span>`;
const tipOf = (k, d, of) => `${longDay(k)}: ${d ? `${num(d.tokens)} tokens, ${count(d.sessions, 'session')}` : 'no activity'}`;

// A month as a calendar: one cell per day, weeks as rows, Monday first.
export function heatMonth(days, year, month) {
  const by = new Map(days.map(d => [d.day, d])), first = new Date(year, month, 1), n = new Date(year, month + 1, 0).getDate();
  const lead = (first.getDay() + 6) % 7, max = Math.max(1, ...days.filter(d => d.day.startsWith(ymd(first).slice(0, 7))).map(d => d.tokens));
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<span class="blank"></span>');
  for (let d = 1; d <= n; d++) {
    const k = ymd(new Date(year, month, d)), x = by.get(k);
    cells.push(`<span class="h${step(x?.tokens, max)}${k === ymd(new Date()) ? ' today' : ''}" data-tip="${esc(tipOf(k, x))}" tabindex="0" role="img" aria-label="${esc(tipOf(k, x))}"><b>${d}</b>${x ? `<small>${num(x.tokens)}</small>` : ''}</span>`);
  }
  return `<div class="cal"><div class="dow" aria-hidden="true">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span>${d}</span>`).join('')}</div><div class="cells">${cells.join('')}</div>${scaleKey()}</div>`;
}

// The last 53 weeks, one column per week: where the busy stretches were.
export function heatYear(days, end = new Date()) {
  const by = new Map(days.map(d => [d.day, d])), max = Math.max(1, ...days.map(d => d.tokens)), C = 11, G = 2;
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate()), start = new Date(last); start.setDate(start.getDate() - 52 * 7 - ((last.getDay() + 6) % 7));
  let out = '', months = '', prevM = -1;
  for (let w = 0; w < 53; w++) for (let r = 0; r < 7; r++) {
    const d = new Date(start); d.setDate(start.getDate() + w * 7 + r);
    if (d > last) continue;
    const k = ymd(d), x = by.get(k);
    if (r === 0 && d.getMonth() !== prevM) { prevM = d.getMonth(); months += `<text x="${30 + w * (C + G)}" y="10" class="sub">${d.toLocaleDateString(undefined, { month: 'short' })}</text>`; }
    out += `<rect x="${30 + w * (C + G)}" y="${16 + r * (C + G)}" width="${C}" height="${C}" rx="2" class="h${step(x?.tokens, max)}" data-tip="${esc(tipOf(k, x))}"/>`;
  }
  const W = 30 + 53 * (C + G), H = 16 + 7 * (C + G);
  return `<svg class="year" viewBox="0 0 ${W} ${H}" role="img" aria-label="Tokens per day over the last year">${months}${['Mon', 'Wed', 'Fri'].map((d, i) => `<text x="0" y="${16 + (i * 2) * (C + G) + 9}" class="sub">${d}</text>`).join('')}${out}</svg>${scaleKey()}`;
}

// Tokens per day, one stacked bar per day, split by agent or model. Those past the eighth colour share
// one grey part, and the legend and the tooltip still name each. `area` draws the same
// stack as lines instead (Home).
// fmt and what: how a value is written and what it is, when it is not tokens (Cost center)
export function stacked(days, kind, width = 800, height = 200, area = false, { fmt = num, what = 'tokens' } = {}) {
  if (!days.length) return '<p class="muted">Nothing recorded in this range.</p>';
  const field = kind === 'agent' ? 'agents' : 'models', tot = {};
  for (const d of days) for (const [k, v] of Object.entries(d[field] ?? {})) tot[k] = (tot[k] ?? 0) + v;
  const keys = Object.keys(tot).sort((a, b) => tot[b] - tot[a]), top = keys.filter(k => tint(kind, k) !== 'm0'), rest = keys.filter(k => !top.includes(k));
  const series = [...top, ...(rest.length ? ['other'] : [])];
  const val = (d, k) => k === 'other' ? rest.reduce((s, r) => s + (d[field]?.[r] ?? 0), 0) : d[field]?.[k] ?? 0;
  // every day in the range, idle days included, so gaps are visible
  const first = new Date(days[0].day + 'T12:00'), lastD = new Date(days[days.length - 1].day + 'T12:00'), all = [];
  for (let d = new Date(first); d <= lastD; d.setDate(d.getDate() + 1)) all.push(ymd(d));
  const by = new Map(days.map(d => [d.day, d])), max = Math.max(what === 'tokens' ? 1 : 0.01, ...days.map(d => d.tokens));
  const L = what === 'tokens' ? 44 : 60, B = 22, T = 8, w = Math.max(240, width), slot = (w - L) / all.length, bw = Math.max(2, Math.min(22, slot - 2)), H = height - B - T;
  const ticks = [0, max / 2, max].map(v => `<line x1="${L}" x2="${w}" y1="${T + H - v / max * H}" y2="${T + H - v / max * H}" class="grid"/><text x="${L - 6}" y="${T + H - v / max * H + 4}" text-anchor="end" class="sub">${fmt(v)}</text>`).join('');
  let bars = '', labels = '';
  area &&= all.length > 1;
  if (area) {
    const mid = i => L + i * slot + slot / 2, sums = all.map(() => 0);
    let under = smooth(all.map((_, i) => [mid(i), T + H]));
    bars = series.map(s => {
      const cls = s === 'other' ? 'm0' : tint(kind, s), v = all.map(k => by.has(k) ? val(by.get(k), s) : 0);
      const over = smooth(v.map((x, i) => [mid(i), T + H - (sums[i] += x) / max * H]));
      // no line along days this one did nothing, or it would trace over the one below
      const line = over.map((g, i) => v[i] || v[i + 1] ? `M${at(g[0])}${forward([g])}` : '').join('');
      const band = `<path class="band ${cls}" d="M${at(over[0][0])}${forward(over)}L${at(under[under.length - 1][3])}${backward(under)}z"/>`;
      under = over;
      return band + `<path class="line ${cls}" d="${line}"/>`;
    }).join('');
  }
  all.forEach((k, i) => {
    const d = by.get(k), x = L + i * slot + (slot - bw) / 2;
    let y = T + H;
    if (d && !area) series.forEach((s, j) => {
      const v = val(d, s); if (!v) return;
      const h = Math.max(1, v / max * H - (j ? 2 : 0)); y -= h + (j ? 2 : 0);
      bars += `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="${j === series.length - 1 || !series.slice(j + 1).some(n => val(d, n)) ? 3 : 0}" class="${s === 'other' ? 'm0' : tint(kind, s)}"/>`;
    });
    const tip = `${longDay(k)}: ${d ? `${fmt(d.tokens)}${what === 'tokens' ? ' tokens' : ''}` + [...top, ...rest].map(s => d[field]?.[s] ? `\n${label(kind, s)} ${fmt(d[field][s])}` : '').join('') : 'no activity'}`;
    bars += `<rect x="${L + i * slot}" y="${T}" width="${slot}" height="${H}" class="hit" data-tip="${esc(tip)}"/>${area ? `<line class="cross" x1="${L + i * slot + slot / 2}" x2="${L + i * slot + slot / 2}" y1="${T}" y2="${T + H}"/>` : ''}`;
    if (i === 0 || i === all.length - 1 || (all.length > 14 && i % Math.ceil(all.length / 6) === 0 && i < all.length - 3)) labels += `<text x="${i && i === all.length - 1 ? w : L + i * slot + slot / 2}" y="${height - 6}" text-anchor="${i && i === all.length - 1 ? 'end' : 'middle'}" class="sub">${new Date(k + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</text>`;
  });
  return `<svg class="${area ? 'areas' : 'bars'}" viewBox="0 0 ${w} ${height}" width="100%" role="img" aria-label="${what === 'tokens' ? 'Tokens' : what} per day by ${kind}">${ticks}<line x1="${L}" x2="${w}" y1="${T + H}" y2="${T + H}" class="axis"/>${bars}${labels}</svg>
    ${legend([...top, ...rest.slice(0, 6)].map(s => [label(kind, s), top.includes(s) ? tint(kind, s) : 'm0', tot[s]]).concat(rest.length > 6 ? [[`${rest.length - 6} more`, 'm0', rest.slice(6).reduce((a, r) => a + tot[r], 0)]] : []), fmt)}`;
}
let names = {};
export const setNames = n => { names = n; };
const label = (kind, k) => kind === 'agent' ? names[k] ?? k : k;

export const legend = (items, fmt = num) => `<ul class="legend">${items.map(([n, c, v]) => `<li><i class="${c}"></i>${esc(n)}${v != null ? ` <span class="v">${fmt(v)}</span>` : ''}</li>`).join('')}</ul>`;

// Ranked horizontal bars with their names and values written out.
export function hbars(rows, { fmt = num, kind = null, href = null } = {}) {
  if (!rows.length) return '<p class="muted">Nothing in this range.</p>';
  const max = Math.max(1, ...rows.map(r => r.value));
  return `<ul class="hbars">${rows.map(r => `<li${r.tip ? ` data-tip="${esc(r.tip)}"` : ''}>${href ? `<a href="${esc(href(r))}">` : '<span>'}<span class="n">${kind ? `<i class="${tint(kind, r.key)}"></i>` : ''}${esc(r.name)}</span><span class="track"><i class="${kind ? tint(kind, r.key) : 'm1'}" style="width:${Math.max(1, r.value / max * 100)}%"></i></span><span class="v">${fmt(r.value)}</span>${href ? '</a>' : '</span>'}</li>`).join('')}</ul>`;
}

// Shares of a whole, with each part named beside it.
export function donut(parts, { fmt = num, middle = '' } = {}) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return '<p class="muted">Nothing in this range.</p>';
  const R = 42, C = 2 * Math.PI * R, gap = parts.filter(p => p.value).length > 1 ? 2 : 0;
  let at = 0;
  const arcs = parts.filter(p => p.value).map(p => { const len = p.value / total * C, s = `<circle r="${R}" cx="55" cy="55" class="arc ${p.cls}" stroke-dasharray="${Math.max(0.5, len - gap)} ${C}" stroke-dashoffset="${-at}" data-tip="${esc(`${p.name}: ${fmt(p.value)} (${Math.round(p.value / total * 100)}%)`)}"/>`; at += len; return s; }).join('');
  return `<div class="donut"><svg viewBox="0 0 110 110" role="img" aria-label="${esc(parts.map(p => `${p.name} ${Math.round(p.value / total * 100)}%`).join(', '))}"><g transform="rotate(-90 55 55)">${arcs}</g><text x="55" y="60" text-anchor="middle" class="mid">${esc(middle)}</text></svg>
    ${legend(parts.filter(p => p.value).map(p => [`${p.name} · ${Math.round(p.value / total * 100)}%`, p.cls, null]))}</div>`;
}

// A score out of 100, coloured by its status band, with the band written out.
export function ring(score, size = 120) {
  const R = 46, C = 2 * Math.PI * R, band = bandOf(score);
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 110 110" role="img" aria-label="Score ${score} of 100, ${band[1]}"><circle r="${R}" cx="55" cy="55" class="trk"/>
    <circle r="${R}" cx="55" cy="55" class="val ${band[0]}" stroke-dasharray="${score / 100 * C} ${C}" transform="rotate(-90 55 55)"/>
    <text x="55" y="58" text-anchor="middle" class="big">${score}</text><text x="55" y="76" text-anchor="middle" class="sub">${band[1]}</text></svg>`;
}

// A smooth line through the points that never rises above or dips below them (monotone cubic), as one path per step.
function smooth(p) {
  const n = p.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]));
  return p.slice(1).map((q, i) => { const o = p[i], h = (q[0] - o[0]) / 3; return [o, [o[0] + h, o[1] + m[i] * h], [q[0] - h, q[1] - m[i + 1] * h], q]; });
}
const at = p => p.map(v => v.toFixed(1)).join(' ');
const forward = segs => segs.map(s => `C${at(s[1])} ${at(s[2])} ${at(s[3])}`).join('');
const backward = segs => [...segs].reverse().map(s => `C${at(s[2])} ${at(s[1])} ${at(s[0])}`).join('');

// The line at the foot of a tile, edge to edge. points: [{ value, tip }]; the tile's --c1 and --c2 colour it.
let glows = 0;
export function glow(points, name, w = 240, h = 56) {
  if (points.length < 2) return '';
  const id = `glow${++glows}`, max = Math.max(1, ...points.map(p => p.value)), gap = w / (points.length - 1);
  const xy = points.map((p, i) => [i * gap, h - 4 - p.value / max * (h - 14)]), segs = smooth(xy);
  return `<svg class="glow" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(name)}">
    <defs><linearGradient id="${id}s" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${w}" y2="0"><stop class="c1"/><stop offset="1" class="c2"/></linearGradient>
      <linearGradient id="${id}m" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".42"/><stop offset="1" stop-color="#fff" stop-opacity=".04"/></linearGradient>
      <mask id="${id}k"><rect width="${w}" height="${h}" fill="url(#${id}m)"/></mask></defs>
    <path d="M0 ${h}L${at(xy[0])}${forward(segs)}V${h}z" fill="url(#${id}s)" mask="url(#${id}k)"/>
    <path class="line" d="M${at(xy[0])}${forward(segs)}" stroke="url(#${id}s)"/>
    ${xy.map(([x, y], i) => `<g class="pt"><rect x="${Math.max(0, x - gap / 2)}" width="${gap}" height="${h}" data-tip="${esc(points[i].tip)}"/><line x1="${x}" x2="${x}" y1="0" y2="${h}"/><circle cx="${Math.min(w - 4, Math.max(4, x))}" cy="${y}" r="4"/></g>`).join('')}</svg>`;
}

// A sortable table: columns [key, title, {num, fmt, html}]. Clicking a heading sorts by it.
export function table(id, cols, rows, sort = { key: cols[0][0], dir: -1 }) {
  const s = [...rows].sort((a, b) => { const x = a[sort.key], y = b[sort.key]; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))) * sort.dir; });
  const at = new Map(rows.map((r, i) => [r, i])); // which row it is, for one that opens (panel.js)
  return `<div class="table"><table id="${id}"><thead><tr>${cols.map(([k, t, o = {}]) => `<th class="${o.num ? 'n' : ''}" aria-sort="${sort.key === k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="linkish" data-sort="${k}">${esc(t)}${sort.key === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('')}</tr></thead>
    <tbody>${s.map(r => `<tr data-i="${at.get(r)}">${cols.map(([k, , o = {}]) => `<td class="${o.num ? 'n' : ''}">${o.html ? o.html(r) : esc(o.fmt ? o.fmt(r[k], r) : r[k] ?? '—')}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="muted">Nothing to show.</td></tr>`}</tbody></table></div>`;
}
// Wire a table's headings: sorting redraws it in place.
export function sortable(el, id, cols, rows, sort) {
  const draw = () => { el.innerHTML = table(id, cols, rows, sort); el.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => { sort = { key: b.dataset.sort, dir: sort.key === b.dataset.sort ? -sort.dir : -1 }; draw(); el.querySelector(`[data-sort="${sort.key}"]`).focus(); }); };
  draw();
}

// A chart that must fit its box: drawn again when the box changes width.
export function fit(el, render) {
  let w = 0; const draw = () => { if (el.clientWidth && el.clientWidth !== w) { w = el.clientWidth; el.innerHTML = render(w); } };
  draw(); new ResizeObserver((_, o) => el.isConnected ? draw() : o.disconnect()).observe(el);
}
