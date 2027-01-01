// The panel beside the clock, or under the menu bar on a Mac, where it also has Home's numbers and the logo. Names of projects and sessions come from your agents' logs, so they are only ever set as text.
const { core, event } = window.__TAURI__;
const MAC = navigator.platform.startsWith('Mac');
document.documentElement.classList.toggle('mac', MAC);
const $panel = document.getElementById('panel'), $badge = document.getElementById('badge'), $head = document.getElementById('head'), $body = document.getElementById('body'), $error = document.getElementById('error');

function make(tag, text, name) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (name) el.className = name;
  return el;
}
async function act(what, place) {
  $error.textContent = '';
  try { await core.invoke('act', { what, place }); } catch { $error.textContent = 'That did not work. Open the dashboard to see why.'; }
}
function button(text, what, place) {
  const el = make('button', text);
  el.onclick = () => act(what, place);
  return el;
}

export function ago(at, now = Date.now()) {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} d ago`;
}
const clock = at => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const and = (...parts) => parts.filter(Boolean).join(' · ');

// What it is, then which agent in which project, then the session
function row(title, r) {
  const el = button(null, 'open', r.go);
  el.className = 'row';
  el.append(make('b', title), make('span', title === r.agent ? and(r.project, ago(r.at)) : and(r.agent, r.project, r.at && ago(r.at)), 'soft'));
  if (r.session) el.append(make('span', `Session: ${r.session.title}`, 'soft'));
  el.title = [title, r.project && `Project: ${r.project}`, r.session && `Session: ${r.session.title}`, r.session?.last && `Last active ${ago(r.session.last)}`].filter(Boolean).join('\n');
  return el;
}

// On a Mac: Home's four cards as one line of numbers. Each opens its page
function numbers(stats) {
  const line = make('div', null, 'numbers');
  for (const [name, full, place, n] of [['Triage', 'Triage', 'triage', stats.triage], ['Sensitive', 'Sensitive data', 'sensitive', stats.sensitive], ['Access', 'Access review', 'access', stats.access], ['Posture', 'Security posture, out of 100', 'posture', stats.posture]]) {
    const el = button(null, 'open', `#/${place}`);
    el.append(make('b', n?.text ?? '—'), make('span', name, 'soft'), make('i', null, n?.tone));
    el.title = full;
    line.append(el);
  }
  return line;
}
// The project and session an agent is in now, or was in last
function current({ active, more, last }) {
  const now = active[0], it = now ?? last, others = active.length + more - 1;
  if (!it) return null;
  const el = button(null, 'open', it.go), side = (label, text) => { const d = make('div'); d.append(make('span', label, 'soft'), make('b', text)); return d; };
  el.className = 'current';
  el.append(side(now ? 'Current project' : 'Last project', it.project ?? 'No project'), side(now ? and('Active session', others > 0 && `+${others} more`) : `Last session · ${ago(it.at)}`, it.session.title));
  el.title = [`Project: ${it.project ?? 'none'}`, `Session: ${it.session.title}`, `${it.agent}, ${ago(it.at)}`].join('\n');
  return el;
}

const SAYS = {
  starting: ['Starting Kaution…', ''],
  older: ['An older Kaution is running', 'Stop it in its terminal, then open this one again to see what needs you here.'],
  lost: ['Kaution isn’t watching', 'Nothing is being checked now.'],
  failed: ['Kaution could not start', ''],
};
function draw({ phase, tray, why }) {
  const head = [], out = [], foot = make('div', null, 'foot');
  if (phase === 'up') {
    const n = tray.total;
    head.push(make('h1', n ? `${n} ${n === 1 ? 'thing needs' : 'things need'} you` : tray.reading ? 'Reading your agents’ logs…' : 'Nothing needs you', n ? 'red' : ''));
    head.push(make('p', tray.paused ? `Notifications are paused until ${clock(tray.paused)}. Still watching.` : tray.on ? 'Watching your agents' : 'Watching while Kaution is open. Notifications are off.', 'soft'));
    if (MAC) out.push(tray.stats && numbers(tray.stats), current(tray), n && make('h2', 'Needs you now'));
    out.push(...tray.alerts.map(a => row(a.title, a)));
    if (n > tray.alerts.length) { const all = button(`See all ${n}`, 'open', '#/triage'); all.className = 'row'; out.push(all); }
    if (!MAC) {
      out.push(make('h2', tray.active.length ? 'Working in the last 5 minutes' : 'No agent is working now'), ...tray.active.map(a => row(a.agent, a)));
      if (tray.more) out.push(make('p', `and ${tray.more} more`, 'soft'));
    } else if (tray.stats) {
      const today = make('p', null, 'today');
      today.append(make('span', 'Today', 'soft'), make('b', tray.stats.sessions), make('b', tray.stats.tokens));
      out.push(today);
    }
    foot.append(button('Open dashboard', 'open', '#/'), tray.paused ? button('Resume', 'resume') : tray.on ? button('Pause 1 hour', 'pause') : button('Turn on alerts', 'alerts'));
  } else {
    const [title, text] = SAYS[phase];
    head.push(make('h1', title), make('p', why || text, 'soft'));
    if (phase === 'lost' || phase === 'failed') foot.append(button('Start watching', 'start'));
    if (phase === 'older') foot.append(button('Open dashboard', 'open', '#/'));
  }
  if (foot.childElementCount) out.push(foot);
  $badge.dataset.state = phase !== 'up' ? '' : tray.total ? 'alert' : tray.reading ? '' : 'clear';
  $head.replaceChildren(...head);
  // the same button keeps the keyboard's place when the panel is drawn again
  const at = [...$body.querySelectorAll('button')].indexOf(document.activeElement);
  $body.replaceChildren(...out.filter(Boolean));
  if (at >= 0) $body.querySelectorAll('button')[at]?.focus();
}

let drawn = '', minute = 0;
function show(now) {
  const text = JSON.stringify(now), m = Math.floor(Date.now() / 60_000);
  if (text === drawn && m === minute) return;
  drawn = text; minute = m; draw(now);
}
addEventListener('keydown', e => { if (e.key === 'Escape') act('hide'); });
addEventListener('contextmenu', e => e.preventDefault());
new ResizeObserver(() => core.invoke('fit', { height: Math.ceil($panel.getBoundingClientRect().height) })).observe($panel);
await event.listen('now', e => show(e.payload));
show(await core.invoke('now'));
