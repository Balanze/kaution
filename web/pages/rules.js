// Alert rules: what raises an alert, to mute or bring back, and the names you chose not to flag. The alerts are in Triage.
import { esc, get, post, here, tilde } from '../ui.js';
import { refreshAlerts } from '../shell.js';

// Real-time alerts and the band in Claude Code, each with its switch
const liveCard = l => {
  const row = (part, name, on, says, cmd, can = true) => `<li><span>${name} <span class="status ${on ? 'pass' : 'optional'}">${on ? 'On' : 'Off'}</span><br><span class="note">${says} In a terminal: <code>kaution ${cmd} ${on ? 'off' : 'on'}</code></span></span>${can ? `<button type="button" data-live="${part}" data-on="${on}" aria-label="Turn ${on ? 'off' : 'on'}: ${name}">Turn ${on ? 'off' : 'on'}</button>` : ''}</li>`;
  const none = 'Claude Code was not found on this computer.', taken = 'A folder of that name that isn’t KAUTION’s is there, so it is left alone.', is = v => v === 'on' || v === 'old';
  return `<section class="card" id="live" style="margin-bottom:16px"><h2>Real-time alerts</h2><ul class="mini rules">
    ${row('background', 'Tell me at once', l.background, l.background ? `A notification within seconds when an agent does something that needs you now. KAUTION starts when you sign in${l.running ? '' : ', and is not running in the background now: it takes over when this one is stopped'}.` : 'Nothing is told as it happens, even while this page is open. Everything is still listed in Triage.', 'background')}
    ${row('band', 'The band in Claude Code', is(l.band), !l.claude ? none : l.band === 'other' ? taken : 'What needs you, above the prompt. While real-time alerts are on it turns red at once.', 'band', l.claude && l.band !== 'other')}</ul>
    ${l.background ? '<p style="margin-top:10px"><button type="button" id="live-test">Send a test alert</button></p>' : ''}<p class="note" id="live-msg" role="status"></p></section>`;
};
let said = '';
const inAsk = part => part.startsWith('ask:');
function wireLive($app) {
  for (const id of ['live', 'ask-first']) {
    const box = document.getElementById(id), msg = document.getElementById(`${id}-msg`); if (!box) continue; msg.textContent = said && said.box === id ? said.text : '';
    box.addEventListener('click', async e => {
      const b = e.target.closest('[data-live], #live-test'); if (!b) return; b.disabled = true; msg.textContent = '';
      try {
        if (b.id === 'live-test') { await post('/api/live-test'); msg.textContent = 'Sent. If you don’t see it, look at your system’s notification settings and at Do not disturb.'; b.disabled = false; return; }
        const on = b.dataset.on !== 'true', part = b.dataset.live; await post('/api/live', { part, on });
        said = { box: id, text: part !== 'background' ? `${on ? 'On' : 'Off'}, from the next ${inAsk(part) ? b.dataset.name : 'Claude Code'} session you start.` : on ? 'On.' : 'Off. This dashboard stays open until you sign out or stop it.' };
        await rulesPage($app, `[data-live="${part}"]`);
      } catch (err) { b.disabled = false; msg.textContent = err.message; }
    });
  }
  said = '';
}

