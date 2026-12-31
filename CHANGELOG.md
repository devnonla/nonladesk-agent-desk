# Changelog

## [1.24.0] - 2026-12-31

- **Pictures and videos show as thumbnails in the chat**, under the tool that touched them, even when its row is folded; the tooltip says whether the agent **read** it (Read), **created** it (Write, or a command or script that wrote a picture or video while it ran, such as ffmpeg or a Python plot), or got it back from a tool (a browser screenshot). Transparent pictures sit on a checkerboard, in the thumbnails and in the preview, whose Light / Dark / None switch is shared with the file viewer. A click opens a **preview**: the picture big, with ← → (or the side buttons, or the strip of small thumbnails below) to go through the other pictures and videos of the same row, its number (3 / 9), Open, Show in Finder, and Esc to close; the next and previous pictures are loaded ahead. A video shows its frame and Play opens it in its app. The +N tile opens the preview at the first hidden one. Two rows of one file (Created, then Read) no longer leave the second one without its thumbnail. A file deleted since (a /tmp screenshot) keeps its tile with its name and a **Deleted** tag; the preview skips it. A file a tool is still writing gets its thumbnail when it is done. Thumbnails are 240 px, made with sips and Quick Look and kept for 30 days in `~/.nonla-desk/agent-desk/thumbs`, with the screenshots, so a chat shows them after a restart too. SSH agents show the pictures they read or wrote; files their commands made are not looked up on the host.
- **Agents can message each other even when the other one is closed.** Every agent gets two new tools on Agent Desk's own MCP server: `agents_list` (the other agents, their team and whether each is working, idle or closed) and `agent_message` (send one a message by name). Claude Code's SendMessage only reaches a session whose process is running, and Agent Desk closes an idle one after 5 minutes, so a message to a teammate that had been idle for a while went nowhere. `agent_message` starts the other agent's session when it is closed and the message arrives in its current conversation; a busy agent reads it during its turn. Both chats show it as a message card, the receiver is told to answer the same way, and a toast says who messaged whom. Team members are told to use it in their team prompt.
- **Agents message only their own team.** `agents_list` shows only the members of the agent's team and `agent_message` refuses anyone else; an agent with no team messages no one. Teams are read at each call, so dragging an agent into or out of a team counts at once, even for a session that is already running. An SSH host's agents can message only agents on the same host.
- Claude Code's own **SendMessage and ListAgents are off** for every agent: they reach any running Claude session on the Mac (other teams, Claude Desktop, terminals) and cannot be limited to a team. Messages the other way are refused too (`crossSessionInbound: refuse`): a Claude Desktop or terminal session cannot SendMessage into an agent.
- **Team changes reach running agents**: the team prompt (who the members are) is a start setting, so after you move an agent, rename a team or edit its brief, an idle agent whose prompt is out of date is restarted on its next message with the current members, and a busy one right after its turn. To stop two agents answering each other forever, an agent can send at most 20 messages in 10 minutes, and a pair at most 8.
- **Scheduled tasks: choose what happens to a missed time.** Up to 15 minutes late still counts as on time (the Mac waking at 08:06 runs the 08:00 task). Later than that, each task has **If a time is missed**: **Run once when back** (the default; only the latest missed time, not when the next run is under an hour away, not past 12 hours late), **Ask me**, or **Skip it**. Every missed time sends a notification, and the task card shows it with a **Run it now** button. Agents set it with `if_missed` in their scheduled-task tools. Tasks whose catch-up switch was off become "Ask me".

## [1.23.4] - 2026-12-30

- Giving an agent a browser (or taking it away) now reaches the session that is already open: its running Claude gets the browser tools at once, even while it is replying or has Remote Control on. Since 1.23.0 the open session kept running without them until it was restarted.

## [1.23.3] - 2026-12-29

- **Remote Control stays on** across a restart of Agent Desk (an update, a reload): sessions that had it on get it back a few seconds after the app starts, retrying for up to 10 minutes if the network or the session is not ready. Turning it off yourself, /clear or removing the agent forgets it.
- An agent clicking a link that opens a new tab or window (or a page calling `window.open`) no longer brings Chrome to the front: for 3 seconds after each click, key press or page script, if Chrome takes the focus from the app you are in, it goes back. Nothing changes when you are in Chrome yourself, and **Open** still brings it forward. A browser that is already open keeps the old behavior until it is stopped.

## [1.23.2] - 2026-12-29

