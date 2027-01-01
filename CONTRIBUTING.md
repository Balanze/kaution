# Contributing to KAUTION

Thank you for helping. Bug reports, an agent confirmed on your computer, clearer wording and code are all welcome.

> [!IMPORTANT]
> **Never put real sessions, keys or exports in an issue or a pull request.** Logs hold prompts, file paths and sometimes passwords. Make up an example that shows the same problem, and look over every screenshot before you add it.

- [Where help is needed most](#where-help-is-needed-most)
- [Report a bug](#report-a-bug)
- [Report a security problem](#report-a-security-problem)
- [Run it from the code](#run-it-from-the-code)
- [Find your way around](#find-your-way-around)
- [Add an agent](#add-an-agent)
- [The desktop app](#the-desktop-app)
- [Rules the code keeps](#rules-the-code-keeps)
- [Send a pull request](#send-a-pull-request)

## Where help is needed most

**Agents confirmed on real installs.** Most readers are tested against made-up logs only. If you use one of [these agents](README.md#the-agents-it-reads), compare KAUTION with what you did in the agent: are the sessions, projects, commands and tokens right? Open an issue either way. "Kiro works on macOS" is useful too.

**macOS and Linux.** KAUTION has been used mostly on Windows so far.

**False alarms and missed ones.** Tell us what was flagged, or should have been, with a made-up command or text that does the same.

For a new feature or a large change, open an issue first, so we can agree on it before you spend time.

## Report a bug

[Open an issue](https://github.com/Balanze/kaution/issues) with:

- what you did, what you expected and what happened;
- your system, and the output of `kaution --version` and `node --version`;
- whether you use the npm package or the desktop app;
- the output of `kaution doctor`, if an agent is missing or looks wrong. Take out names and paths you don't want to share.

## Report a security problem

Don't describe it in a public issue. Open one that says only that you found a security problem, with no details, and we will arrange a private way to send them.

## Run it from the code

You need [Node.js](https://nodejs.org) 22.20 or later, or 24.7 or later if you use version 24.

```sh
git clone https://github.com/Balanze/kaution.git
cd kaution
```

It is TypeScript that Node runs as it is. There is nothing to install and no build step while you work. Restart it after a change in `src/`, and reload the page after one in `web/`.

**On made-up data**, the best way to start:

```sh
node desktop/test/demo.ts
```

Open `http://localhost:4799`. The projects, prompts and keys are invented, in a folder of their own in your temp folder. Stop it with Ctrl+C and the folder is deleted.

**On your own agents:**

```sh
node bin/kaution.js open
```

This uses the same record as an installed KAUTION, in `~/.kaution`. The first start in a terminal also turns on background alerts and the line above the Claude Code prompt, which then run from your clone. Before you delete the clone, turn them off:

```sh
node bin/kaution.js background off
node bin/kaution.js band off
```

`node bin/kaution.js` takes every command that `kaution` does.

## Find your way around

| Where | What is there |
|---|---|
| `bin/kaution.js` | What the `kaution` command starts |
| `src/cli/` | The commands |
| `src/server.ts` | The dashboard's server and its API |
| `src/sources/` | The readers, which turn each agent's logs into the same records |
| `src/detect.ts` | Finds and masks keys and personal data |
| `src/inject.ts` | Finds orders hidden in what an agent read |
| `src/cases.ts`, `src/levels.ts` | Triage, and how serious something is |
| `web/` | The dashboard: plain JavaScript and CSS, with one file for each page in `web/pages/` |
| `desktop/` | The Windows and Mac app |
| `scripts/build.ts` | Makes `dist/` for the npm package |

Most files start with a comment that says what they do and why.

## Add an agent

KAUTION finds many agents it has never heard of by the shape of their files, so check first whether yours already shows up. A reader of its own gives more detail.

1. **Use the agent for real work** and look at what it writes. Don't guess a folder or a format from its documentation alone.
2. **Write the reader.** An agent with a file for each session goes in `src/sources/agents-files.ts`, and one with a SQLite database in `src/sources/agents-sqlite.ts`. A reader is a `Provider`, described in `src/sources/generic.ts`:

   | Part | What it gives |
   |---|---|
   | `id`, `name` | A short id that never changes, and the name people know |
   | `roots` | The folders it keeps its history in |
   | `files` | The logs or databases to read |
   | `parse` | The sessions in one of them: requests, replies, tokens and tool calls |
   | `cli`, `apps`, `ext` | Optional: its command, app or editor extension, so it is found before it has any history |

3. **Add it to the list** at the end of that file, and its name to `AGENTS` in `web/ui.js`.
4. **Add its connectors and skills** in `src/surfaces.ts`, if it has any.
5. **Check it** against the agent itself: the number of sessions, the projects, the times, the commands and the tokens.

Masking, storing and alerts are done for you. Leave out what a log doesn't say; never fill it in with a guess. If tokens are worked out from the text, mark them `estimated`.

In the pull request, say which version of the agent and which system you checked. If you work for its maker, please say that too.

## The desktop app

Kaution for Windows and Mac is the same dashboard with an icon beside the clock or in the menu bar. People who use it don't need Node.js.

- **The icon** turns red while something needs you: the same cases as Triage. It is faded while notifications are paused or Kaution isn't watching.
- **The panel** opens with a click. It shows what needs you and which agents are at work, each with its project and session. One click opens it in the dashboard.
- **Pause 1 hour** holds back notifications. Everything is still watched.
- **The dashboard** has a window of its own. Closing it leaves the icon.
- **With real-time alerts on**, the icon starts when you sign in, and a notification opens its case.
- **On a Mac**, the number of things that need you is beside the icon, and the panel also has Home's four numbers and today's use.

**How it is made.** `desktop/tauri/` is a small Rust program made with [Tauri](https://tauri.app), and `desktop/ui/` is the panel. The app runs the code in `src/` and `web/`, and shows what `src/tray.ts` works out. It decides nothing itself, so most changes belong in `src/` or `web/` and reach the npm package too.

**Build it.** You need Node.js 24.7 or later and [Rust](https://rustup.rs), on 64-bit Windows with Microsoft's C++ build tools, or on a Mac with macOS 13.5 or later.

```sh
cd desktop
npm install
npm run build
```

The installer or disk image is then in `desktop/out/`. It isn't signed, so your computer warns you before it runs.

**Test it.** From the top folder, this checks what the icon and panel are told. It needs no build:

```sh
node --test desktop/test/tray.test.js
```

`npm test` in `desktop/` also runs the built app on made-up data. The tests that install the app, or use the home folder and sign-in list, run only on GitHub's computers.

**No Windows PC or Mac?** Open a pull request. GitHub builds and tests both apps, and keeps them on the run's page with pictures from the tests.

[desktop/README.md](desktop/README.md) has the rest.

## Rules the code keeps

- **Nothing leaves the computer.** No telemetry, and no requests to other sites.
- **Agents' logs are only read.** KAUTION never changes them.
- **Keys are masked before they are saved.** That goes for the record, error messages and notifications.
- **No dependencies** in the npm package. Use what comes with Node.js. The desktop app has its own.
- **Every agent counts.** A feature should work for an agent nobody has listed, not only for the big ones.
- **Every system counts.** Think of Windows, macOS and Linux: paths, shells and where apps keep their files.
- **One bad log never stops it.** Skip what can't be read, and carry on.
- **Say what is known.** "May have" is right when it isn't certain, and "No price" is better than a guess.

Write for people who are not security experts: short sentences, plain words. Look at the code around yours and keep its style.

## Send a pull request

1. Fork the repo and make a branch from `main`.
2. Keep it to one change. Leave out unrelated clean-up.
3. Try it on the made-up data, and on your own agents if it touches a reader.
4. Say what changed, why, and how you checked it. This repo has tests for the desktop app, not for the dashboard, so how you checked matters. Name your system and Node.js version.
5. For a change people can see, add before and after pictures in light and dark, from the made-up data.

GitHub then installs and runs the npm package on Windows, macOS and Linux with the oldest and newest Node.js we support, and builds and tests both apps.

You can use AI tools. Read and try what they wrote before you send it; you answer for the change.

KAUTION has an [MIT license](LICENSE). By contributing, you agree that your work is shared under it.