// Prompt injection: one switch for all of it, and one for each thing it looks for. unseen: what no log can show, so quiet is never taken for safe
const UNSEEN = ['Orders inside an image, a sound or a video.', 'What an agent read but did not write in its log.', 'What a connector says its tools are for, unless the agent’s log has it.', 'An order in new words that leads to an ordinary step. Reworded ones are often missed until the agent acts on them.', 'A model that was trained to misbehave, or a page that lies without giving orders.'];
const openLists = new Set();
// Asking first, per agent: those that can ask, those that can only stop a step, and those with neither, so nobody is quietly left out
const ASKS = ['Sends out a file that usually holds keys, or sends keys to a site you never mentioned.', 'Runs a download without anyone reading it.', 'Deletes a whole folder.', 'Sets something to run by itself.', 'Does something risky you did not ask for, after the agent read a text that gives it orders. The prompt injection rules below decide this, and one you mute there is not asked about either.'];
const isOn = a => a.state === 'on' || a.state === 'old';
const askCard = l => {
  if (!l?.ask?.list) return ''; const { list, rest, setup } = l.ask, can = list.filter(a => a.can === 'ask'), stops = list.filter(a => a.can === 'block'), n = list.filter(isOn).length;
  const more = (id, name, body) => `<details data-list="${id}" ${openLists.has(id) ? 'open' : ''}><summary>${name}</summary>${body}</details>`;
  const row = a => { const on = isOn(a), name = esc(a.name);
    return `<li><span>${name} <span class="status ${on ? 'pass' : 'optional'}">${on ? 'On' : 'Off'}</span>${a.state === 'old' ? ' <span class="chip">Older version</span>' : ''}${a.note ? `<br><span class="note">${esc(a.note)}</span>` : ''}${a.state === 'other' ? `<br><span class="note">${a.shared ? 'Its hooks file has comments or can’t be read, so KAUTION leaves it alone.' : 'Something that isn’t KAUTION’s has that name, so it is left alone.'} <code>${esc(tilde(a.file))}</code></span>` : ''}</span>${a.state === 'other' ? '' : `<span class="ask-b">${a.state === 'old' ? `<button type="button" data-live="ask:${esc(a.id)}" data-on="false" data-name="${name}" aria-label="Update: ${name}">Update</button> ` : ''}<button type="button" data-live="ask:${esc(a.id)}" data-on="${on}" data-name="${name}" aria-label="Turn ${on ? 'off' : 'on'}: ${name}">Turn ${on ? 'off' : 'on'}</button></span>`}</li>`; };
  return `<section class="card" id="ask-first" style="margin-bottom:16px"><h2>Ask me first <span class="status ${n ? 'pass' : 'optional'}">${n ? `On in ${n} of ${list.length}` : 'Off'}</span></h2>
    <p class="note">Just before an agent runs a step, KAUTION looks at it. If it looks dangerous, the agent stops and asks you, with the reason. Every other step goes on without a word. It is a safety net, not a guarantee: a step written in a way it doesn’t know goes ahead.</p>
    ${can.length ? `<h3>These can ask you</h3><ul class="mini rules">${can.map(row).join('')}</ul>` : ''}
    ${stops.length ? `<h3>These can only stop a step</h3><p class="note">They have no way to ask. Turned on, a dangerous step does not run, and the agent is told to put it to you. If you want it, run it yourself.</p><ul class="mini rules">${stops.map(row).join('')}</ul>` : ''}
    ${!list.length ? '<p class="note">No agent this can be set up in was found on this computer.</p>' : ''}
    ${rest.length ? `<h3>Not set up from here</h3><p class="note">${rest.map(a => esc(a.name)).join(', ')}. You still get the alert after a dangerous step. If one of them has hooks, it can add this itself: see “Another agent”.</p>` : ''}
    <p class="note" id="ask-first-msg" role="status"></p>
    ${more('ask-about', 'When it asks you', `<p class="note">Before a step that:</p><ul class="plain">${ASKS.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`)}
    ${list.length ? more('ask-where', 'What is added, and where', `<ul class="plain">${list.map(a => `<li>${esc(a.name)}: ${a.shared ? 'KAUTION’s entry in' : 'a file or folder of KAUTION’s own,'} <code>${esc(tilde(a.file))}</code></li>`).join('')}<li>Turning it off takes out only that. Do so before you uninstall KAUTION.</li><li>If a check fails or takes over 10 seconds, the agent goes on as it would without it.</li><li>In a terminal: <code>kaution ask-first</code></li></ul>`) : ''}
    ${more('ask-setup', 'Another agent', `<p class="note">Paste this into its chat. It adds the hook to its own settings, if it has hooks that run before a step.</p><div class="copy"><pre class="snip" id="ask-text">${esc(setup)}</pre><button type="button" data-copy="ask-text" aria-label="Copy the setup text">Copy</button></div>`)}</section>`;
};
const injectionCard = (a, asking) => {
  const all = a.rules.find(r => r.id === 'injection'); if (!all || !a.parts) return '';
  const row = p => `<li><span>${esc(p.title)}${p.muted ? ' <span class="chip">Muted</span>' : ''}<br><span class="note">${esc(p.why)}${p.asks ? '' : ' Live only.'}</span></span><button type="button" data-rule="${esc(p.id)}" data-muted="${p.muted}" aria-label="${p.muted ? 'Unmute' : 'Mute'}: ${esc(p.title)}">${p.muted ? 'Unmute' : 'Mute'}</button></li>`;
  const list = (id, name, l) => { const off = l.filter(p => p.muted).length; return `<details data-list="${id}" ${openLists.has(id) ? 'open' : ''}><summary>${name} <span class="note">${l.length}${off ? `, ${off} muted` : ''}</span></summary><ul class="mini rules">${l.map(row).join('')}</ul></details>`; };
  return `<section class="card" id="injection" style="margin-bottom:16px"><div class="inj-h"><h2>Prompt injection ${all.muted ? '<span class="chip">Muted</span>' : ''}</h2><button type="button" data-rule="injection" data-muted="${all.muted}" aria-label="${all.muted ? 'Unmute' : 'Mute'}: all prompt injection rules">${all.muted ? 'Unmute all' : 'Mute all'}</button></div>
    <p class="note">A web page, issue, package or tool result can hold text that gives your agent orders. These rules run while your agents work. You are told at once only when an agent then does something risky you had not asked for. Text that only gives orders waits in <a href="#/triage">Triage</a>.</p>
    <p class="note">Every rule here is live, for every agent whose log KAUTION reads. ${asking ? 'Where “Ask me first” is on, they are also checked before a step runs, except those marked “Live only”.' : 'Turn on “Ask me first” above to have them also checked before a step runs, except those marked “Live only”.'}</p>
    ${list('text', 'What the text says', a.parts.filter(p => p.group === 'text'))}${list('next', 'What the agent did next', a.parts.filter(p => p.group === 'next'))}
    <details data-list="unseen" ${openLists.has('unseen') ? 'open' : ''}><summary>What it can’t see</summary><ul class="plain">${UNSEEN.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details></section>`;
};

export async function rulesPage($app, focus = null) {
  document.title = 'Alert rules | KAUTION'; here([['Alert rules']]);
  const [a, l] = await Promise.all([get('/api/alerts'), get('/api/live').catch(() => null)]); // null: a server from before it
  const others = a.rules.filter(r => r.id !== 'injection' || !a.parts);
  const proj = p => p ? tilde(p).split(/[\\/]/).pop() : 'no project', muted = others.filter(r => r.muted).length;
  $app.innerHTML = `<div class="page-h"><div><h1>Alert rules</h1><p>What KAUTION checks for after every scan. A muted rule still finds things, but only notes them: they go to Noted in <a href="#/triage?tab=noted">Triage</a>, and nothing asks for your attention.</p></div></div>
    ${l ? liveCard(l) : ''}
    <div id="t-rules">${askCard(l)}${injectionCard(a, !!l?.ask?.list?.some(isOn))}<section class="card"><h2>${a.parts ? 'Other rules' : 'Rules'} <span class="note">${muted ? `${muted} muted` : 'All on'}</span></h2>
      <ul class="mini rules">${others.map(r => `<li><span>${esc(r.title)}${r.muted ? ' <span class="chip">Muted</span>' : ''}<br><span class="note">${esc(r.why)}</span></span><button type="button" data-rule="${esc(r.id)}" data-muted="${r.muted}" aria-label="${r.muted ? 'Unmute' : 'Mute'}: ${esc(r.title)}">${r.muted ? 'Unmute' : 'Mute'}</button></li>`).join('')}</ul></section>
    ${a.unflagged?.length ? `<section class="card" style="margin-top:16px"><h2>What you chose not to flag</h2><ul class="mini">${a.unflagged.map(u => `<li><span><code>${esc(u.name)}</code> <span class="note">in ${esc(proj(u.project))}</span></span><button type="button" data-reflag='${esc(JSON.stringify([u.project, u.name]))}'>Flag again</button></li>`).join('')}</ul></section>` : ''}<p class="err" id="r-err" role="alert" hidden></p></div>`;
  wireLive($app);
  const box = document.getElementById('t-rules'); if (focus) $app.querySelector(focus)?.focus({ preventScroll: true });
  box.addEventListener('toggle', e => { const id = e.target.dataset?.list; if (id) openLists[e.target.open ? 'add' : 'delete'](id); }, true);
  box.onclick = async e => {
    if (e.target.closest('[data-live], [data-copy]')) return;
    const again = e.target.closest('[data-reflag]'), b = e.target.closest('[data-rule]'); if (!again && !b) return;
    try {
      if (again) { const [project, name] = JSON.parse(again.dataset.reflag); await post('/api/unflag', { project, name, on: false }); } else await post('/api/alert-rule', { rule: b.dataset.rule, muted: b.dataset.muted !== 'true' });
      refreshAlerts(); if (box.isConnected) await rulesPage($app, b ? `[data-rule="${b.dataset.rule}"]` : null);
    } catch (err) { const el = document.getElementById('r-err'); el.hidden = false; el.textContent = err.message; }
  };
}