- Scheduled tasks always continue the agent's current conversation. The "New conversation each run" option is gone, from the task editor and from the agents' scheduled-task tools, so a run never clears the chat you have open with that agent. Tasks that had it on now continue the current conversation too.

## [1.23.1] - 2026-12-29

- **Browsers stay out of your way**: an agent using a browser no longer brings Chrome to the front or takes the focus from the app you are in. Screenshots, clicks and typing happen in the window behind your apps, and a browser an agent starts opens without a window of its own (and gives the focus back if Chrome grabs it while starting). **Open** on the Browsers page still brings it forward. A browser that is already open keeps the old behavior until it is stopped.

## [1.23.0] - 2026-12-28

- **Scheduled tasks**: a new "Scheduled" page in the sidebar sends a prompt to an agent at set times, as if you typed it, so the run shows live in its chat. Making one asks two things: what the agent should do, and when. For "when", pick a common time or say it in words ("8am and 5pm on weekdays") and Claude turns it into a schedule; it reads back as a plain sentence ("Weekdays at 08:00 and 17:00") with the next runs. Cron lines are there too, under "Edit as cron", and a task can have several. The name comes from the task's first words unless you give one.
- Each task can start a new conversation every run, and can catch up once on a time missed while the Mac slept or Agent Desk was closed (up to 12 hours late; never once per missed time). A task waits while its agent is replying, and gives up after 2 hours. Every task has a run history, Run now, and an on/off switch; a notification says when a run is done or failed.
- Tasks run only while Agent Desk is open: the timer lives in the app.
- **Agents make their own scheduled tasks**: every agent has Agent Desk's scheduled-task tools (an MCP server, agent-desk-schedules), so you can tell it in chat "check the CI every weekday at 9 and tell me what broke" and it creates the task, then says when it runs next. It can list, change, pause and delete its own tasks, never another agent's. A task an agent made says so on the Scheduled page, and you get a notification whenever an agent creates, changes or deletes one. An agent cannot set a task to run more often than every 5 minutes.
- The agent's **Info** tab lists its scheduled tasks, with the next run, an on/off switch and "Add scheduled task". Click a task to edit it.

## [1.22.0] - 2026-12-28

- **A softer, lighter look**: soft off-white and light gray in light mode, warm charcoal in dark mode, softer text colors and hairline borders, with clay as the one accent (selected rows, focus rings, the "replying" dot). Popups and modals follow it.
- The sidebar is one even color, the selected agent has a soft peach tint instead of its team color, and the menu rows are a little smaller.
- The conversation is a little wider (760 px) with more space between messages; your messages are rounder, and the message box is a white card with a soft shadow.

## [1.21.0] - 2026-12-27

- **Compacted conversations** show as a quiet divider, like Claude desktop: "Conversation compacted automatically", with the tokens before and after. Click it to read the summary Claude continues from. The summary used to appear as a long message from you.
- While Claude Code is compacting, the status line says "Compacting the conversation" instead of "Thinking".
- Fixed: after a compaction, the agent's preview in the sidebar could show the start of that summary as something you said.
- **Subagents in the sidebar**: while an agent has subagents running, each one shows as a row under it. Click a row to read its conversation as it goes, with its tool calls and tokens. It is read only; Esc or the back button returns to the agent.
- Fixed: **Output** on a subagent in the background tasks panel always failed with "no shell or Monitor task with that task_id". Subagents now have **View**, which opens their conversation. Commands keep **Output**.
- **Claude Code updates itself on any machine**: the Update button (and a new automatic update) no longer stops at `claude update`'s errors. It tries `claude update`, then Anthropic's installer, then `claude install`, then npm into a folder of your own, never with sudo. A copy installed with sudo or in a folder you can't write to moves to the native install in `~/.local`. It uses the proxy and certificates of your shell and macOS, looks up the newest version from Anthropic's download server first and npm second, and when nothing works it says why (a folder owned by someone else, a blocked network, an update policy, a full disk).
- **Update automatically** in Settings (on by default): when a newer Claude Code is out and no agent is replying, Agent Desk updates it, and tries a failed version again only after 6 hours. Running agents keep their version until they restart.

## [1.20.0] - 2026-12-25

