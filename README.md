# Agent Desk

A Nonla Desk mini app: an agent workspace for Claude Code. Each project folder (on this Mac or on a server over SSH) becomes an agent you can chat with, with its files, git changes and terminal next to the conversation.

Not an official Anthropic product. It drives the `claude` CLI you already have installed.

## Features

- **Agents per folder**: add a local folder or a folder on an SSH host; each keeps its Claude Code session, name, avatar and team.
- **Chat**: send messages to `claude`, see tool calls, thinking and replies as they stream; stop a run, clear the conversation, queue a message while it is busy or send it right away (Claude reads it mid-turn). Claude Code's task list shows as a card in the chat. Background commands and agents never hold the chat: they show above the input with their live output and a Stop button.
- **Terminal**: interactive `claude` in an embedded terminal (local agents).
- **Terminal dock**: shell tabs below the chat (Ctrl+`), for local and SSH agents.
- **Files**: browse the folder, open files in a Monaco editor, edit and save (⌘S). Files changed since the last commit open as a diff against `HEAD`: side by side when the window is wide, inline when narrow, with a Diff button to turn it off.
- **Git changes**: modified, added and untracked files of every repo in the folder.
- **Info & Anatomy**: session stats (tokens, models, tool calls), lists of the agent's skills, MCP servers, memory, subagents and tools, the system prompt, and a flow map of them all; tools can be turned off per agent.
- **Teams**: group agents and give a team a shared brief.

## Requirements

- Nonla Desk 0.7.0 or later.
- [Claude Code](https://claude.com/claude-code) (`claude`) installed and logged in on this Mac (looked up on `PATH` and in `~/.local/bin`).
- `python3` on this Mac, for the embedded terminal (it provides the PTY).
- For SSH agents: `ssh` access with keys or your SSH agent (no password prompts; `BatchMode`), and `claude` installed on the host. SSH agents log in to Claude with a token made by `claude setup-token`, which you paste once in **Add SSH agent → Claude login**; it is kept in the app's local storage and sent to the host only through ssh stdin.

## What it touches

- Runs `claude`, `git`, `ssh` and `python3` on this Mac, and `claude`, `git` and shell commands on your SSH hosts.
- Reads and writes files inside the folders you add, reads `~/.claude` (sessions, agents, skills, settings).
- Keeps SSH connection sockets and pasted images in `~/.nonla-desk/agent-desk/`, and pasted images for remote agents in `~/.nonla-agent-desk/pastes` on the host.
- Network: loads Monaco, xterm and UI libraries from `cdn.jsdelivr.net`. Everything else stays between this Mac, your SSH hosts and Claude Code itself.

## Install

```bash
nonladesk import devnonla/nonladesk-agent-desk
nonladesk enable agent-desk
```

Update later with `nonladesk import agent-desk` (`nonladesk outdated` shows when a new version is out).

Want to read the code first? `nonladesk show devnonla/nonladesk-agent-desk` downloads it without installing and prints the commit; `nonladesk import devnonla/nonladesk-agent-desk --commit <that commit>` then installs exactly what you read.
