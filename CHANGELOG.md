# Changelog

## [1.4.1] - 2026-12-02

- Git changes shows how each repo stands against its remote: **↑N** commits not pushed, **↓N** commits on the remote not pulled, **local** for a branch with no upstream, **gone** when the upstream branch was deleted. The card border takes the badge's colour. Opening the tab and Rescan run `git fetch` first (never prompts; a repo that needs a password just stays unfetched).
- The **↓N** badge is clickable (pull) on a repo that is behind: `git pull --ff-only` (never a merge commit; conflicting local edits show git's message instead). A diverged branch (both ↑ and ↓) has no click: its ↓ says to ask the agent to merge or rebase. Push has no button: ↑N and **local** say to ask the agent to push.

## [1.4.0] - 2026-12-02

- Chat no longer waits for background commands. Each agent keeps one live `claude` process (streaming input, like Claude Desktop): a turn ends when Claude replies, even if a background command (a dev server, a background agent) is still running. When one finishes, Claude is told and looks at the result by itself.
- **Send now**: while Claude is working, Enter still queues a message, and the round arrow (or ⌘Enter, or Send now on a queued message) hands it to Claude right away; Claude reads it mid-turn.
- Stop interrupts the turn like Esc and leaves background tasks running.
- Background dock pinned on top of the input: one line with what runs in the background and for how long; open it for each task's command, its live output and a Stop button (which asks first). The agent in the sidebar gets an amber dot while background tasks run.
- A background task that ends (finished, stopped, failed) leaves one quiet line in the chat, with its exit code; click it to read back its command and output.
- Task list like Claude Code's: chat runs turn on Claude Code's task tools (TaskCreate / TaskUpdate), and the list shows as a card under the last message (the task in progress spins, done ones fade). The raw task tool calls are hidden. A list that is all done is cleared when the turn ends, as the interactive Claude Code does.
- Status line like Claude Desktop: animated dots and a few words ("5s · Thinking", "Running a command 10s"), timing the current step instead of the whole turn; one spinner only (running tool calls show a still dot).

## [1.3.0] - 2026-12-01

- Terminal dock below the chat: any number of shell tabs per agent (like VS Code), toggled with Ctrl+`, resizable by dragging its top edge. Works for SSH agents too (a login shell on the host, in the agent's folder).
- Terminals: Tokyo Night colors, colorful zsh prompt (only when the prompt is still zsh's default), and Vietnamese Telex typing: the word being typed is underlined at the cursor and sent when it ends (space, punctuation, Enter).
- No more notice about root logins running in Auto mode on SSH hosts.

## [1.2.0] - 2026-12-01

- Renamed from Claude Agents to **Agent Desk** (new id `agent-desk`), published in its own repo.
- File viewer: files changed since the last commit open as a diff against `HEAD` (side by side when wide, inline when narrow), still editable; a Diff button switches it off. Works for SSH agents too.
- Local data now lives in `~/.nonla-desk/agent-desk/`.
