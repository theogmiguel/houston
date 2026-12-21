# Settings

Settings is organized in groups. Every page has its own search terms; the search field in
the settings sidebar finds a page, a section or a single setting by name.

| Group       | Pages                                                                           |
| ----------- | ------------------------------------------------------------------------------- |
| —           | General, Appearance, Chat, Voice, Diffs & pull requests, Keybindings, SnapShots |
| Agents      | Providers, Tools, Inference, Usage, Threads, Browser, Devices, Automations      |
| Code        | Projects, Source control, Worktrees                                             |
| Connections | Environments, Task sources, Sharing & access, Secrets                           |
| —           | Maintenance, Labs, About, Archive                                               |

Search Settings by feature or setting name. `Esc` clears an active search.

## General

- **Sidebar** — group matching repositories across environments, and order projects.
- **Notifications** — thread notifications with a style (notifications, sound, both or
  off), in-app notifications, and a notice when a thread waits for you.
- **Confirmations** — ask before unpinning, archiving or deleting a thread, and, in the
  desktop app, whether the quit shortcut quits directly or waits for a second press.
- **Background** — **Keep in tray**, shown when the desktop has a working tray.
- **Display** — interface language and timestamp format.

### Language

**Settings → General → Display → Language** switches the interface between English
(default) and Português (Brasil). The change applies at once, is saved on this device and
survives a restart. Restoring the default settings returns it to English.

Settings is translated throughout: its sidebar, page titles and descriptions, the
breadcrumb, and settings search, where a query matches either the translated or the
English name. Most settings rows follow, including the General, Appearance, Chat, Diffs
and Labs pages and the rows those pages share with other pages. The thread view and
timeline, the composer and its pickers, the sidebar and workspaces, the command palette,
thread and workspace context menus, the common confirmation, project, tag, task, commit,
worktree and repository dialogs, in-app thread notifications, and the desktop host's
native menu and tray are translated too. The interface language applies to the native
menu and tray after the setting is saved.

Other surfaces stay in English: project, pull request, issue, task, usage, provider and
diagnostics pages; the browser, file and terminal panels; external-link context menus;
catalogues, provider output and agent messages; and any string without a translation.
Values inside controls, model names, file paths and keyboard shortcuts are not
translated. Product and developer terms (Houston, thread, worktree, commit, pull
request) are kept in English.

### Terminal

**Settings → General → Terminal → Shell** chooses the interactive shell new terminals start.
The default follows the system login shell. Choose a shell detected on this machine, or enter
the path to an executable shell. The setting applies to terminals opened afterwards; a terminal
that is already open keeps the shell it started with. If a saved shell later disappears, new
terminals start with the default shell and the terminal shows a message naming the saved shell.

## Appearance

Colors and themes, light/dark/system mode, contrast, glass opacity, animations,
environment identification, chat width, effort display, math rendering and composer
context. **Typography** sets interface, prompt, code and terminal fonts, their sizes, word
wrap and separate fonts. Custom themes can be created, duplicated, edited, exported and
imported; VS Code theme files can be imported. See [Appearance](appearance.md).

## Chat

The rich-text composer, the send shortcut, whether skills appear in the `/` menu, and
**Follow-up behavior** for a message sent while an agent is working.

**Comment button on selection** (on by default) shows the floating comment button when you
select text in a response. Turn it off to make a selection ordinary: no button appears, and
Tab does not move focus to it. Commenting on a selection is then unavailable from the
selection itself; there is no other comment action to bind.

## Voice

How speech is transcribed (an environment or a cloud provider with its API key; this device only, Off by
default), the microphone and its test,
the dictation shortcut, speech models and their comparison by language, language and
translation, the personal and project dictionaries, silence filtering, filler-word removal,
transcript cleanup, acceleration and model unload. See [Dictation](dictation.md).

## Diffs & pull requests

Diff layout, whitespace, default file expansion and colors. **Open pull requests and
changes panels proactively** opens the matching panel when an agent finishes, except in layout
panes and narrow windows.

