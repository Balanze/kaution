// How something KAUTION flagged stands: its answer and how serious it is. Answers are given in Triage only (pages/found.js).
import { esc } from './ui.js';

export const VERDICT = { new: 'Needs review', real: 'Acknowledged', false: 'False alarm', ignored: 'Ignored', fixed: 'Fixed', muted: 'Muted', noted: 'Noted' };
// How serious it is (src/levels.ts); a server from before levels says nothing
export const LEVEL = { act: 'Act now', check: 'Check', noted: 'Noted' };
export const level = l => LEVEL[l] ? `<span class="status ${{ act: 'fail', check: 'warn', noted: 'low' }[l]}">${LEVEL[l]}</span>` : '';
export const verdict = v => `<span class="verdict v-${esc(v)}">${esc(VERDICT[v] ?? v)}</span>`;
// Said wherever a sensitive value can be marked a false alert
export const LABEL_NOTE = 'A false alarm no longer raises the label of its session or project, so agents you share that project with may read a session that was Restricted because of it. The value stays masked.';
export const RESTART = '<p class="note" role="status">Restart KAUTION to review these: it was started before an update.</p>';
