// One chapter of a session in the panel on the right: each step in the order it happened, with what was found marked in red
// where it is. Routine steps are folded, so what matters is in the open. Answers are given in Triage and Access review.
import { esc, count, short, when, clock, dur, num, NAMES, pathLink, prose, who, get } from '../ui.js';
import { openPanel } from '../panel.js';
import { dataType, needs, status, toTriage } from './found.js';

const DID = { changed: 'Changed a file', tested: 'Ran a test', ran: 'Ran a command', read: 'Read', web: 'Used the web', delegated: 'Started a helper', skill: 'Used a skill', asked: 'Asked you', other: 'Used a tool' };
const KINDS = { read: ['read', 'reads'], ran: ['command', 'commands'], web: ['web step', 'web steps'], skill: ['skill', 'skills'], delegated: ['helper', 'helpers'], asked: ['question', 'questions'], mode: ['setting', 'settings'], other: ['other tool', 'other tools'] };
const DECIDED = { answer: 'You answered', approved: 'You approved the plan', feedback: 'You asked for a change', stopped: 'You stopped it', declined: 'This step was declined' };
const TIER = { secret: 'Secret file or credential', exec: 'Config that runs code', steer: 'Instructions or memory' }, ACT = { read: 'read', write: 'changed', run: 'used in a command' };

// Red, unless it is only test data or a placeholder, you called it a false alarm, or you acknowledged the access
export const red = f => f.kind === 'access' ? f.state !== 'ok' : f.rank > 0 && f.purpose !== 'test' && f.verdict !== 'false';
const keyOf = f => f.kind === 'access' ? f.key : `${f.type}|${f.masked}`;
// Which steps stay in the open. A value seen before in this chapter is a repeat: its step is folded and the first one leads to it.
export function sort(items) {
  const first = new Map();
  return items.map(i => {
    const hot = i.flags.filter(red), fresh = hot.filter(f => !first.has(keyOf(f)));
    for (const f of hot) (first.get(keyOf(f)) ?? first.set(keyOf(f), []).get(keyOf(f))).push(i.step);
    return { ...i, hot: hot.length > 0, fresh: fresh.length > 0, open: i.k === 'mode' ? i.open || fresh.length > 0 : i.k !== 'do' || fresh.length > 0 || i.failed || i.refused || i.group === 'changed' || i.group === 'tested' };
  }).map(i => ({ ...i, again: Object.fromEntries(i.fresh ? i.flags.filter(red).filter(f => first.get(keyOf(f))[0] === i.step).map(f => [keyOf(f), [...new Set(first.get(keyOf(f)))].slice(1)]) : []) }));
}
export const FILTERS = { all: ['All', () => true], flagged: ['Flagged', i => i.hot], failed: ['Failed', i => i.failed || i.refused], files: ['File changes', i => i.group === 'changed'] };

// A text that is already masked, with each found value marked where it stands
export function marked(text, flags) {
  let h = esc(text ?? '');
  for (const [m, on] of new Map(flags.flatMap(f => f.kind === 'access' ? [[f.matched, red(f)], [f.matched.replaceAll('/', '\\'), red(f)]] : [[f.masked, red(f)]]).filter(([m]) => m && !/^\W*$/.test(m)).sort((a, b) => b[0].length - a[0].length)))
    h = h.split(/(<mark[^>]*>.*?<\/mark>)/).map((p, i) => i % 2 ? p : p.replaceAll(esc(m), () => `<mark class="${on ? 'bad' : 'quiet'}">${esc(m)}</mark>`)).join('');
  return h;
}
const result = i => i.refused ? '<span class="bad-t">Refused</span>' : i.check ? i.failed ? `<span class="bad-t">Failed${i.check.bad ? `, ${i.check.bad}` : ''}</span>` : i.check.result === 'passed' ? '<span class="good-t">Passed</span>' : '<span class="note">Result not recorded</span>'
  : i.failed ? '<span class="bad-t">Failed</span>' : i.add || i.del ? `<span class="plus">+${i.add}</span> <span class="minus">−${i.del}</span>` : i.op === 'delete' ? 'Deleted' : i.ms > 5000 ? `<span class="note">${dur(i.ms)}</span>` : '';
export const breaks = name => esc(name).replace(/[_.\/-]+(?=\w)|: /g, '$&<wbr>'); // a tool's long name goes to a new line between its words
const did = i => i.k === 'mode' ? 'Permission setting' : (i.group === 'changed' && i.op === 'add' ? 'Made a file' : i.group === 'changed' && i.op === 'delete' ? 'Deleted a file' : i.group === 'other' && i.tool ? short(i.tool.replace(/^mcp__(.+?)__/, '$1: '), 40) : DID[i.group]);

