// The project and session behind a case in Triage, near its top (src/cases.ts, whereOf).
import { esc, count, short, when, day, chips, pathLink, who } from '../ui.js';

// step: the one to open and mark there
export const toSession = (id, chapter = -1, step = null) => `#/s/${encodeURIComponent(id)}/chapters${chapter >= 0 ? `/${chapter + 1}${step ? '?step=' + encodeURIComponent(step) : ''}` : ''}`;
const facts = l => `<dl class="t-facts">${l.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
export function where(c) {
  const w = c.where; if (!w) return ''; // a server from before this
  const [s, ...rest] = w.sessions, p = w.projects.find(x => x.path === s?.project && c.cause) ?? w.projects[0], others = w.projects.filter(x => x !== p), at = s && c.evidence?.session.id === s.id ? c.evidence.session.chapter : -1;
  const project = p ? `<p class="t-name"><a href="#/p/${encodeURIComponent(p.path)}">${esc(p.name)}</a> ${p.label_sens ? chips(p) : ''}</p>${facts([['Folder', pathLink(p.path)], ['Sessions', p.sessions ? `${p.sessions}, last ${day(p.last)}` : 'None recorded'], ['Also in', others.map(o => `<a href="#/p/${encodeURIComponent(o.path)}">${esc(o.name)}</a>`).join(', ')]])}`
    : `<p class="t-name">${w.everywhere ? 'Every project' : 'No project'}</p><p class="note">${w.everywhere ? 'This is a setting for all your work, not for one project.' : 'The session was not in a project folder.'}</p>`;
  const session = s ? `<p class="t-name"><a href="${toSession(s.id, at, c.evidence?.step.id)}">${esc(s.title || 'Untitled session')}</a></p>${facts([['Agent', esc([who(s.agent), s.via].filter(Boolean).join(', '))], ['Model', s.model && esc(s.model)], ['When', s.started && esc(s.ended && when(s.ended) !== when(s.started) ? `${when(s.started)} to ${when(s.ended)}` : when(s.started))], ['Project', s.project !== p?.path && s.projectName && esc(s.projectName)], ['Files', s.files ? `${count(s.files, 'file')} changed` : 'None changed'], ['Seen here', s.times > 1 && count(s.times, 'time')]])}`
    : `<p class="t-name">No session</p><p class="note">${c.cause ? 'The session it came from is no longer recorded.' : 'This is about how something is set up, so no session caused it.'}</p>`;
  return `<section><h3>Where it happened</h3><div class="t-where"><div><h4>Project</h4>${project}</div><div><h4>${s && !c.cause ? 'Last used in this session' : 'Session'}</h4>${session}</div></div>
    ${rest.length ? `<details><summary>${count(w.total - 1, 'other session')}</summary><ul class="mini">${rest.map(x => `<li><a href="${toSession(x.id)}">${esc(short(x.title || 'Untitled session', 90))}</a><span class="note">${esc([x.projectName, who(x.agent), day(x.ended ?? x.started)].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul>${w.total - 1 > rest.length ? `<p class="note">The latest ${rest.length} are shown.</p>` : ''}</details>` : ''}</section>`;
}
