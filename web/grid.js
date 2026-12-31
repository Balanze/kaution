// A table whose columns you can make wider, sort and filter. The page does the filtering (onFilter), so it can ask the server and
// look through every record, not only the ones on the page. Widths are kept in this browser; double-click an edge to undo one.
import { esc } from './ui.js';

const MIN = 70, STEP = 20;
// cols: { key, title, weight, html(r), value(r), filter: { type: 'text' | 'date' | 'select', options } }
export function grid(el, { id, cols, rows, sort, filters = {}, onFilter, onSort, empty = 'Nothing to show.' }) {
  const store = 'kaution-cols-' + id, saved = (() => { try { return JSON.parse(localStorage.getItem(store) ?? '{}') ?? {}; } catch { return {}; } })();
  const own = Object.fromEntries(cols.map(c => [c.key, saved[c.key]]).filter(([, v]) => Number.isFinite(v) && v >= MIN && v < 4000));
  let shown = [], list = rows;
  const field = c => { const f = c.filter, v = filters[c.key] ?? '', at = `data-filter="${c.key}" aria-label="Filter by ${esc(c.title.toLowerCase())}"`;
    return !f ? '' : f.type === 'select' ? `<select ${at}><option value="">All</option>${f.options.map(([k, n]) => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : `<input type="${f.type === 'date' ? 'date' : 'search'}" ${at} value="${esc(v)}" ${f.type === 'date' ? '' : 'placeholder="Filter"'}>`; };
  el.innerHTML = `<div class="table grid-t"><table><colgroup>${cols.map(() => '<col>').join('')}</colgroup><thead>
    <tr>${cols.map((c, i) => `<th scope="col" data-col="${c.key}"><button type="button" class="linkish" data-sort="${c.key}">${esc(c.title)}<span aria-hidden="true"></span></button><span class="grip" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Width of ${esc(c.title)}" aria-valuemin="${MIN}" data-grip="${i}" title="Drag to change the width; double-click to undo"></span></th>`).join('')}</tr>
    <tr class="by">${cols.map(c => `<td>${field(c)}</td>`).join('')}</tr></thead><tbody></tbody></table></div>`;
  const wrap = el.firstElementChild, table = wrap.firstElementChild, $cols = [...table.querySelectorAll('col')], grips = [...table.querySelectorAll('.grip')], body = table.tBodies[0];
  let px = [];
  const size = () => {
    // each column its share of the room; one that would get less than it needs has that much, and the others share the rest
    const room = wrap.clientWidth || 900, fixed = { ...own };
    for (let again = true; again;) {
      const free = cols.filter(c => !fixed[c.key]), left = room - Object.values(fixed).reduce((a, b) => a + b, 0), all = free.reduce((s, c) => s + c.weight, 0), small = free.filter(c => left * c.weight / all < (c.min ?? MIN));
      for (const c of small.length ? small : free) fixed[c.key] = small.length ? c.min ?? MIN : Math.floor(left * c.weight / all);
      again = small.length > 0;
    }
    px = cols.map(c => fixed[c.key]);
    const spare = room - px.reduce((a, b) => a + b, 0); if (spare > 0) px[px.length - 1] += spare; // never a gap at the right
    px.forEach((w, i) => { $cols[i].style.width = w + 'px'; grips[i].setAttribute('aria-valuenow', Math.round(w)); });
    table.style.width = px.reduce((a, b) => a + b, 0) + 'px';
  };
  const keep = () => { try { localStorage.setItem(store, JSON.stringify(own)); } catch { /* this visit only */ } };
  const set = (i, w) => { cols.forEach((c, j) => { if (j < i) own[c.key] ??= px[j]; }); own[cols[i].key] = Math.max(MIN, Math.min(2400, Math.round(w))); size(); }; // those before it stay put under the pointer
  grips.forEach((g, i) => {
    g.onpointerdown = e => { e.preventDefault(); g.setPointerCapture(e.pointerId); const x = e.clientX, w = px[i]; g.classList.add('on');
      g.onpointermove = m => set(i, w + m.clientX - x); g.onpointerup = g.onpointercancel = () => { g.onpointermove = g.onpointerup = g.onpointercancel = null; g.classList.remove('on'); keep(); }; };
    g.ondblclick = () => { delete own[cols[i].key]; keep(); size(); };
    g.onkeydown = e => { const d = { ArrowLeft: -STEP, ArrowRight: STEP }[e.key]; if (d) { e.preventDefault(); set(i, px[i] + d); keep(); } else if (e.key === 'Home') { e.preventDefault(); g.ondblclick(); } };
  });
  const draw = () => {
    const c = cols.find(c => c.key === sort.key) ?? cols[0], of = c.value ?? (r => r[c.key]);
    shown = [...list].sort((a, b) => { const x = of(a), y = of(b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))) * sort.dir; });
    body.innerHTML = shown.map((r, i) => `<tr data-i="${i}">${cols.map(c => `<td>${c.html(r)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="muted">${esc(empty)}</td></tr>`;
    table.querySelectorAll('th').forEach(th => { const on = th.dataset.col === sort.key; th.setAttribute('aria-sort', on ? sort.dir > 0 ? 'ascending' : 'descending' : 'none'); th.querySelector('button span').textContent = on ? sort.dir > 0 ? ' ▲' : ' ▼' : ''; });
  };
  table.querySelectorAll('[data-sort]').forEach(b => { b.onclick = () => { sort = { key: b.dataset.sort, dir: sort.key === b.dataset.sort ? -sort.dir : b.dataset.sort === cols[0].key ? -1 : 1 }; if (!onSort?.(sort)) draw(); }; });
  let wait; table.querySelectorAll('[data-filter]').forEach(x => { x.oninput = () => { clearTimeout(wait); wait = setTimeout(() => onFilter(x.dataset.filter, x.value.trim()), x.type === 'search' ? 250 : 0); }; });
  size(); draw();
  let was = wrap.clientWidth; new ResizeObserver((_, o) => { if (!wrap.isConnected) return o.disconnect(); if (wrap.clientWidth !== was) { was = wrap.clientWidth; size(); } }).observe(wrap);
  return { rows: () => shown, set: l => { list = l; draw(); }, sortBy: s => { sort = s; draw(); } };
}
