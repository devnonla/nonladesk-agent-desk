<p align="center">
  <img src="icon.svg" alt="Agent Desk" width="112" height="112">
</p>

<h1 align="center">Agent Desk</h1>

<p align="center">
  <strong>Every project gets its own Claude Code agent: chat, files, git and terminal side by side, on your Mac or over SSH.</strong><br>
  A mini app for <a href="https://github.com/devnonla/nonla-desk">Nonla Desk</a>.
</p>

<p align="center">
  <a href="https://github.com/devnonla/nonladesk-agent-desk/releases/latest"><img src="https://img.shields.io/github/v/release/devnonla/nonladesk-agent-desk?style=flat-square&color=d97757" alt="Release"></a>
  <img src="https://img.shields.io/badge/macOS-12%2B-1a1a1a?style=flat-square&logo=apple&logoColor=white" alt="macOS 12+">
  <img src="https://img.shields.io/badge/Nonla%20Desk-0.7.0%2B-ffa333?style=flat-square" alt="Nonla Desk 0.7.0+">
  <img src="https://img.shields.io/badge/needs-Claude%20Code%20CLI-d97757?style=flat-square" alt="Needs the Claude Code CLI">
</p>

<p align="center">
  <a href="#-install">Install</a> ·
  <a href="#-features">Features</a> ·
  <a href="#-make-it-yours">Make it yours</a> ·
  <a href="#-how-to-use">How to use</a> ·
  <a href="#-requirements">Requirements</a> ·
  <a href="#-what-it-touches">What it touches</a>
</p>

<p align="center">
  <img src="docs/images/hero.webp" alt="Agent Desk: agents grouped in teams on the left, a chat with Claude Code in the middle with tool calls and a task list, session info on the right (illustration)" width="100%">
</p>

> [!NOTE]
> Not an official Anthropic product. Agent Desk drives the `claude` CLI you already have installed and logged in.

---

## 💡 Why Agent Desk

Running Claude Code in five projects means five terminal tabs, and losing track of which one is waiting for you. Agent Desk turns each project folder into an **agent** with a name, a face and its own Claude Code session. They sit in one sidebar, grouped in teams, and a dot tells you who is busy. Click one and its conversation, files, git changes and terminal are right there.

- 🧑‍💻 **An agent is a folder and a session**: a local folder, or a folder on a server over SSH. Add the same folder again for another agent with its own session.
- 💬 **A real chat, not a log**: tool calls, thinking and replies stream in; queue a message or send it right away.
- 🗂️ **Everything next to the conversation**: files with a diff against `HEAD`, git changes, a terminal.
- 🌐 **A browser for your agents**: Chrome profiles with their own logins, driven by the agent, managed on one page.
- ⏰ **Scheduled tasks**: send an agent a prompt at set times, or just tell it in chat "every weekday at 9, check CI" and it makes the task.
- 🔍 **See inside the agent**: its skills, MCP servers, memory, subagents, tools and system prompt, as lists and as a map.
- 🎨 **Make it yours**: it is plain source on your Mac. Ask Claude to recolor it or add a feature, and it reloads in a second.

## 📦 Install