## Keybindings

Every command with its current chord, condition and source. Add, change, reset or remove a
binding; the file that stores them can be opened in your editor. The desktop's **Quick
composer** global shortcut is here too. See [Keybindings](keybindings.md).

## SnapShots

Enable SnapShots, record a capture shortcut, include the captured window's text when the
platform exposes it, and choose the capture sound, flash and animation.

## Providers

Add and configure providers, sign in or out, install updates, set binary paths, config
directories, environment variables and models, and set the provider health check interval.
Each provider shows its readiness and one action to resolve it. See
[Install](install.md#providers) and [Agent status](agent-status.md).

Each instance shows the account behind it: its email, plan and organization when the provider
records them in that instance's own local files, or **Account unknown** when it stores no
readable account. The email stays hidden until you reveal it, and the model picker shows it
redacted as well, so sharing your screen does not expose it; the plan and organization stay
visible. Houston reads the account only on this machine, and the id it compares is an opaque
digest - never the provider's raw account ids.

When Houston starts and finds Pi or OpenCode on the machine's `PATH` without an instance of
that agent, it does not turn the agent on. **Settings → Providers** shows a suggestion such as
"Pi was found on this machine. Turn it on?" with **Turn on** and **Dismiss**. Dismissing is
remembered; an agent that was configured or turned off before is not suggested again.

**Update automatically** keeps one provider's CLI current. It is off by default; **Settings →
Maintenance → Update provider CLIs automatically** turns it on for every provider instead, and
needs **Provider update checks** on. About every six hours Houston checks the installed version
and, when a newer one exists, runs the CLI's own updater or the package manager that installed
it. It waits while any run uses that provider (including one waiting for your answer), tries
again five minutes later, and never interrupts a turn. While any update of a provider's CLI
installs, automatic or from a provider's **Update** button, a message you send to that provider and any
scheduled or agent-started run wait in the queued list as "Waiting for the provider update"
and start within seconds of the install ending; **Send now** starts one at once. If a manual
update is already running, the automatic one waits and checks again five minutes later. The row shows when Houston last checked
and what it did; a failed update shows the command, its exit code and the end of its error
output. A provider Houston has no safe update command for, such as one installed by a tool
Houston cannot identify, shows `auto-update unsupported: <provider> (<reason>)` and its switch
stays off. See [Privacy](privacy.md#what-leaves-the-machine).

An instance can be marked **Runs local models** when every model it can select runs on
hardware you control, such as Ollama, LM Studio, llama.cpp, vLLM or SGLang. Local
instances lead the provider picker and the model list, and background writing such as
thread titles and commit messages prefers them.

Claude has two switches, both on by default:

- **Claude in Chrome** lets a thread's Claude use the Claude in Chrome extension to read
  and drive your Chrome tabs. The extension and a Chromium browser are required.
- **Artifacts** lets Claude publish pages as private Artifacts on claude.ai. The page's
  content is sent to your Claude account, and the account must have Artifacts.

## Tools

Add MCP servers once for every agent, switch skills off, and see the rules and plugins each
agent gets. Secrets stay in the secret store. See [Tools](tools.md).

## Inference

Register the OpenAI-compatible model servers on this machine or your network, add their API key,
and see whether each one is ready, its models and context windows, its load, and when it was last
checked. **Find servers** searches this machine. See [Local models](local-models.md).

## Usage

Token totals, API-equivalent costs and provider limits for the threads Houston runs. See
[Usage](usage.md).

## Threads

Default model, fallback model, default permissions, where new threads start (local checkout
or new worktree), hold presets, resume and hold behavior at usage limits, auto-close on
merge and after inactivity, the add-project base directory, host-folder clone layout, text
generation model and instructions, text generation fallback, and response streaming.

**Hold until limits reset** holds automatic turns on a thread that already hit a usage limit
until its reported reset; **Resume after usage limits** then continues the thread. **Also hold
threads that have not hit the limit** extends the hold to every thread on a provider instance
inside a known limit window, including new sub-agents. See [Usage](usage.md).

**Hold agent messages after Stop** holds agent messages, scheduled tasks, merge-queue notes and
other automatic runs after you press Stop. They wait in the thread's queued list until you press
Resume or send a message; **Send now** starts one at once. Off by default. See
[Agent status](agent-status.md).

**Hold new sub-agents under load** waits new sub-agent work while too many runs are active or
memory is short. **Concurrent runs** is Auto by default and picks the ceiling from installed
memory, or can be set from 1 to 32; the row shows the current value and how many runs are
active. A message you type always starts, and so does a result delivered to a parent thread.
See [Usage](usage.md) for the causes, release order and the Windows and WSL limits.

**Release idle agent sessions after** frees an idle agent's memory after 5, 10, 30 or 60
minutes; the row shows the current value, 10 minutes by default. The next message resumes
the conversation where it stopped, which adds the provider's own resume time to that turn.
A Claude or Muse session that is still running background work stays until that work ends
or is stopped, past the chosen release time; other providers keep it for up to four hours
without activity. Providers that cannot resume a conversation keep their session for 30
minutes regardless.

**Agent memory limit** bounds each agent's own scope on top of the shared agents bound:
**Auto** (the default) is 8 GiB, a number sets 1 to 1024 GiB, and **Off** removes the
per-agent bound. An agent that reaches it is stopped while other agents and the server
keep working. The row shows the value that applies and, when the host cannot enforce it,
why not. A change applies to the next launch. See [Usage](usage.md#agent-memory-limits).

**Stop agents under memory pressure** stops an eligible agent when memory
pressure stays high, preferring one that is idle. **On** runs it and **Off** (the default)
disables it; the row shows the current value and, when the system cannot report pressure,
why not. It ships off until a measurement shows it stops only under synthetic overcommit.
See [Usage](usage.md#agent-memory-limits).

**Add project base directory** is the folder the Add folder browser searches after the
parents of registered projects. Empty means your home folder.

**Text generation fallback** chooses where background writing goes when its model cannot
run. **Any provider** (the default) tries an instance marked as running local models first,
then the other providers. **Local models only** never sends it to a cloud instance, even before
any instance is marked as running local models; it fails instead. **Don't fall back** keeps the
chosen model and tries nothing else. The current value is shown in the
picker.

## Browser

Browser profiles, default viewport, zoom, appearance, link target, search engine, agent
browser access, automatic floating preview, and recording options.

On a Linux host where AppArmor blocks the browser sandbox, this page shows the required
`sudo houston browser setup` command with a copy button. Run it once on the host; an agent
cannot run it because it needs sudo. The notice leaves after the host stops blocking the
sandbox.

## Devices

Device sources, whether agents may use devices, and device hub settings. Platform support
limits are named on the page. SSH device hosts currently need macOS or Linux; to use devices
on a Windows machine, run Houston there and connect to its environment.

## Automations

Two sections. **Scheduled tasks** holds prompts that run on a schedule or a webhook, with their
project, provider, model, next run and delivery history; see [Tasks](tasks.md#scheduled-tasks).
**Workflows** holds the workflow switches and the approved workflow files; see
[Workflows](workflows.md#turn-workflows-on). The earlier Scheduled tasks and Workflows addresses
open this page.

## Projects

Project list, project overview (name, pin, archive, checkouts), project actions, merge queue
settings and merge history. See [Merge queue](pull-requests.md#merge-queue).

## Source control

Accounts and tokens for each host, issue trackers (connect Linear with an API key and Notion
with an integration token, then bind each project to a team or data source and map its
properties), repository conventions, generated change description and pull request text,
review guides (beta), automatic pull and the default merge method.

**Settings ▸ Source control ▸ Pull requests ▸ Automatically pull** (`defaultAutoPull` in
`settings.json`) keeps a project's default branch current while its checkout has no local
changes or commits. It is off by default. The scope picker at the top of the page chooses
whether the switch applies to every project or only to one; a project's own value overrides the
default.

## Worktrees

Worktree location (an absolute folder; empty uses Houston's data folder), whether new
worktrees start from the remote, submodule handling, branch
naming, and cleanup of worktrees created by Houston.

## Environments

The machines Houston can run work on. Add an environment with a remote link and pairing
code, or over SSH, choose how work is balanced across environments, and share pull requests
between trusted environments. See [Environments and task sources](connections.md).

## Task sources

Slack intake, the Houston 1 import of Notion page links as issue-backed tasks, and a pointer
to issue-backed tasks on the Issues page.

## Sharing & access

This machine's version, endpoint and network access; Tailscale HTTPS; the WSL backend on
Windows; pairing a device and the list of authorized clients. Access is granted per client
and can be revoked.

## Secrets

Secret providers, currently 1Password, used as the source of a provider credential. A
stored credential is never shown again. Source control, issue-tracker and Slack tokens are set
on their own pages.

## Maintenance

Provider update checks, automatic provider CLI updates, continuing threads after a restart, keeping the computer awake while
agents work, background activity, database storage, browser artifacts and rotated logs, diagnostics, and **Coming from Houston 1**. See
[Updating Houston](updating.md#coming-from-houston-1).

**Keep awake while agents work** (Settings → Maintenance, on by default) stops the computer from
sleeping while at least one agent run is active and lets it sleep about a minute after the last
one ends. Turning it off releases the hold at once. It works on Linux (through `systemd-inhibit`)
and Windows; on other platforms it does nothing. Closing a laptop lid still sleeps the machine.

**Database** (Settings → Maintenance → Storage) appears when a database holds at least 64 MiB of
space freed by history cleanup. **Reclaim now** returns it to disk while Houston and its agent
runs keep working, for up to two minutes per click; click again if space is left. It needs free
disk space next to the database for the write-ahead log and refuses, naming the amount needed
and what is free, when there is not enough. A database created before automatic shrinking can
only be shrunk while Houston is stopped; the page then shows the `houston doctor` command to run.

Diagnostics includes **OpenTelemetry export**, which sends traces, metrics and logs to an OTLP
receiver you choose, to Datadog, or to a Datadog Agent on this machine. See
[Exporting diagnostics yourself](privacy.md#exporting-diagnostics-yourself).

## Labs

Linked environments (beta), Simlock device hosts (alpha), and optional composer features that
are off by default: plan mode and the context window indicator.

**Tool calls in chat** controls how much of the agent's work a thread shows. It applies to this
device only.

| Value               | Shows                                                                    |
| ------------------- | ------------------------------------------------------------------------ |
| **Show all**        | Every command, file edit and search. This is the default.                |
| **Hide successful** | Calls that are running or failed. Completed calls are hidden.            |
| **Hide all**        | Only failed calls. Running and completed calls are hidden.               |
| **Zen**             | Your messages and the agent's final answer for each turn, plus failures. |

In every value, approval requests, questions to you and errors stay visible, and a working
indicator shows while the agent runs. Hidden calls are not deleted: choosing **Show all** restores
them. While Find is open, **Zen** shows the agent's in-between messages so matches can be found.

**Suggest next prompt** shows a predicted next message in the empty composer after a Claude or
Codex turn completes. Press `Tab` to fill it in, then edit or send it, or press `Escape` to
dismiss it. Each suggestion is one extra request that reuses the turn's prompt cache, so it uses
a little of your plan's usage. Claude skips suggestions on the first turn of a thread and near
usage limits. Codex needs version 0.165 or later. Threads started by another agent never
request suggestions. Codex follows a change to the setting at once; open Claude threads follow
it after they restart. Suggestions appear on devices with a mouse or trackpad.

## About

Version, update check, install, release notes and open source licenses. See
[Updating Houston](updating.md).

## Archive

Archived threads, with restore and delete.
