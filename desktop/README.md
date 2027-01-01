# Kaution for Windows and Mac

Kaution beside the clock, or in a Mac's menu bar. An icon says whether your coding agents need you, a small panel says what, in which project and session, and one click opens it in the KAUTION dashboard, in a window of its own. There is no Node or npm to set up first.

The app is made from the same code as the npm package, in `src` and `web` above this folder. This folder is not in the npm package.

## What it does

| The icon | Means |
|---|---|
| Red "!" | Something needs you now: the same cases as Triage, until you answer them |
| One colour, "i" | Nothing needs you |
| Faded | Notifications are paused, or Kaution isn't watching |

- **Click** the icon for the panel: up to three things that need you, and the agents that worked in the last five minutes. A click on one opens it.
- **Pause 1 hour** holds back notifications. Everything is still watched, and the icon still turns red.
- **Right-click** the icon to open the dashboard or quit.
- Closing the window leaves the icon. Quitting ends the icon and the window. With real-time alerts on, the watching goes on in the background.
- With real-time alerts on, the icon starts when you sign in. Turning them off takes that away too.

**On a Mac** the number of things that need you is beside the icon. The panel is see-through and also has Home's four numbers, the project and session an agent is in now, and today's use. The logo's rings spread while something needs you, unless "Reduce motion" is on. Kaution is in the Dock only while the dashboard's window is open.

Windows 11 puts a new icon behind the arrow beside the clock. Drag it out to keep it in view.

## Build

You need 64-bit Windows, Node 24.7 or newer (x64), Rust, and Microsoft's C++ build tools.

```powershell
cd desktop
npm install
npm run build
```

The result is `out\Kaution-Setup.exe`. It holds the code **as it is on disk**, with changes not committed too. For a version to give to others:

```powershell
npm run build -- --release
```

This refuses code that is not committed, and refuses to build without Node's own LICENSE, which must go with Node. It is taken from beside the Node you build with, or from `app\node-license.txt`. The licences of the Rust packages in the app are gathered by `licences.js`. The installer is not signed, so Windows warns before it runs.

**The Mac app** is built on a Mac (macOS 13.5 or newer) with the same commands, and the result is `out/Kaution-Mac-Apple-silicon.dmg`. It is not signed by Apple yet, so macOS blocks it the first time: open it once, then choose **Open Anyway** in System Settings, Privacy & Security.

Move the app to Applications first, as agents' connectors and the sign-in entry keep its path. Kaution asks for that when it is run from anywhere that goes away.

**Without either computer**, open a pull request. GitHub builds and tests both apps, and keeps them, with pictures from the tests, at the bottom of the run's page.

## Release

Set `version` in the `package.json` above, then push the tag for it: `v0.2.0` for 0.2.0. GitHub then checks everything again (`.github/workflows/publish.yml`), puts both apps on the Releases page and the package on npm, and tells the website. If a check fails, nothing is given out.

The apps are not signed yet. `checks.yml` signs the Mac app and has Apple check it as soon as the secrets it names are added.

To try all of that without giving anything out, push to the branch `try-release`.

## Test

```powershell
npm test
cd tauri; cargo test
```

The first runs the built exe on made-up homes in the temp folder. Windows open for a moment. It never uses your own data or sign-in list. `test/mac.test.js` and `test/installer.test.js` do use the home folder and sign-in list, so they run only on GitHub's computers.

## How it works

1. The installer puts everything in `%LOCALAPPDATA%\Kaution`, for you only. That folder stays the same from version to version, because agents' connectors, the band and the sign-in entry are set up with its path. An update goes in while an agent is using the old files.
2. `Kaution.exe` is a small Rust program made with [Tauri](https://tauri.app). It runs the dashboard's own program (`app\desktop.mjs`), or joins one already running. With real-time alerts on, that is the background one.
3. Every three seconds it asks the dashboard `GET /api/tray` and shows the answer. It decides nothing itself.
4. The window shows the dashboard and nothing else, and the dashboard can't reach the app. Links to other sites open in your browser.
5. A notification opens its case with a `kaution:` address, which can only name a page. On a Mac the app itself shows it (`Kaution --tell`), and the system's own way is used when the app may not.

`Kaution --panel` shows the panel, for a shortcut key of your own.

Your records are in `~\.kaution`, shared with the npm version. The port is 4747, or `KAUTION_PORT`.

**Commands.** The pages mention commands such as `kaution background off`. Without the npm package, run `%LOCALAPPDATA%\Kaution\app\kaution.cmd` in place of `kaution`, or on a Mac `/Applications/Kaution.app/Contents/Resources/app/kaution`.

**Remove it.** On the Alert rules page, turn off the band and asking first, and remove Kaution's connector from your agents. Then uninstall Kaution in Windows Settings. On a Mac, turn off real-time alerts too, then quit Kaution and move it to the Bin. Your records stay until you delete `~\.kaution`.

## Files

```
build.js     makes out\Kaution-Setup.exe, or the disk image on a Mac
licences.js  gathers the licences of the Rust packages in the app
tauri\       the Rust program, its settings, and the installer's own steps
ui\          the panel, and the page shown while Kaution starts
app\         what goes beside the dashboard: how it is started, its command line, the icons
test\        the tray summary, and each app from start to end
```

In `src`, `tray.ts` works out what the icon and the panel show.
