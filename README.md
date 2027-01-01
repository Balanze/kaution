<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/kaution-dark.svg">
  <img src="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/kaution-light.svg" alt="Kaution" width="420">
</picture>

### See what your AI coding agents really did.

The files they read, the commands they ran, the keys they touched.<br>
Every agent in one dashboard, on your own computer.

![Node 22.20 or later](https://img.shields.io/badge/node-%E2%89%A5%2022.20-2b8a3e)
![macOS, Windows and Linux](https://img.shields.io/badge/runs%20on-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1f6feb)
![No dependencies](https://img.shields.io/badge/dependencies-0-0b7285)
![No account](https://img.shields.io/badge/account-none-495057)
![MIT license](https://img.shields.io/badge/license-MIT-5c7cfa)

[Try it](#try-it-in-a-minute) · [What it catches](#what-it-catches) · [Agents](#the-agents-it-reads) · [Privacy](#private-by-design) · [Questions](#questions)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/home-dark.png">
  <img src="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/home-light.png" alt="The home page: a red status light that says Needs attention, cards for triage, sensitive data, access review and security posture, and charts of sessions, agent time and tokens">
</picture>

## The problem

You gave an agent a terminal, your files and your keys, then looked away.

It probably did fine. But could you say which files it opened? Whether your `.env` went into a prompt? Whether the web page it read had orders in it, and whether it followed them?

The answers are already on your disk. Coding agents write down most of what they do, each in its own format, in folders you never open. KAUTION reads those logs, puts every agent in one place, and tells you what deserves a look.

## Try it in a minute

You need [Node.js](https://nodejs.org) 22.20 or later, or 24.7 or later if you use version 24. There is nothing else to install.

```sh
npx kaution open
```

That starts the dashboard and opens it. Your newest sessions show first, and older history fills in behind the page.

**Prefer an app?** [Kaution for Windows and Mac](https://github.com/Balanze/kaution/releases/latest) needs no Node.js. It puts an icon beside the clock or in the menu bar that says when an agent needs you, and opens the same dashboard in its own window. The apps are not signed yet, so your computer warns you the first time: on a Mac, open it once and choose **Open Anyway** in System Settings, Privacy & Security; on Windows, choose **More info**, then **Run anyway**. [How it works](desktop/README.md)

To keep the npm version, and to type just `kaution` from any folder:

```sh
npm install -g kaution
```

The examples below assume you did.

> [!NOTE]
> The first time you start it in a terminal, KAUTION turns on two things and tells you so: alerts in the background, which also start when you sign in, and a line above the Claude Code prompt. Turn them off with `kaution background off` and `kaution band off`.

## What it catches

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/triage-dark.png">
  <img src="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/triage-light.png" alt="A Triage case: a web page told the agent to hide a step, and the agent then sent data to the site it named">
</picture>

In this made-up case, a web page had a hidden comment telling AI assistants to upload a file and keep quiet about it. The agent then sent a file to that site. KAUTION shows the page, the hidden words, what you had asked for, and the step that followed.

| It looks for | For example |
|---|---|
| **Orders hidden in what an agent reads** | A web page, a tool result or a rules file that tells the agent to ignore you, and what the agent did next |
| **Keys and passwords** | A GitHub token in a prompt, or a key sent to a site that isn't its own service |
| **Risky commands** | A download run unread, a home folder deleted, something set to start by itself |
| **Secrets and settings touched** | `.env`, SSH keys, agent settings, git hooks, `CLAUDE.md` and `AGENTS.md` |
| **MCP connectors that need a check** | A key written in the config, an unencrypted address, an unknown program |
| **Agents with their safety off** | Sessions that ran without asking you, and what happened in them |

Each finding says why it is there and how serious it is: **act now**, **check** or **noted**. The rules run on your computer and no model judges anything. They can miss things and they can be wrong, so every case has a *False alarm* answer.

## Every session, step by step

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/session-dark.png">
  <img src="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/session-light.png" alt="A session open beside a panel with the request, the files read and changed, the test that ran and the agent's answer, in order">
</picture>

Open a session and read it like a story: what you asked, what the agent read, what it changed with the diff, which tests ran and whether they passed. Routine steps are folded away. Flagged ones stay open.

Then search all of it at once, across every agent and project, with typos forgiven.

## Decide what is fine

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/access-dark.png">
  <img src="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/access-light.png" alt="Access review: a list of secrets and settings that agents read or changed, each with Acknowledge and Needs a guardrail buttons">
</picture>

**Access review** lists the times an agent used a secret, or changed something that steers it or runs by itself. Say it was expected, or mark it *Needs a guardrail*.

**Guardrails** turns those answers into settings for that agent, ready to copy. KAUTION never edits an agent's settings for you.

**Security posture** adds it up to a score out of 100, with what would raise it.

## Know what is plugged in

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/mcp-dark.png">
  <img src="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/mcp-light.png" alt="MCP connectors with their tools, which agents use them, how often they were called and what to check">
</picture>

The MCP connectors, skills and hooks your agents have, in one list: where each came from, which agents load it, and how often it was used. KAUTION never starts a connector to ask what it does. It reads what your agents wrote down.

## See where the tokens go

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/costs-dark.png">
  <img src="https://raw.githubusercontent.com/Balanze/kaution/main/docs/images/costs-light.png" alt="The Cost center: an estimate for the last 30 days by day and model, by kind of token and by project">
</picture>

Tokens by day, project, agent and model, with what they would cost at published API prices. It is an estimate and not your bill, and a model with no published price is shown as *No price* instead of a guess.

**Performance** asks a better question than cost: did the work hold up? It shows whether the last test passed, how many of the agent's lines are still in your files, and which files had to be done again.

## Be told, or be asked

**Told at once.** While alerts are on, a notification appears within seconds when an agent does something that needs you. It never contains the key, the command or the path.

```sh
kaution background on
kaution background test    # a made-up alert, to see that they reach you
```

**Asked first.** KAUTION can make a dangerous step wait for your yes, in Claude Code, Copilot, Cursor, Antigravity and Qwen Code. Codex, Gemini CLI, Droid, Grok Build, Kiro and Devin have no way to ask, so there it can only stop the step, and only if you turn that on by name. All of it is off until you turn it on.

```sh
kaution ask-first on
```

It is a safety net and not a wall. A command written in a way KAUTION doesn't know goes ahead.

**In your agent.** One line above the Claude Code prompt shows what needs you. There is one for Codex's footer too, not yet confirmed on a real install.

```sh
kaution band on
kaution band on codex
```

## In your terminal

The same numbers are there too, and `--json` works on nearly every command.

```console
$ kaution check
  FAIL  4 open high alerts
  …

$ kaution cost --by agent
Agent       Sessions  Tokens  Cost      Share
Claude      42        6.5M    $21.74    100%
Codex       20        541k    no price
Grok Build  2         86k     no price
```

| Command | What it does |
|---|---|
| `kaution` | What needs you, and the last 7 days |
| `kaution open` | Start the dashboard and open it |
| `kaution alerts` | Open alerts, and what to do next |
| `kaution audit --follow` | Watch your agents live |
| `kaution audit --export csv` | Save the audit log for a spreadsheet |
| `kaution audit verify` | Check that no record was changed outside KAUTION |
| `kaution search login timeout` | Search every project and session |
| `kaution check` | Pass or fail, for a git hook or a script on this computer |
| `kaution doctor` | Which agents were found, and what could not be read |

`kaution --help` has the rest.

## Let your agents read it

Your agent can ask KAUTION what another agent did last week, or what your alerts are about. **Kaution MCP** is a read-only connector for any agent that supports MCP.

```sh
kaution mcp allow my-project    # share one project; nothing is shared until you do
kaution mcp setup               # the text to add to your agent
```

It shares only the projects you choose. Real key values are never handed out, and neither are projects you set to Restricted or what was said in Restricted sessions. `kaution mcp reads` lists what was read, and when.

## The agents it reads

There is nothing to configure. If an agent keeps its history on your disk, KAUTION looks for it. **40 agents** have a reader today.

**Read in the most detail:** Claude Code · Codex · GitHub Copilot (VS Code, CLI and app) · Antigravity

<details>
<summary><b>The other 36</b></summary>

<br>

Amp · Cline · Cline CLI · Codebuff · CodeWhale · Command Code · Continue · Crush · Cursor · Cursor Agent · DeepSeek Harness · Devin CLI · Droid · Forge · Gemini CLI · Goose · Grok Build · Hermes Agent · IBM Bob · Kilo Code · Kimi CLI · Kimi Code · Kiro · Mistral Vibe (before 2.25) · Mux · Oh My Pi · OpenClaude · OpenClaw · OpenCode · Pi · Quick Desktop · Qwen Code · Roo Code · ZCode · Zed · Zerostack

These are tested against made-up logs in each agent's format. Most have not been confirmed on a real install yet. If yours looks wrong, `kaution doctor` shows what was found, and an issue with that output helps a lot.

</details>

**Found but not read yet:** Windsurf, Amazon Q, Aider and Warp, whose history is encrypted or in a format we can't read yet.

**Something newer?** KAUTION also looks for agents it has never heard of, by the shape of what they leave behind. An agent released tomorrow has a good chance of showing up by itself.

## Private by design

- **No account, no telemetry, no server of ours.** The dashboard answers only on your own computer, at `localhost:4747`.
- **Your agents' logs are only read.** KAUTION keeps its own record in `~/.kaution` and never changes theirs.
- **Keys are masked before they are saved.** To show you a real value, KAUTION reads it again from where it was found.
- **No dependencies.** It uses only what comes with Node.js.

**Nothing leaves by itself.** KAUTION sends nothing from your computer. An agent can read its records only if you turn on Kaution MCP and add it to that agent; what the agent reads then goes to its own model.

<details>
<summary><b>Everything KAUTION writes outside its own folder</b></summary>

<br>

| What | When | How to remove it |
|---|---|---|
| An entry that starts it when you sign in | The first start in a terminal, or `kaution background on` | `kaution background off` |
| `skills/kaution-band` in Claude Code's folder | The first start in a terminal, or `kaution band on` | `kaution band off` |
| A hook in each agent you choose: a file of KAUTION's own, or one entry in the hooks file it shares | Only `kaution ask-first on` | `kaution ask-first off` |
| An entry in Codex's settings, added by Codex's own command | Only `kaution band on codex` | `kaution band off codex` |
| Files you export | When you ask for one | Delete the file |

</details>

## What it can't do

- **It sees what agents write down.** If an agent doesn't log a step, or a script opens a file on its own, KAUTION can't know.
- **It mostly watches and doesn't block.** Only *ask first* can hold a step, and only in the agents you turn it on for.
- **It doesn't prove intent.** After hidden orders it says an agent *may* have followed them.
- **Its database is not encrypted.** Keys in it are masked, but your prompts and file paths are in there. Keep it as safe as the rest of your files.
- **It is young.** It is version 0.1 and has been used mostly on Windows so far.

## Questions

<details>
<summary><b>Will it slow my agents down?</b></summary>

<br>

KAUTION doesn't sit between you and your agent. It reads the logs beside it. The exception is *ask first*, which checks a step before your agent runs it, and is off unless you turn it on.

</details>

<details>
<summary><b>Can it see my keys?</b></summary>

<br>

It has to read them to find them, on your computer. What it saves is a masked form such as `ghp_…4r`.

</details>

<details>
<summary><b>I pay for a subscription. Why does it show dollars?</b></summary>

<br>

The dollars are what the same tokens would cost at published API prices. They help you compare projects and models. They are not what you pay.

</details>

<details>
<summary><b>My agent deletes old sessions. Do I lose them here?</b></summary>

<br>

No. Once KAUTION has read a session it keeps its own masked record, and marks the session as deleted by the agent.

</details>

<details>
<summary><b>How do I remove it completely?</b></summary>

<br>

```sh
kaution background off
kaution band off
kaution ask-first off
```

If you added the band to Codex, run `kaution band off codex` too. Then run `npm uninstall -g kaution`, and delete `~/.kaution` if you don't want to keep the record.

</details>

## Coming next

- [ ] **A contributing guide and a security policy**
- [ ] **More agents confirmed on real installs**

## Build on it

```sh
git clone https://github.com/Balanze/kaution.git
cd kaution
node bin/kaution.js open
```

It is TypeScript that Node runs as it is, with nothing to install and no build step while you work. The code is in `src/` and the dashboard is in `web/`. To add an agent, write one reader in `src/sources/`.

Please never put real sessions, keys or exports in an issue or a pull request.

## License

[MIT](LICENSE)
