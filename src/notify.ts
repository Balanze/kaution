// A notification from the system itself, on Windows, a Mac or Linux. The words go in as data (variables or arguments) and are
// never put into a script, as a project's name could hold anything. Nothing is installed.
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

export type Note = { title: string; body: string; link: string };
export type Run = { file: string; args: string[]; env?: Record<string, string> };
const APP = 'KAUTION', KEY = `HKCU\\Software\\Classes\\AppUserModelId\\${APP}`;
type Env = Record<string, string | undefined>;
const system = (env: Env, ...p: string[]) => join(env.SystemRoot ?? 'C:\\Windows', 'System32', ...p);
// A click opens the link in the browser. The text is set as text, so no mark in it is read as XML
const TOAST = `$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml('<toast activationType="protocol"><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
$x.DocumentElement.SetAttribute('launch', $env:KAUTION_LINK)
$t = $x.GetElementsByTagName('text')
[void]$t.Item(0).AppendChild($x.CreateTextNode($env:KAUTION_TITLE))
[void]$t.Item(1).AppendChild($x.CreateTextNode($env:KAUTION_BODY))
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP}').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;

// What to run to show it. Only Windows can open the case from a click, so elsewhere the text says where to look
export function noteRun(n: Note, os: NodeJS.Platform = process.platform, env: Env = process.env): Run {
  if (os === 'win32') return { file: system(env, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoProfile', '-NonInteractive', '-Command', TOAST], env: { KAUTION_TITLE: n.title, KAUTION_BODY: n.body, KAUTION_LINK: n.link } };
  const body = `${n.body} Open KAUTION to see it.`;
  if (os === 'darwin') return { file: '/usr/bin/osascript', args: ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', '--', n.title, body] };
  return { file: 'notify-send', args: [`--app-name=${APP}`, '--', n.title, body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')] };
}
export type Sent = { ok: boolean; why?: string };
export const notify = (n: Note, r = noteRun(n)): Promise<Sent> => new Promise(done => {
  let err = ''; const p = spawn(r.file, r.args, { env: { ...process.env, ...r.env }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }), late = setTimeout(() => p.kill(), 20_000);
  p.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(0, 2000); });
  p.on('error', (e: any) => { clearTimeout(late); done({ ok: false, why: e.code === 'ENOENT' ? `${r.file} is not on this computer` : e.message }); });
  p.on('close', code => { clearTimeout(late); done(code === 0 ? { ok: true } : { ok: false, why: err.trim().split('\n')[0] || 'the system did not take it' }); });
});

// Windows shows a notification only from a name it knows. Taken away when real-time alerts are turned off
const reg = (args: string[]) => { const r = spawnSync(system(process.env, 'reg.exe'), args, { encoding: 'utf8', windowsHide: true }); if (r.error || r.status) throw new Error(`Windows did not accept the setting: ${(r.stderr || r.error?.message || '').trim()}`); };
export const named = { args: ['add', KEY, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', APP, '/f'], undo: ['delete', KEY, '/f'] };
export const regRun = reg;