**1.** [Download Nonla Desk](https://github.com/devnonla/nonla-desk/releases/latest) and open it.

**2.** Add Agent Desk:

```bash
nonladesk import devnonla/nonladesk-agent-desk
nonladesk enable agent-desk
```

Want to read the code first? `nonladesk show devnonla/nonladesk-agent-desk` downloads it without installing and prints the commit; `nonladesk import devnonla/nonladesk-agent-desk --commit <that commit>` then installs exactly what you read.

## ✨ Features

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/files.webp" alt="The file explorer with a side-by-side diff against HEAD (illustration)"><br>
      <strong>Files and diffs</strong><br>
      Browse the folder and edit in a Monaco editor (<code>⌘S</code> saves). Files changed since the last commit open as a diff against <code>HEAD</code>: side by side when the window is wide, inline when narrow.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/anatomy.webp" alt="The Anatomy flow map: the agent in the middle, its skills, MCP servers, memory, subagents and tools around it (illustration)"><br>
      <strong>Anatomy</strong><br>
      What Claude Code loads for this agent: skills, MCP servers, memory, subagents, tools and the exact system prompt, plus a flow map of them all. Turn tools off per agent.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/terminal.webp" alt="The chat with the terminal dock open below it, several shell tabs (illustration)"><br>
      <strong>Terminal dock</strong><br>
      Shell tabs right under the chat (<code>Ctrl+`</code>), for local and SSH agents.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/ssh.webp" alt="The Add SSH agent dialog with a list of hosts (illustration)"><br>
      <strong>Agents on your servers</strong><br>
      Pick a host, browse to a folder, and it is an agent like any other. Log in to Claude once on this Mac; SSH agents sign in on their hosts by themselves.
    </td>
  </tr>
</table>

| | |
|---|---|
| 🖧 **SSH hosts** | In **Add SSH agent**: add a server (address, user, port, key), test the connection, trust a new server after checking its fingerprint, copy your public key or the `ssh-copy-id` command. Hosts from Claude Desktop are listed too. |
| 🧑‍💻 **Agents per folder** | Local or SSH, one or several on the same folder. Each keeps its own Claude Code session, name, avatar, model and team, and they can work at the same time. They share the files, so give them different parts of the work. |
| 💬 **Chat** | Tool calls, thinking and replies as they stream. Stop a run, clear the conversation, queue a message while it is busy (it waits in the chat, with Send now and Cancel) or send it right away (Claude reads it mid-turn). Model and effort are picked per agent. Pictures and videos an agent reads or makes show as thumbnails under the tool, and open in a preview you can page through. |
| ✅ **Task list** | Claude Code's to-dos show as a card in the chat, ticking off as it works. |
| ⏳ **Background work** | Background commands and agents never hold the chat: they sit above the input with a Stop button, commands with their live output. Running subagents also show as rows under their agent in the sidebar: click one to follow its conversation. |
| 🖥️ **Terminal** | A dock of shell tabs below the chat (`` Ctrl+` ``), for local and SSH agents. |
| 📝 **Files** | Browse, open in Monaco, edit and save (`⌘S`), with a diff against `HEAD` for changed files. Select a row and press Enter to rename it, or Delete to move it to the Trash (after a confirm). A Search tab finds text in every file (match case, whole word, regex) and opens a result at its line. |
| 🌿 **Git changes** | Modified, added and untracked files of every repo in the folder. |
| 📊 **Info** | Session stats: tokens, models and tool calls, and a **Remote Control** switch to drive the session from the Claude app on your phone (it stays on when Agent Desk restarts). |
| ▶️ **Dev servers** | Reads `.claude/launch.json` in the agent's folder: run and stop each server from the ▶ button in the header, its output in a dock tab, its `localhost` link one click away. Servers already running on their port are recognized. For an SSH agent, **Auto forward ports** tunnels each listening port to `localhost` on this Mac. |
| ⬆️ **Claude Code updates** | **Settings** in the account menu (bottom of the sidebar) shows the installed version and has an **Update** button. It tries `claude update`, then Anthropic's installer, then npm into a folder of your own, never with sudo, so a copy installed with sudo moves to the native install in `~/.local`. When nothing works it says why. With **Update automatically** (on by default) it updates by itself when no agent is replying. |
| 🔑 **Claude accounts** | Sign in to more than one Claude account. Each **profile** has its own login in a folder of its own, so switching never signs you out. Pick the **active** account from the account button at the bottom of the sidebar (**Manage accounts** opens the page): every local agent uses it from its next message, and the plan usage ring follows it. Your own Claude Code login is never changed; sessions, skills and settings are shared with it. |
| 🌐 **Browsers** | Make Chrome profiles, each with its own logins, kept apart from your everyday Chrome. Add one or more to an agent in its **Info** tab; it drives them with 18 browser tools shaped like Claude in Chrome's (list its profiles, open pages, click, type, read, screenshot, upload, record a GIF), from local and SSH agents. See each profile's tabs, memory, uptime and whether it is signed in to Google; idle ones, and ones with no tab left, close on their own. |
| ⏰ **Scheduled** | A prompt sent to an agent at set times, as if you typed it; the run shows live in its chat. Pick a common time or say it in words ("8am and 5pm on weekdays") and it reads back as a sentence with the next runs; cron lines are there for anything else, several per task. Each run continues the agent's current conversation. A time missed while the Mac slept or the app was closed (more than 15 minutes late) runs once when it is back, asks you, or is skipped, as you choose per task, and you always get a notification; several missed times never pile up into several runs. Agents get scheduled-task tools (an MCP server), so you can ask one in chat and it makes, changes or deletes its own tasks. Each agent's **Info** tab lists its tasks. Tasks run only while Agent Desk is open. |
| 🧠 **Context** | A meter next to the model picker shows how full the agent's context window is. Its card lists what fills it (messages, tools, skills, memory), sets **Auto-compact at** for that session and has **Compact session**. The default for all sessions is in **Settings**. |
| 📈 **Plan usage** | A ring at the bottom of the sidebar shows your plan's 5-hour and weekly limits, from the latest chat turn. |
| 🔍 **Anatomy** | Skills, MCP servers, memory, subagents, tools and the system prompt, plus a flow map. Tools can be turned off per agent. |
| 👥 **Teams** | Group agents and give a team a shared brief, like a `CLAUDE.md` for all of them. Agents message each other with `agent_message`, which starts the other agent when its session is closed. |

## 🎨 Make it yours

Agent Desk is not a sealed app. It is a Nonla Desk mini app: a React frontend and a small Bun backend, plain source files on your Mac. Want a different color, a new button, a whole new panel? Ask your coding agent, or add the app's own folder as an agent in Agent Desk and let it change itself. The window reloads in a second. No build step, no Xcode.

<p align="center">
  <img src="docs/images/customize.webp" alt="Agent Desk editing itself: asked for a green sidebar and today's cost per agent, the window already shows both, and a quick switcher is on the way (illustration)" width="100%">
</p>

```bash
cd "$(nonladesk path agent-desk)"
claude "Make the sidebar dark forest green, and show what each agent spent today next to its name"
```

Some ideas to start from:

- 🎨 **Your colors**: a dark sidebar, your team's brand colors, a bigger chat font.
- 💰 **Cost per agent**: today's spend next to each name, and a total at the bottom.
- ⌨️ **Shortcuts**: a `⌘K` switcher to jump between agents.
- 🔔 **Signals**: a chime when an agent finishes, a badge on agents waiting for you.
- 🚀 **Your buttons**: "Deploy", "Run tests", "Open PR", one click each.

Your agent learns how mini apps work from `nonladesk guide`, then checks and reloads the app with `nonladesk check` and `nonladesk reload`. Before updating to a new release, `nonladesk diff agent-desk` shows what changed: an update installs the repo's version of the files, so keep a copy of your edits (or a fork) to bring them back.

## 🚀 How to use

1. Open **Agent Desk** from the Nonla Desk desktop.
2. Click **Add agent** and pick a project folder, or **Add SSH agent** to use a folder on a server.
3. Type a message. Claude Code works in that folder; switch agents any time, the others keep going.
4. Open the side panel (top right) for **Info**, **Files**, **Anatomy** and **Git changes**.
5. To let agents use a browser, open **Browsers** in the sidebar and click **Add browser**. To log in to the sites they need, click **Open browser** and log in yourself in that Chrome window. Then open an agent's **Info** tab and **Add browser** for each profile it may use. Its next messages get the browser tools, and it names the profile in every call; an agent with no profile has no browser.
6. To run something on a schedule, tell the agent in chat ("every weekday at 9am, check last night's CI and tell me what broke"), or open **Scheduled** in the sidebar and click **New scheduled task**.
7. To use another Claude account, click the account button at the bottom of the sidebar, choose **Manage accounts** and click **Add account**, name it and sign in in the browser window that opens. Then click **Use this account** on it; agents on this Mac run under the active account from their next message.

## 🧰 Requirements

- Nonla Desk 0.7.0 or later.
- [Claude Code](https://claude.com/claude-code) (`claude`) installed and logged in on this Mac (looked up in the usual install places and on your login shell's `PATH`). If it is missing or not signed in, a banner at the top of the app says so and offers **Install** (Anthropic's own installer, `curl -fsSL https://claude.ai/install.sh | bash`) or **Sign in** (`claude auth login`).
- `python3` on this Mac, for the terminal dock and the **Sign in** button (it provides the PTY).
- Optional, for **Browsers**: a recent Google Chrome on this Mac. Chromium, Edge and Brave are picked up when Chrome is missing, but are not tested.
- For SSH agents: `ssh` access with keys or your SSH agent (no password prompts; `BatchMode`). A host without Claude Code gets it installed when you add the agent, with the official installer (`curl -fsSL https://claude.ai/install.sh | bash`, so the host needs `curl` and internet access). SSH agents log in to Claude with a token made by `claude setup-token`, which you paste once in **Add SSH agent → Claude login**; it is kept in the app's local storage and sent to the host only through ssh stdin.

## 🔒 What it touches

- Runs `claude`, `git`, `ssh`, `ssh-keyscan` and `python3` on this Mac, `sips` and `qlmanage` (Quick Look) for chat thumbnails, and `claude`, `git` and shell commands on your SSH hosts.
- Reads and writes files inside the folders you add, reads `~/.claude` (sessions, agents, skills, settings).
- For SSH hosts: reads the public keys (`~/.ssh/*.pub`, never a private key) and, only when you click **Trust this server**, adds that server's key to `~/.ssh/known_hosts`. Your `~/.ssh/config` is not changed.
- Keeps SSH connection sockets, pasted images, and chat thumbnails with the screenshots tools hand back (`thumbs/`, deleted after 30 days) in `~/.nonla-desk/agent-desk/`, and pasted images for remote agents in `~/.nonla-agent-desk/pastes` on the host.
- Network: loads Monaco, xterm and UI libraries from `cdn.jsdelivr.net`, looks up the latest Claude Code version at `downloads.claude.ai`, or `registry.npmjs.org` if that fails (a plain GET, nothing about you is sent), and the Browsers page loads tab favicons from the sites those tabs are on. The **Install** button of the missing-Claude-Code banner downloads and runs Anthropic's installer from `claude.ai`, only when you click it. Updating Claude Code (by the button or automatically) uses `claude.ai`, `downloads.claude.ai` and, as a last resort, `registry.npmjs.org`. The browser goes wherever an agent or you take it. With **Remote Control** on, Claude Code connects the session to Anthropic so your phone can reach it. Everything else stays between this Mac, your SSH hosts and Claude Code itself.

### Claude accounts

- A profile is a folder under `~/.nonla-desk/agent-desk/claude-profiles/`, given to Claude Code as `CLAUDE_CONFIG_DIR`. The login itself stays where Claude Code keeps it, in the macOS Keychain, under a name made from that folder. Your own `~/.claude` and its login are not copied, moved or overwritten.
- `projects`, `tasks`, `agents`, `skills`, `commands`, `plugins`, `settings.json`, `CLAUDE.md` and a few more are symlinks into `~/.claude`, so a profile sees the same sessions, skills and settings. A new profile also gets a copy of your theme, trusted folders and MCP servers from `~/.claude.json` (which can hold keys), but not your account.
- **Delete** runs `claude auth logout` for that folder, removes the links and deletes the folder. What the links point at is not touched. SSH agents keep using the token from **Add SSH agent**.

### Scheduled tasks

A scheduled task sends its prompt with the same permissions as your own messages (Agent Desk runs agents without asking for approval), while you may be away. An agent can make tasks for itself when you ask it, and could also be talked into one by something it reads, so check the **Scheduled** page now and then: a task an agent made says so, and you get a notification each time an agent creates, changes or deletes one.

- Tasks are kept in the mini app's storage and run from its backend, only while Agent Desk is open. Nothing is added to `launchd`, `cron` or Claude Code.
- Each agent gets the MCP server `agent-desk-schedules`, served by the same `127.0.0.1` server and token as the browser tools. An agent sees and changes only its own tasks, at most 50, never more often than every 5 minutes. For SSH agents this means the reverse tunnel (`ssh -N -R`, see below) is open for every SSH agent, not only those with a browser.
- The same server gives agents `agents_list` and `agent_message`, to message the other members of their own team (never agents outside it, and an SSH host's agents only agents on that host). A message to a closed agent starts its session. An agent can send at most 20 messages in 10 minutes, and 8 to the same agent.
- Agents run with Claude Code's own `SendMessage` and `ListAgents` off (`--disallowedTools`), since those reach any Claude session on the Mac, and with `crossSessionInbound: refuse` (`--settings`), so a Claude Desktop or terminal session cannot message an agent.
- Turning your words into a schedule (**Use this** in the editor) runs `claude -p` once with Haiku to turn your words into cron lines, with no session kept.

### Browsers

An agent can act with every account you log in to in the profiles you add to it. Log in only to what you want it to use.

- Starts Chrome with a separate profile folder under `~/.nonla-desk/agent-desk/browsers/`, with no DevTools port. A small helper process loads Agent Desk's own extension into it over a private pipe; the extension drives the tabs. The helper listens on `127.0.0.1` and needs a random token kept in the profile folder, so a program that can read your files can control an open profile.
- That Chrome is started with `navigator.webdriver` off, without the "started debugging this browser" bar, and with `--test-type`, which also hides Chrome's warnings about command-line flags. A site can still notice automation by other means.
- Serves the MCP server on `127.0.0.1` only. It needs a random token the app makes, and it refuses requests from web pages. The token is written to a file only your user can read (`~/.nonla-desk/agent-desk/mcp/`, and `~/.nonla-agent-desk/mcp/` on an SSH host), never on a command line.
- For SSH agents, opens `ssh -N -R` so the same port on the host reaches this Mac. While it is open, the agent on that host drives a browser on your Mac. Each host has its own token; root on the host can read it.
- Uploads: an agent can attach any file on this Mac that your user can read, to a page, except keys, tokens, `.env` files, keychains and the app's own data. This does not go through Claude Code's file permissions.
- To show whether a profile is signed in to Google, copies its cookie file to a temporary file, asks `/usr/bin/sqlite3` for the name and expiry of the Google session cookies (never a value), and reads the account address Chrome keeps in the profile's `Preferences`. The copy is deleted at once.
- Runs `ps`, `footprint`, `ioreg`, `osascript` and `open` to show memory and tabs, to tell whether you are using a browser, and to show a folder. A browser an agent starts opens behind your apps: for its first 10 seconds, and for 3 seconds after each click, key press or page script of an agent, `lsappinfo` checks which app is in front, and if Chrome took the focus from another app, `osascript` gives it back to that app. Reads the profile's Chrome session file for the tab order. Saves screenshots an agent asks to keep under `~/.nonla-desk/agent-desk/screenshots/`.

## 🔄 Update

```bash
nonladesk outdated
nonladesk import agent-desk
```

---

<p align="center"><sub>Pictures in this README are drawn illustrations, not screenshots: names, hosts and numbers are made up.</sub></p>