- **Several agents on one folder**: pick a folder that is already in the list in **Add agent** (or **Add SSH agent**) and you get another agent on it, with its own session, name, model and context. They can work at the same time. They share the folder's files, so two agents editing the same file can overwrite each other.
- Fixed: when two agents saved something at the same moment, such as both starting their first session, one of the changes could be lost.
- The **Chat / Terminal** switch above the conversation is gone: an agent is always the chat. The terminal dock below the chat (`` Ctrl+` ``) stays.

## [1.19.0] - 2026-12-23

- Sidebar drag and drop: the row you drag stays under the pointer, and a click with a slightly shaky hand is no longer lost. **Move to team** is gone from the right-click menu: drag the agent instead. A **No team** box appears while you drag.
- A button in an Agent Desk browser that asks to confirm no longer does nothing when **you** click it: the dialog stays for you to answer. Dialogs caused by an agent are still answered automatically, and the agent is now told.
- Adding an SSH agent on a server without Claude Code now installs it there (the official installer), like Claude desktop, instead of stopping with an error. **Test connection** can install it too.
- **SSH hosts** can be managed in **Add SSH agent**: add, edit and remove a server, choose its key, test the connection, trust a new server after checking its fingerprint, and copy the public key or `ssh-copy-id` command. A host you type and connect to is kept in the list.
- **Context card** next to the model picker, like Claude desktop: how full the context window is and what fills it, **Auto-compact at** for that session only, and **Compact session**. The plan usage ring stays at the bottom of the sidebar.
- Each Claude account has its own default avatar, also in the account menu, and the account bar at the bottom of the sidebar is more compact.
- The plan usage card keeps its own width and floats over the window, also from the narrow sidebar.
- **More models** in the model menu, like Claude desktop: Opus 5.5, Sonnet 5.5, Fable 5.1, Haiku 4.5 and older, for one agent at a time.
- **New file** in the file tree's right-click menu (on a folder, a file or the project name): type a name, press Enter, and the file opens. An existing name is never overwritten.
- **Settings page** (in the account menu) with a default **Auto-compact at** for every session, and the Claude Code section: it shows the installed Claude Code version and updates it with one click (`claude update`). When a newer version is out, a notice appears above the account: click it to update, and it shows progress or why it failed. The latest version is looked up on `registry.npmjs.org`.
- The active Claude account is now at the bottom of the sidebar, with its plan and usage ring; click it to switch account or open **Manage accounts**. The **Accounts** row at the top is gone.
- The model menu says Opus 5.6 and Sonnet 5.6. Agent Desk passes the `opus` and `sonnet` aliases to Claude Code, so it needs Claude Code 2.1.354 or later (run `claude update`); an older one still answers with 5.5.
- Fixed: a slash command such as `/model` showed Claude Code's raw tags in the chat. It now shows one line, such as "Set model to claude-opus-5-5".

## [1.18.0] - 2026-12-18

- **Claude accounts**: sign in to more than one Claude account. Open **Accounts** in the sidebar, **Add account**, then **Use this account**. Each profile keeps its own login in a folder of its own; your own login (Default) is not touched. Sessions, skills and settings are shared with it, so a session carries on under the active account.
- Agents on this Mac run under the active account from their next message (an idle process is replaced, a working one finishes its turn first). SSH agents keep their token.
- Each account card shows who is signed in, the plan, and its 5-hour and weekly usage limits; rename, sign in again and delete are in the card's menu. Sign in shows its steps in the card, with a button to reopen the sign-in page.
- The sign-in banner and the plan usage ring follow the active account.
- **Browsers**: a browser with no tab left is closed after about 30 seconds (its logins stay).
- **Browsers**: a new card layout, and each card says whether that browser is signed in to Google, and as whom, even while it is stopped.
- Fixed: the browser window flickered every time an agent took a screenshot or zoomed. Stop and reopen a browser that was already open to get this.
- Fixed: the page jumped on every click or form fill by an agent; it now scrolls only when the element is out of view.
- Fixed: a browser profile could keep running an older version of Agent Desk's extension after an update.

## [1.17.0] - 2026-12-16

- **Browsers are now added per agent**: open an agent's **Info** tab and use **Add browser** to give it one or more profiles. It sees only those (`list_browsers`) and names one with `browser_id` in every browser call.
- There is no default browser profile any more, and the **Browser** right-click menu is gone. After updating, agents have no browser until you add one.
- A banner at the top of the app says when Claude Code is missing or not signed in on this Mac, with **Install** and **Sign in** buttons. A message is no longer lost when Claude Code is not installed.
- Claude Code is also found in npm, Volta, nvm and other custom install places.
- The Browsers section of the Info tab has the Chrome logo and more room.

## [1.16.0] - 2026-12-15

- **Remote Control** switch in the **Info** tab: turn it on to control the agent's session from the Claude app on your phone (or claude.ai/code). It stays on until you turn it off or the session stops; a changed effort applies after you turn it off.
- The agent list scrolls without a permanent scrollbar: it only shows while the pointer is over the list.
- The menu above the agent list (Add agent, Add SSH agent, Browsers) has its own background and a divider, so it stands apart from the list.
- Fixed: typing Vietnamese (macOS Telex) in the message box could lose letters after switching from English. The box is no longer rewritten by React while you type, and Enter that confirms a word no longer sends the message.

## [1.15.2] - 2026-12-14

- Browsers: a profile now has one window. Agents sharing it open tabs next to each other instead of a window each, and take turns for clicks, typing and screenshots.
- Fixed: closing the last tab or window of a browser left it unusable until **Stop**.

## [1.15.1] - 2026-12-14

- Fixed: a browser could open with an extra blank window when an agent's first step was to open a page in a new tab.

## [1.15.0] - 2026-12-14

- Browsers: agents now drive Chrome through Agent Desk's own extension, loaded automatically into each profile. There is no DevTools port any more, and pages see `navigator.webdriver` as `false`.
- Browsers: one mode only. **Sign in**, **Done** and **Sign in by hand** are gone; log in right in the profile's window.
- Browsers: console messages and network requests are tracked from the first time an agent asks for them on a tab.
- Browsers: a browser left open by 1.14 is restarted the next time it is used; its logins stay.
- Browsers: Agent Desk's extension shows the app's icon.
- Fixed: clicking, typing or scrolling in a tab behind another one timed out.

## [1.14.1] - 2026-12-13

- Browsers: **Sign in** opens a profile as a normal Chrome window, not under control, so you can log in to Google and other sites that refuse a sign-in in an automated browser. Click **Done** when finished; agents then use the logins. Agents cannot open that profile in the meantime.
- Browsers: when Google has refused a sign-in, the profile shows a warning with a **Sign in by hand** button.

## [1.14.0] - 2026-12-13

- **Browsers**, a new page in the sidebar: make Chrome profiles that agents drive, each with its own logins and cookies, apart from your everyday Chrome. Each profile shows as a browser window with its tabs and favicons, memory, tab count, uptime and folder. Open, stop, rename, delete, pick its color and choose the default.
- Agents get browser tools from Agent Desk's own MCP server, `agent-desk-browser`: 17 tools with the same names and inputs as Claude in Chrome. They work in chat, in Terminal and for SSH agents (through an SSH reverse tunnel). An agent can use another profile, or none, from its right-click menu.
- Claude in Chrome is no longer used: sessions do not start with `--chrome`, and the extension is not needed.
- **Auto-close**: a browser nobody is using closes after 1, 5, 10, 15 (default), 30 or 60 minutes, or never. Logins stay in the profile.
- Agents can upload files from this Mac with no size limit. Keys, tokens, `.env` files and keychains are refused.
- Sidebar: **Search** is gone, and **New team** sits under the last team.

## [1.13.0] - 2026-12-13

- Claude in Chrome: chat and Terminal sessions start with `--chrome`, so agents can drive your Chrome through the Claude in Chrome extension. Sessions over SSH are left out, since the extension runs on this Mac.
- Anatomy: the MCP and Tools tabs list the `claude-in-chrome` server and its tools.

## [1.12.3] - 2026-12-09

- Dev servers (SSH agents): **Stop** works in one click on hosts whose `sh` is dash (Debian, Ubuntu). The whole process group is stopped again, so `nest start --watch` or `next dev` no longer starts the server back up, and **Stopping…** lasts a few seconds instead of 20.
- Task list in the chat: the task in progress shows a still, half-filled circle instead of a spinner, so a list left over from a stopped session no longer looks like it is still running.

## [1.12.2] - 2026-12-09

- File tree: right-clicking a file or folder no longer crashes the app (the Rename item used an icon that does not exist).

## [1.12.1] - 2026-12-08

- Dev servers: **Stop** now stops a server in one click, also over SSH. It stops the server's whole process group at once, so a watcher such as `next dev` or `nest start --watch` can no longer start its worker again right after the stop. A group led by a shell, ssh, tmux, a process manager or Claude is never touched.
- Dev servers: after Stop, the row shows **Stopping…** (no Run button) until the port is really free, and the list refreshes at once instead of on the next poll.
- `/clear` clears at once, like Claude Desktop: picking it from the command menu runs it (no Enter needed), the input box is left empty, a reply in progress is stopped, and no notice pops up.

## [1.12.0] - 2026-12-07

- Dev servers (SSH agents only): an **Auto forward ports** switch under the server list. While it is on, every `launch.json` port that something listens on, on the SSH host, is tunnelled to the same port on this Mac (127.0.0.1 only), and the server's `localhost` link opens it here. Tunnels start and stop on their own as servers start and stop, come back after a reload, and the setting is kept per agent.
- Dev servers: a port that cannot be forwarded says why (already used on this Mac, already forwarded from another host, the tunnel closed) and is tried again every 30 seconds. Two agents on the same host share one tunnel per port.

## [1.11.0] - 2026-12-05

- File tree: click a file or folder to select it, then press **Enter** to rename it in place, like Finder (the name is selected without its extension; Enter or clicking away saves, Esc cancels). An existing name is never overwritten, and a file with unsaved changes must be saved first.
- File tree: press **Delete** (⌫) to remove the selected file or folder, after a confirm. On this Mac it goes to the Trash (Put Back works); on an SSH host it is deleted for good, and the confirm says so.
- File tree: the right-click menu has **Rename** and **Move to Trash** / **Delete** too.

## [1.10.0] - 2026-12-05

- Dev servers: when the agent's folder has `.claude/launch.json`, a ▶ button in the agent's header opens the list of its servers. Each one shows its name and its `localhost` address (click to open the site), with Run and Stop. A server runs in its own tab of the terminal dock (Output icon to show it), through your login shell so nvm or volta are on PATH, for local and SSH agents. Its tab closes when it stops.
- Dev servers: a server already running on its port (from an earlier run, another terminal…) is shown as running and can be stopped; a port held by an app from another folder is reported and never stopped from here. A green dot on ▶ shows that one of the servers runs.
- Plan usage: the "Overage included" row is hidden, only the 5-hour and weekly limits are shown.

## [1.9.0] - 2026-12-04

- Plan usage limits: a ring next to the model picker shows how much of your plan's limits you have used; hover for the closest limit, click for every limit (5-hour, weekly) with its reset time and a link to the full usage page. The numbers come from your latest chat turn, nothing extra is fetched.
- Files dialog: a **Search** tab next to **Files** searches the text of every file in the agent's folder, with match case, whole word and regular expression. Results are grouped by file; click one to open the file at that line with the match selected. Uses ripgrep when the machine has it, plain grep otherwise, for local and SSH agents.
- Files dialog: the sidebar can be resized by dragging its edge, keeps its width when you switch tabs, and remembers it.
- Queued messages show in the chat, under the last message, tinted and labelled "Queued message", with **Send now** and **Cancel**. Typing another message while one waits adds it to the waiting one (a blank line between). Cancel puts the text (and images) back in the input box.
- Info tab: the "Copy resume command" button is gone, and labels such as "Your messages" no longer wrap.

## [1.8.1] - 2026-12-04

- Model and effort are chosen per agent: picking one for an agent no longer changes it for every other agent. Each agent keeps its choice across reloads; an agent with no choice yet uses the one you had before this version.

## [1.8.0] - 2026-12-03

- SSH agents: a chat still running on the host when Agent Desk reloads or restarts is picked up again: the agent shows as busy, the chat keeps updating, Stop works, and a new message waits for it instead of starting a second Claude on the same session.
- SSH agents: Stop and the process view no longer need `pgrep`, `pkill` or `ps` on the host (they read `/proc` on Linux), so they also work on slim servers and containers.
- Files tab: right-click a file or folder for **Open in Finder** (local agents), **Copy path** and **Copy relative path**. For an SSH agent the copied path is the one on the host.

## [1.7.1] - 2026-12-03

- Images (in the Markdown preview, the chat and the file viewer) are read again each time they are shown, so an image changed on disk shows its new version.

## [1.7.0] - 2026-12-03

- File viewer: a **Preview** button on Markdown files (`.md`, `.markdown`, `.mdx`) shows the rendered page with the devnonla-ui Markdown viewer, unsaved edits included. Click it again to go back to the editor.
- The preview renders README-style HTML (`<p align="center">`, `<img>`, `<table>`…), cleaned with GitHub's allow-list, and shows images given by a path next to the file (such as `docs/images/shot.webp`), also for SSH agents.
- The preview draws Mermaid diagrams, in Mermaid's light theme.
- devnonla-ui 0.20.7.
- A file opened from Files (or Anatomy) starts as a plain editor; one opened from Git changes starts on the diff. The Diff button still switches it.
- A Markdown file opened from Files (or Anatomy) starts on its preview; from Git changes it starts on the diff.

## [1.6.0] - 2026-12-03

- Files tab: the project folder's full path is shown above the tree.
- Files tab: files and folders that git ignores (`node_modules`, `dist`, build output…) are shown dimmed, and so is everything inside an ignored folder. Works for SSH agents too.

## [1.5.1] - 2026-12-02

- Fixed: a chat could show only the message you just sent, with its history and Claude's reply missing. When a long tool output was cut at its size limit in the middle of an emoji, the host dropped the whole session list. Every message to the UI now has such half characters repaired first.

## [1.5.0] - 2026-12-02

- **Anatomy** has list tabs next to the Flow: **Skills**, **MCP**, **Memory**, **Subagents** and **Tools**, so you no longer open nodes in the Flow to see them. Tab order: Skills, MCP, Memory, Subagents, Tools, System prompt, Flow; Anatomy opens on Skills.
- All list tabs share one look: grouped sections, a small marker in the tab's colour, the name with one muted line of description, no hover popups. Click a row to open its file.
- Skills and Subagents are grouped by where they come from. The built-in group starts collapsed when there are other skills or agents to see first.
- MCP: one row per server with its status, tool count and source; it expands to its tools. Each tool, and each whole server, has an on / off switch (the same setting as in the Flow). Tools: every built-in tool with its own switch.
- Memory is shown as a small tree: each folder once, its files under it by name (MEMORY.md and CLAUDE.md first).
- Fixed: skill, subagent and command descriptions written as YAML block text (`description: >-` or `|`, or a value wrapped onto the next lines) showed `>-` instead of the text.
- A memory, skill or agent file opens with its own folder in the tree; a CLAUDE.md outside the project (such as `~/.claude/CLAUDE.md`) opens on its own instead of listing that whole folder.
- The Filter box is gone from Anatomy.

## [1.4.3] - 2026-12-02

- Typing in the message box feels smoother: it no longer re-renders while Claude streams a reply or the files and git panels refresh, and it resizes before the frame is drawn, so a new or removed line never flickers.
- Fixed: typing several lines in the message box made the chat above jump and lose its scroll position.
- The message box no longer spell-checks or auto-corrects, so Vietnamese words are not underlined or changed.
- Fixed (SSH agents): a folder with no subfolders (an empty folder, or one with only files) could not be opened or selected when adding an SSH agent.

## [1.4.2] - 2026-12-02

- **What's running?** next to "Running a command 4m 20s": the live process tree under Claude (local, or on the SSH host), refreshed every 3s. A command that seems stuck shows what it waits on (a git hook running `tsc`, a build, a prompt). Past 90s the timer turns amber and the link says it is taking long.
- A running tool card no longer says "(no output)": it says the command is still running (Claude Code hands over a command's output only when it ends).
- Fixed: the chat could spin forever after a message that never reached Claude (SSH host unreachable, folder gone, any error while sending). It now stops and shows the error.
- Fixed: a message could wait forever, with nothing on screen, behind an old `claude` process that did not exit. Agent Desk now waits 8s, stops it, and reports it if it still hangs.
- Fixed: a turn could stay "working" after `claude` had exited when a process it started kept its output pipe open.
- Send now says what it does: Claude reads the message after its current step; a running command keeps running (Stop ends it).
- Vietnamese text in the live status no longer breaks when a stream chunk splits a character.
- Fixed (SSH agents): every reload or quit left the backend's ssh calls running as orphans. Each kept a channel on the shared connection to the host, and sshd allows only a few (MaxSessions, 10 by default): after a few reloads every new ssh call was refused or hung, and chat, files and git all froze. Agent Desk now kills its short ssh calls when its backend stops, kills ones that ignore SIGTERM, and runs at most 4 short ssh calls per host at once.
- A Claude probe (slash commands, Anatomy) that fails on a slow host is not retried for a minute, instead of starting another 30s ssh on every call.
- **Terminal** tab on the left under the message box: shows or hides the terminal panel (same as Ctrl+`). It sits on the panel's top edge and takes no room. The panel now slides up and down smoothly, and the chat stays on the latest message while it resizes.
- The scroll-to-bottom button is a small arrow icon and only shows once you are about a screen above the latest message.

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