function where(f, i, me) {
  if (f.kind === 'access') return `${TIER[f.tier] ?? 'Access'}, ${ACT[f.action] ?? 'used'}`;
  return f.field === 'prompt' || i.k === 'ask' ? 'in what you typed' : i.k === 'say' ? `in what ${me} wrote` : f.type === 'env_file' ? 'a file that holds secrets' : f.field === 'tool_result' ? i.group === 'read' ? 'in the file it read' : 'in what it returned' : i.group === 'changed' ? 'in the file it wrote' : i.group === 'ran' || i.group === 'tested' ? 'in the command' : 'in what it was given';
}
// One thing found at a step, with a way to answer it
function flag(f, i, s) {
  const again = i.again[keyOf(f)] ?? [], repeats = again.length ? `<p class="note">Seen ${count(again.length, 'more time')} in this chapter: ${again.slice(0, 12).map((x, n) => `<button type="button" class="link" data-to="${esc(x)}">${n + 1}</button>`).join(' ')}${again.length > 12 ? ` and ${again.length - 12} more` : ''}</p>` : '';
  if (f.kind === 'access') return `<div class="f-one"><p><span class="chip dt">Access</span> <strong>${esc(where(f, i, s.me))}</strong>: <code>${esc(short(f.matched, 120))}</code></p>
    <p class="f-end"><span class="verdict ${f.state === 'pending' ? 'v-new' : ''}">${{ pending: 'Needs review', ok: 'Acknowledged', guard: 'Needs a guardrail' }[f.state]}</span> <a class="go" href="#/access?${esc(new URLSearchParams({ state: 'all', session: s.id, key: f.key }).toString())}">${f.state === 'pending' ? 'Review access' : 'View'}</a></p>${repeats}</div>`;
  return `<div class="f-one" ${f.field === 'tool_result' || !String(i.text).includes(f.masked) ? `data-place="${esc(JSON.stringify([i.step, f.type, f.masked, f.field]))}"` : ''}><p>${dataType(f.type)} <strong>${esc(NAMES[f.type] ?? f.type)}</strong>, ${where(f, i, s.me)}</p><div class="f-at"></div>
    <p class="f-end">${status(f)} <a class="go" href="${esc(toTriage({ ...f, event: i.step }, 's:' + s.id))}">${needs(f) ? 'Review in Triage' : 'View in Triage'}</a></p>${repeats}</div>`;
}
// The same value can be found in what a step was given and in what it returned: said once each, not twice the same
const found = (i, s) => i.flags.length ? `<div class="f-found">${i.flags.map(f => flag(f, i, s)).join('')}</div>` : '';
const time = i => `<time class="note">${esc(clock(i.ts))}</time>`;
const cls = i => `${i.hot ? ' hot' : ''}${i.failed || i.refused ? ' failed' : ''}`;

function row(i, s, last) {
  const at = `data-step="${esc(i.step)}"`, by = i.sub ? '<span class="note">by a helper agent</span>' : '';
  if (i.k === 'ask') return `<li class="c-ask${cls(i)}" ${at}><h3>${i.shell ? 'You ran' : 'You asked'}</h3>${i.flags.length ? `<div class="plain-text">${marked(i.text, i.flags)}</div>` : i.shell ? `<code>${esc(i.text)}</code>` : prose(i.text)}${found(i, s)}</li>`;
  if (i.k === 'decision') return `<li class="c-ask" ${at}><h3>${DECIDED[i.what] ?? 'You decided'}</h3>${i.text ? prose(i.text) : ''}</li>`;
  if (i.k === 'say') {
    const long = i !== last && i.text.length > 420, body = i.flags.length ? `<div class="plain-text">${marked(i.text, i.flags)}</div>` : prose(i.text);
    return `<li class="c-say${cls(i)}" ${at}><h3>${s.me} said ${by}</h3>${long && !i.flags.length ? `<div class="few">${body}</div><button type="button" class="link" data-all aria-expanded="false">Show all</button>` : body}${found(i, s)}</li>`;
  }
  const text = i.flags.length ? marked(i.text, i.flags) : /^(read|changed)$/.test(i.group) ? pathLink(i.text || i.tool || '') : esc(short(i.text || i.tool || '', 300));
  return `<li class="c-do${cls(i)}" ${at}>${time(i)}<span class="c-what">${breaks(did(i))} ${by}</span><code>${text}</code><span class="c-end">${result(i)}</span>${found(i, s)}</li>`;
}
function fold(run, s) {
  const by = new Map(); for (const i of run) { const k = i.k === 'mode' ? 'mode' : i.group; by.set(k, (by.get(k) ?? 0) + 1); }
  const same = run.filter(i => i.hot).length;
  return `<li class="c-fold"><details><summary>${count(run.length, 'routine step')}: ${[...by].map(([k, n]) => count(n, ...(KINDS[k] ?? KINDS.other))).join(', ')}${same ? ` <span class="bad-t">${same} with a value shown above</span>` : ''}</summary><ol class="steps-in">${run.map(i => row(i, s)).join('')}</ol></details></li>`;
}
// The steps as they are listed: everything in order with routine runs folded, or only what a filter picks
export function listed(items, pick, s) {
  if (pick !== 'all') return items.filter(FILTERS[pick][1]).map(i => row(i, s)).join('');
  const out = [], last = items.findLast(i => i.k === 'say' && !i.sub); let run = [];
  const end = () => { if (run.length > 1) out.push(fold(run, s)); else out.push(...run.map(i => row(i, s))); run = []; };
  for (const i of items) if (i.open) { end(); out.push(row(i, s, last)); } else run.push(i);
  end(); return out.join('');
}

