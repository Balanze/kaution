// The panel that slides in from the right with the details of one row. The page behind it stays in use, so choosing another
// row shows that one instead. Escape, the button or going to another page closes it, and the row gets its focus back.
import { esc } from './ui.js';

let box = null, from = null, turn = 0, shut = null;
export function closePanel(back = true) {
  if (!box || !box.classList.contains('open')) return;
  turn++; box.classList.remove('open'); box.inert = true;
  if (back && from?.isConnected) from.focus({ preventScroll: true });
  from = null; const f = shut; shut = null; f?.(back);
}
// wide: for more than facts. closed: called when it is shut, not when another row takes its place.
// load: gives the inside as HTML, or a promise of it. A slower answer for a row you have left is dropped.
export async function openPanel({ title, sub = '', load, ready, wide = false, closed = null }) {
  if (!box) {
    box = document.body.appendChild(Object.assign(document.createElement('aside'), { id: 'panel', className: 'panel' }));
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-labelledby', 'panel-t');
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) closePanel(); });
    window.addEventListener('hashchange', () => closePanel(false));
  }
  const mine = ++turn, open = box.classList.contains('open');
  if (!box.contains(document.activeElement)) from = document.activeElement;
  box.inert = false; box.classList.toggle('wide', wide); shut = closed;
  box.innerHTML = `<header><div><h2 id="panel-t" tabindex="-1">${esc(title)}</h2>${sub ? `<p class="note">${sub}</p>` : ''}</div><button type="button" class="x" aria-label="Close">✕</button></header><div class="in"><p class="note" role="status">Loading…</p></div>`;
  box.querySelector('.x').onclick = () => closePanel();
  if (!open) void box.offsetWidth; // so the first one slides too
  box.classList.add('open'); box.querySelector('h2').focus({ preventScroll: true });
  let html; try { html = await load(); } catch (e) { html = `<p class="err" role="alert">${esc(e.message === 'not found' ? 'Restart KAUTION to see this: it was started before an update.' : e.message)}</p>`; }
  if (mine !== turn) return;
  const $in = box.querySelector('.in'); $in.innerHTML = html; $in.scrollTop = 0; ready?.($in);
}
// Rows that open it: a click anywhere in the row that isn't on something with a job of its own, or on text being selected
export function rowsOpen(el, rows, show) {
  el.classList.add('opens');
  el.addEventListener('click', e => {
    const tr = e.target.closest('tr[data-i]'), own = e.target.closest('a, button, summary, details, input, select');
    if (!tr || own && !own.matches('[data-row]') || !own && String(getSelection())) return;
    show(rows()[tr.dataset.i], own ?? tr.querySelector('[data-row]'));
  });
}
export const facts = l => `<dl class="facts">${l.filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
export const part = (title, html) => html ? `<section><h3>${esc(title)}</h3>${html}</section>` : '';
