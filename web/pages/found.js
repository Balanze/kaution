// What was found, wherever it is listed, and the way from there to Triage and back: Triage is the only place to answer.
// from: the list a link starts at, "s:<session>", "p:<project>", "sensitive" or "posture". Triage steps through that list and
// then leads back to the same row.
import { esc, count, short, file, pathLink, NAMES, META, get, tilde } from '../ui.js';
import { RESTART, verdict } from '../review.js';
import { masked } from '../sensitive.js';
import { toSession } from './where.js';

const TYPES = [['Secret key', 'aws_key anthropic_key openai_key google_key stripe_key sendgrid_key'], ['Token', 'github_token gitlab_token slack_token npm_token huggingface_token jwt bearer_token'], ['Password', 'password_literal db_password'], ['Private key', 'private_key'],
  ['Secrets file', 'env_file'], ['Financial', 'credit_card iban'], ['PII', 'email phone ssn']];
const TYPE = Object.fromEntries(TYPES.flatMap(([n, l]) => l.split(' ').map(k => [k, n])));
export const dataType = type => `<span class="chip dt dt-${(TYPE[type] ?? 'other').toLowerCase().replace(/\W/g, '-')}">${TYPE[type] ?? 'Other'}</span>`;
export const purpose = x => esc(META.purposes[x.purpose] ?? 'Unknown');

// Only what is likely real asks for an answer; a contact detail, test data or a weak match does not
export const needs = x => x.verdict === 'new' && (x.rank ?? 2) > 1 && x.level !== 'noted';
const quiet = x => x.verdict === 'new' && !needs(x);
const why = x => x.rank === 0 || x.purpose === 'test' ? 'Test data' : x.rank === 1 ? 'Contact detail' : 'Weak match';
export const status = x => needs(x) ? '<span class="verdict v-new">Needs review</span>' : x.verdict === 'new' ? `<span class="verdict">${why(x)}</span>` : verdict(x.verdict);
export const toTriage = (x, from) => '#/triage?' + new URLSearchParams({ from, id: x.case, ...(x.event ? { step: x.event } : {}) });
export const reviewLink = (x, from, name) => x.case ? `<a class="go" href="${esc(toTriage(x, from))}" aria-label="${needs(x) ? 'Review' : 'View'}: ${esc(name)}">${needs(x) ? 'Review' : 'View'}</a>` : '';
const named = x => `${NAMES[x.type] ?? x.type} ${x.masked}`;

// A session's findings: one row a value, however often it was seen
export function rowsOf(alerts) {
  const g = new Map();
  for (const a of alerts) { const k = a.type + '|' + a.masked, had = g.get(k); if (had) had.n++; else g.set(k, { ...a, n: 1 }); }
  return [...g.values()];
}
let open = false; // the folded rows, kept while you go to Triage and back
export function foundIn(s, place) {
  if (!s.alerts.length) return '';
  const rows = rowsOf(s.alerts), from = 's:' + s.id; if (rows.some(r => !r.case)) return `<div class="pad"><h2>Sensitive data in this session</h2>${RESTART}</div>`;
  const main = rows.filter(r => !quiet(r)), rest = rows.filter(quiet), left = main.filter(needs).length;
  const row = r => `<tr data-case="${esc(r.case)}"><td>${dataType(r.type)}</td><td>${esc(NAMES[r.type] ?? r.type)}<br>${masked(s.project, r.type, r.masked)}</td>
    <td>${place(r)}${r.where ? `<div class="note clip">${r.field === 'context' || r.field === 'file_path' || /^(Read|Edit|MultiEdit|Write|NotebookEdit|FileChange)$/.test(r.tool) ? pathLink(r.where) : esc(short(r.where, 110))}</div>` : ''}<div class="note">${[r.chapter >= 0 ? `<a href="${toSession(s.id, r.chapter, r.event)}">Chapter ${r.chapter + 1}</a>` : '', r.n > 1 ? `seen ${count(r.n, 'time')}` : ''].filter(Boolean).join(' · ')}</div></td>
    <td>${purpose(r)}</td><td>${status(r)}</td><td>${reviewLink(r, from, named(r))}</td></tr>`;
  const table = l => `<div class="table found"><table><thead><tr><th>Data type</th><th>What was found</th><th>Where</th><th>Purpose</th><th>Status</th><th><span class="sr">Review</span></th></tr></thead><tbody>${l.map(row).join('')}</tbody></table></div>`;
  return `<div class="pad"><h2>Sensitive data in this session</h2><p class="note">${left ? `${count(left, 'item')} to review.` : main.length ? 'Everything is reviewed.' : 'Nothing needs a review.'} You answer in Triage, and an answer covers the value everywhere in this project.</p>${main.length ? table(main) : ''}
    ${rest.length ? `<details data-fold ${open ? 'open' : ''}><summary>${count(rest.length, 'item')} that ${rest.length === 1 ? 'needs' : 'need'} no review</summary><p class="note">Contact details, test data and weak matches. They are still masked everywhere.</p>${table(rest)}</details>` : ''}</div>`;
}
document.addEventListener('toggle', e => { if (e.target.matches?.('[data-fold]')) open = e.target.open; }, true);

// Back from Triage: the row you came from, opened, marked and in view
export function land(id) {
  const el = id && document.querySelector(`[data-case="${CSS.escape(id)}"]`); if (!el) return;
  for (let d = el.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  el.classList.add('back-here'); el.scrollIntoView({ block: 'center' }); el.querySelector('.go')?.focus({ preventScroll: true });
}

// The list Triage steps through: { title, back, items: [{ case, event, name, what, verdict … }] }
export async function listOf(from) {
  const key = from.slice(2), one = x => ({ ...x, name: NAMES[x.type] ?? x.type, what: x.masked, said: why(x) });
  if (from === 'posture') { const p = await get('/api/posture'), seen = new Set(), items = p.checks.flatMap(c => c.items ?? []).filter(i => i.case && !seen.has(i.case) && seen.add(i.case)); return { title: 'Security posture', place: 'Security posture', back: '#/posture', items: items.map(i => ({ ...i, name: short(tilde(i.label), 80), what: i.note ?? '', said: 'Noted' })) }; }
  if (from.startsWith('s:')) { const s = await get('/api/story?id=' + encodeURIComponent(key)); return { title: s.title || s.goal || 'Untitled session', place: 'the session', back: `#/s/${encodeURIComponent(key)}`, items: rowsOf(s.alerts).map(one) }; }
  const p = from.startsWith('p:') ? key : '', items = await get('/api/sensitive' + (p ? '?project=' + encodeURIComponent(p) : ''));
  const seen = new Set(); return { title: p ? file(p) : 'Sensitive data', place: p ? 'the project' : 'Sensitive data', back: p ? `#/p/${encodeURIComponent(p)}/sensitive` : '#/sensitive', items: items.map(one).filter(i => !seen.has(i.case) && seen.add(i.case)) };
}