// Opens it. s: the session; title: what the chapter is called; step: the one to show; go(n): opens another; closed: when it is shut
export function openChapter({ s, n, title, step, go, closed }) {
  const me = who(s.agent), at = { id: s.id, me: esc(me) }; let items = [];
  return openPanel({ title: `${n + 1}. ${title}`, wide: true, closed, load: async () => {
    const c = await get('/api/chapter?' + new URLSearchParams({ id: s.id, n }));
    items = sort(c.items);
    const has = k => items.filter(FILTERS[k][1]).length, hot = items.filter(i => i.fresh).length;
    return `<div class="c-top"><p class="note">${esc(when(c.start))}. ${esc(me)} worked for ${dur(c.working)}${c.waiting > 60_000 ? ` and waited ${dur(c.waiting)} for you` : ''}, and changed ${count(c.files, 'file')}.</p>
      <div class="c-bar"><div class="seg" role="group" aria-label="Show">${Object.entries(FILTERS).filter(([k]) => k === 'all' || has(k)).map(([k, [name]]) => `<button type="button" data-pick="${k}" aria-pressed="${k === 'all'}">${name} ${k === 'all' ? num(items.filter(i => i.k === 'do').length) : has(k)}</button>`).join('')}</div>
        ${hot ? `<button type="button" id="c-next" class="go">Next flagged <span>1 of ${hot}</span></button>` : ''}
        <span class="c-move"><button type="button" class="go" data-go="${n - 1}" ${n ? '' : 'disabled'}>Previous chapter</button> <button type="button" class="go" data-go="${n + 1}" ${n + 1 < c.of ? '' : 'disabled'}>Next chapter</button></span></div></div>
      <ol class="c-list" id="c-list">${listed(items, 'all', at)}</ol>${items.length ? '' : '<p class="note">Nothing was recorded in this chapter.</p>'}`;
  }, ready: $in => {
    const list = $in.querySelector('#c-list'); let spots = null, turn = 0;
    // the lines around what was found come after the steps: they are read from the agent's log
    const fill = () => { if (spots) for (const el of list.querySelectorAll('[data-place]')) {
      const [id, type, masked, field] = JSON.parse(el.dataset.place), p = spots[id]?.find(x => x.type === type && x.masked === masked && x.field === field), box = el.querySelector('.f-at'), i = items.find(x => x.step === id);
      box.innerHTML = type === 'env_file' ? '' : p?.lines ? `<pre>${marked(p.lines.join('\n'), i.flags)}</pre>` : `<p class="note">Its value: <code>${marked(masked, i.flags)}</code>. ${spots.failed ? 'The words around it could not be read just now.' : `The words around it can’t be shown: ${esc(me)}’s own log is gone, or can’t be read line by line.`}</p>`;
    } };
    const reveal = id => { const el = list.querySelector(`[data-step="${CSS.escape(id)}"]`); if (!el) return false;
      for (let d = el.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
      list.querySelectorAll('.here').forEach(x => x.classList.remove('here')); el.classList.add('here'); el.tabIndex = -1; el.focus({ preventScroll: true }); el.scrollIntoView({ block: el.offsetHeight > list.clientHeight * .7 ? 'start' : 'center' }); return true; };
    const pick = k => { $in.querySelectorAll('[data-pick]').forEach(b => b.setAttribute('aria-pressed', b.dataset.pick === k)); list.innerHTML = listed(items, k, at); fill(); list.scrollTop = 0; };
    const show = id => { if (!reveal(id)) { pick('all'); reveal(id); } };
    $in.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.pick) pick(b.dataset.pick);
      else if (b.dataset.to) show(b.dataset.to);
      else if (b.dataset.go) go(+b.dataset.go);
      else if ('all' in b.dataset) { const on = b.getAttribute('aria-expanded') !== 'true'; b.setAttribute('aria-expanded', on); b.textContent = on ? 'Show less' : 'Show all'; b.previousElementSibling.classList.toggle('few', !on); }
      else if (b.id === 'c-next') { const hot = items.filter(i => i.fresh); show(hot[turn % hot.length].step); b.querySelector('span').textContent = `${turn % hot.length + 1} of ${hot.length}`; turn++; b.focus({ preventScroll: true }); }
    };
    if (step && !reveal(step)) $in.insertAdjacentHTML('afterbegin', '<p class="note" role="status">The step you came for is no longer recorded in this chapter.</p>');
    if (items.some(i => i.flags.some(f => f.kind === 'data'))) get('/api/places?' + new URLSearchParams({ id: s.id, n })).catch(() => ({ failed: true })).then(p => { if (!list.isConnected) return; spots = p; fill(); const h = list.querySelector('.here'); if (step && h) h.scrollIntoView({ block: h.offsetHeight > list.clientHeight * .7 ? 'start' : 'center' }); });
  } });
}
