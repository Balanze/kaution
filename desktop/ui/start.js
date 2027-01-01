// Shown until the dashboard answers, then replaced by it. It stays only when the dashboard could not start, and says why.
const { core, event } = window.__TAURI__;
function show({ phase, why }) {
  const failed = phase === 'failed';
  document.getElementById('title').textContent = failed ? 'Kaution could not start' : 'Starting Kaution…';
  document.getElementById('why').textContent = failed ? `${why}\n\nTo try again, close this window and open Kaution again.` : '';
}
await event.listen('now', e => show(e.payload));
show(await core.invoke('now'));
