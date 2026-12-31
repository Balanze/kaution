// A project's memory, below the filters on its page: instructions (CLAUDE.md), the notes agents kept, and hooks.
import { esc, count, day, file, who, pathLink, prose } from '../ui.js';

const WHERE = { above: 'From a folder above', inside: 'In a folder inside', everywhere: 'Every project' };
const FEW = 6; // rows shown before the rest are folded away
const by = n => n.agents ? n.agents.map(who).join(' and ') : n.but ? `Every agent but ${who(n.but)}` : 'Every agent';
const fold = (rows, what, open) => rows.slice(0, FEW).join('') + (rows.length > FEW ? `<li><details class="more" data-note="more:${what}" ${open.has('more:' + what) ? 'open' : ''}><summary>${count(rows.length - FEW, `more ${what}`)}</summary><ul>${rows.slice(FEW).join('')}</ul></details></li>` : '');

const note = (n, open) => `<li><details data-note="${esc(n.path)}" ${open.has(n.path) ? 'open' : ''}><summary><strong>${esc(n.title)}</strong><span class="about">${esc(n.about)}</span><span class="note">${WHERE[n.where] ? WHERE[n.where] + ' · ' : ''}${esc(by(n))}</span></summary>
  <div class="body"><p class="note">${pathLink(n.path)} · changed ${day(n.at)}</p><pre>${esc(n.text)}</pre>${n.cut ? '<p class="note">Only the start is shown. Open the file for the rest.</p>' : ''}</div></details></li>`;
const hook = h => `<li class="hook"><strong>${esc(h.event)}${h.matcher && h.matcher !== '*' ? ` <span class="chip">${esc(h.matcher)}</span>` : ''}</strong><code>${esc(h.command)}</code><span class="note">${WHERE[h.where] ? WHERE[h.where] + ' · ' : ''}${esc(who(h.agent))}${h.source === 'settings' ? '' : `, ${esc(h.source)}`} · ${pathLink(h.file, file(h.file))}</span></li>`;

// The file that tells agents about this project, shown at the top of its page: its CLAUDE.md, else its AGENTS.md, else what
// another agent reads in their place. A CLAUDE.md that only points to AGENTS.md gives way to it.
export function guideOf(m) {
  const own = (m?.notes ?? []).filter(n => n.kind === 'instructions' && n.where === 'project'), named = re => own.find(n => re.test(file(n.path)));
  const claude = named(/^CLAUDE\.md$/i), agents = named(/^AGENTS\.md$/i);
  return (claude && !(agents && /^@\S*AGENTS\.md$/i.test(claude.text.trim())) ? claude : agents) ?? own[0] ?? null;
}
// Lines cut to a width in the file belong together; lists, tables, headings and code keep their lines.
function unwrap(text) {
  const out = []; let code = false;
  for (const l of text.replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    const fence = /^\s*```/.test(l), last = out.at(-1);
    if (!fence && !code && l.trim() && last?.trim() && !/^\s*([-*]|\d+\.)\s|^\s*\||^#/.test(l) && !/^\s*(```|\||#)/.test(last)) out[out.length - 1] = `${last} ${l.trim()}`;
    else out.push(l);
    if (fence) code = !code;
  }
  return out.join('\n');
}
export function guideSection(m, n) {
  if (!m) return '';
  if (!n) return '<div class="guide"><h2>Instructions for agents</h2><p class="note">This project has no CLAUDE.md or AGENTS.md. Agents read one of these when they start work, so it is a good place to say what the project is and how to work in it.</p></div>';
  return `<div class="guide"><h2>${pathLink(n.path, file(n.path))}</h2><div id="guide-text">${prose(unwrap(n.text))}${n.cut ? '<p class="note">Only the start is shown. Open the file for the rest.</p>' : ''}</div>
    <p class="note"><button type="button" id="guide-all" aria-expanded="false" aria-controls="guide-text" hidden>Show all</button>What ${esc(n.agents ? by(n) : n.but ? `every agent but ${who(n.but)}` : 'every agent')} read${n.agents?.length === 1 ? 's' : n.agents ? '' : 's'} when work starts here. Changed ${day(n.at)}.</p></div>`;
}

// m: null when the server is from before this. guide: the file already shown at the top, so not listed again. agent: the page's agent filter
export function memorySection(m, agent, open, history, guide = null) {
  if (!m) return '';
  const notes = m.notes.filter(n => n !== guide).filter(n => !agent || (n.agents ? n.agents.includes(agent) : n.but !== agent)), hooks = m.hooks.filter(h => !agent || h.agent === agent);
  const parts = [['Instructions', 'instructions', notes.filter(n => n.kind === 'instructions').map(n => note(n, open))], ['Auto memory', 'notes', notes.filter(n => n.kind === 'memory').map(n => note(n, open))], ['Hooks', 'hooks', hooks.map(hook)]].filter(([, , l]) => l.length);
  return `<section class="solid mem" aria-labelledby="mem-h"><div class="mem-head"><h2 id="mem-h">Memory</h2><p class="note">${parts.length ? `What ${guide ? 'else ' : ''}${agent ? esc(who(agent)) : 'agents'} ${agent ? 'knows' : 'know'} when work starts here.${guide ? ` ${esc(file(guide.path))} is at the top of this page.` : ''} <a href="${history}">See earlier versions</a>` : guide ? `Nothing besides ${esc(file(guide.path))}, at the top of this page. <a href="${history}">See earlier versions</a>` : agent ? `No instructions, notes or hooks for ${esc(who(agent))} in this project yet.` : 'No CLAUDE.md, auto memory or hooks in this project yet.'}</p></div>
    ${parts.map(([name, what, l]) => `<h3>${name} <span class="n">${l.length}</span></h3><ul>${fold(l, what, open)}</ul>`).join('')}</section>`;
}
