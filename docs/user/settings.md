# Settings

The sidebar in Settings lists every section in three groups, **Threads**, **App** and
**Connections**. Click a section to open its page; some rows open a screen of their own. In a
narrow window the list is behind **Sections**.

| Group       | Sections                                                                             |
| ----------- | ------------------------------------------------------------------------------------ |
| Threads     | New threads, While running, Notifications, Commits and merging, Cleanup, Automations |
| App         | Window, Look, Shortcuts, Terminal, Writing, Diffs, Browser, Labs                     |
| Connections | Agents, Tools, Local models, Machines, Devices, Task sources, Access, Secrets        |

The search field at the top finds a section or a single setting by name. `Esc` clears an active
search. Token totals, costs and provider limits are on the separate **Usage** screen; see
[Usage](usage.md).

## Window

**Settings ▸ App ▸ Window** has:

- **Closing the window** — whether Houston stays in the tray, shown when the desktop has a
  working tray.
- **Quit shortcut** — in the desktop app, whether the quit shortcut quits directly or waits for a
  second press.
- **Ask before** — ask before unpinning, archiving or deleting a thread.
- **Language** and **Time format**.
- **Privacy mode** and **Restore device defaults**.

It links to **About** and **Diagnostics**. Project grouping and order are on the Look screen,
under **Look ▸ More**.
Notifications are under **Settings ▸ Threads ▸ Notifications**; see
[Notifications](notifications.md).

### Language

**Settings ▸ App ▸ Window ▸ Language** switches the interface between English
(default) and Português (Brasil). The change applies at once, is saved on this device and
survives a restart. **Restore device defaults** returns it to English.

In Settings, the sections, the agent screen, the Look screen and the theme gallery are
translated, as are the titles of every other screen and the whole of Usage. Settings search
matches either the translated or the English name. The thread view and timeline, the composer
and its pickers, the sidebar and workspaces, the command palette, thread and workspace context
menus, the common confirmation, project, tag, task, commit, worktree and repository dialogs,
in-app thread notifications, and the desktop host's native menu and tray are translated too. The
interface language applies to the native menu and tray after the setting is saved.

Other surfaces stay in English: parts of the remaining Settings screens; project, pull request,
issue, task and diagnostics pages; the browser, file and terminal panels; external-link context
menus; provider output and agent messages; and any string without a translation. Model names,
file paths and keyboard shortcuts are not translated. Product and developer terms (Houston,
thread, worktree, commit, pull request) are kept in English.

### Terminal

**Settings ▸ App ▸ Terminal ▸ Shell** chooses the interactive shell new terminals start.
The default follows the system login shell. Choose a shell detected on this machine, or enter
the path to an executable shell. The setting applies to terminals opened afterwards; a terminal
that is already open keeps the shell it started with. If a saved shell later disappears, new
terminals start with the default shell and the terminal shows a message naming the saved shell.

## Look

**Settings ▸ App ▸ Look** has the color scheme, theme, interface and code fonts and animations.
**More** opens the Look screen: contrast, glass opacity, chat width, sidebar thread rows, thread
details, effort display, math rendering, prompt and terminal fonts, word wrap, composer context,
project grouping and order, environment identification and, in the desktop app, the custom
frontend. Custom themes can be created, duplicated, edited, exported and
imported; VS Code theme files can be imported. See [Appearance](appearance.md).

## Writing

**Settings ▸ App ▸ Writing** has the send shortcut, **Format text as you type**, whether skills
appear in the `/` menu and **Comment button on selection**.

**Comment button on selection** (on by default) shows the floating comment button when you
select text in a response. Turn it off to make a selection ordinary: no button appears, and
Tab does not move focus to it. Commenting on a selection is then unavailable from the
selection itself; there is no other comment action to bind.

**Follow-up behavior**, for a message sent while an agent is working, is **Messages sent
mid-turn** under **Settings ▸ Threads ▸ While running**.

## Dictation

**Settings ▸ App ▸ Writing ▸ Dictation** sets how speech is transcribed (an environment or a
cloud provider with its API key; this device only, Off by default), the microphone and its test,
the dictation shortcut, speech models and their comparison by language, language and
translation, the personal and project dictionaries, silence filtering, filler-word removal,
transcript cleanup, acceleration and model unload. See [Dictation](dictation.md).

## Diffs

**Settings ▸ App ▸ Diffs** has the diff layout, whitespace, default file expansion, colors and
whether pull request links open in Houston. **Open pull requests and changes panels
proactively** opens the matching panel when an agent finishes, except in layout panes and narrow
windows.

## Shortcuts

**Settings ▸ App ▸ Shortcuts** has the desktop's **Quick composer shortcut** and opens
**Keybindings** and **SnapShots**.

**Keybindings** lists every command with its current chord, condition and source. Add, change,
reset or remove a binding; the file that stores them can be opened in your editor. See
[Keybindings](keybindings.md).

**SnapShots** enables SnapShots, records a capture shortcut, includes the captured window's text
when the platform exposes it, and chooses the capture sound, flash and animation.

## Agents

**Settings ▸ Connections ▸ Agents** lists each agent. Press its name to open it. Add and
configure providers, sign in or out, install updates, set binary paths, config
directories, environment variables and models, and set the provider health check interval below
the agents. Each provider shows its readiness and one action to resolve it. See
[Install](install.md#providers) and [Agent status](agent-status.md).

When Houston starts and finds Pi or OpenCode on the machine's `PATH` without an instance of
that agent, it does not turn the agent on. **Settings ▸ Connections ▸ Agents** shows a suggestion such as
"Pi was found on this machine. Turn it on?" with **Turn on** and **Dismiss**. Dismissing is
remembered; an agent that was configured or turned off before is not suggested again.

**Update automatically** keeps one provider's CLI current. It is off by default; **Settings ▸
Connections ▸ Agents ▸ Update provider CLIs automatically** turns it on for every provider
instead, and needs **Provider update checks** on. About every six hours Houston checks the installed version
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

**Settings ▸ Connections ▸ MCP servers, skills, rules and plugins** adds MCP servers once for
every agent, switches skills off, and shows the rules and plugins each agent gets. Secrets stay in
the secret store. See [Tools](tools.md).

## Local models

**Settings ▸ Connections ▸ Inference servers** registers the OpenAI-compatible model servers on
this machine or your network, adds their API key, and shows whether each one is ready, its models
and context windows, its load, and when it was last checked. **Find servers** searches this
machine. See [Local models](local-models.md).

## Threads

**Settings ▸ Threads ▸ New threads** has the default model, the model to use when it cannot run,
default permissions (**Access**), **Work in** (local checkout or new worktree), **Start worktrees
from**, the agent tools, submodules, the worktree location, branch naming, automatic pull, the
add-project base directory and host-folder clone layout.

**Applies to**, under the title, chooses the project and machine a page changes. The project is
offered only in sections a project can change, and is remembered while you visit the others.

**While running** has what a message sent mid-turn does, usage limits, holding sub-agents,
idle agents, memory, response streaming and restarts. **Commits and merging** has the merge
method, commit credits, writing style and models, text generation and review guides. **Cleanup**
has auto-close on merge and after inactivity and worktree cleanup, and links to **Archived
threads** and **Storage**.

**At a usage limit** set to hold keeps automatic turns on a thread that already hit a usage limit
until its reported reset; **Hold, then resume** also continues the thread. **Also hold
threads that have not hit the limit** extends the hold to every thread on a provider instance
inside a known limit window, including new sub-agents. See [Usage](usage.md).

**Hold agent messages after Stop** holds agent messages, scheduled tasks, merge-queue notes and
other automatic runs after you press Stop. They wait in the thread's queued list until you press
Resume or send a message; **Send now** starts one at once. Off by default. See
[Agent status](agent-status.md).

**New sub-agents under load** waits new sub-agent work while too many runs are active or
memory is short. **Concurrent runs** is Auto by default and picks the ceiling from installed
memory, or can be set from 1 to 32; the row shows the current value and how many runs are
active. A message you type always starts, and so does a result delivered to a parent thread.
See [Usage](usage.md) for the causes, release order and the Windows and WSL limits.

**Free an idle agent's memory after** frees an idle agent's memory after 5, 10, 30 or 60
minutes; the row shows the current value, 10 minutes by default. The next message resumes
the conversation where it stopped, which adds the provider's own resume time to that turn.
A Claude or Muse session that is still running background work, and any session with a
running subagent or a listed background task such as an OpenCode background child, stays until
that work ends or is stopped, past the chosen release time. Other background work keeps a
session for up to four hours without activity. A wake-up that Claude has scheduled for itself
counts as background work, so the session stays until the wake-up fires or Claude cancels it.
Providers that cannot resume a conversation keep their session for 30 minutes regardless.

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

**Settings ▸ App ▸ Browser** has the default profile, viewport, zoom, appearance, link target,
search engine, automatic floating preview and recording options, and opens **Browser profiles**.
Agent browser access is under **Settings ▸ Threads ▸ New threads**.

On a Linux host where AppArmor blocks the browser sandbox, the **Browser profiles** screen shows the required
`sudo houston browser setup` command with a copy button. Run it once on the host; an agent
cannot run it because it needs sudo. The notice leaves after the host stops blocking the
sandbox.

## Devices

**Settings ▸ Connections ▸ Devices** has device sources and device hub settings; whether agents
may use devices is under **Settings ▸ Threads ▸ New threads**. Platform support
limits are named on the page. SSH device hosts currently need macOS or Linux; to use devices
on a Windows machine, run Houston there and connect to its environment.

## Automations

**Settings ▸ Threads ▸ Automations** lists scheduled tasks with their switches and opens a screen
with two sections. **Scheduled tasks** holds prompts that run on a schedule or a webhook, with
their project, provider, model, next run and delivery history; see
[Tasks](tasks.md#scheduled-tasks). **Workflows** holds the workflow switches and the approved
workflow files; see [Workflows](workflows.md#turn-workflows-on).

## Projects

Pick a project at the top of Settings, then open **Settings ▸ Threads ▸ Project details**:
project overview (name, pin, archive, checkouts), project actions, merge queue settings and merge
history. See [Merge queue](pull-requests.md#merge-queue).

## Source control

**Settings ▸ Connections ▸ Source control and issue trackers** has accounts and tokens for each
host and issue trackers (connect Linear with an API key and Notion with an integration token,
then bind each project to a team or data source and map its properties). Repository conventions,
generated change description and pull request text, review guides (beta) and the default merge
method are under **Settings ▸ Threads ▸ Commits and merging**.

**Settings ▸ Threads ▸ New threads ▸ Automatically pull** (`defaultAutoPull` in
`settings.json`) keeps a project's default branch current while its checkout has no local
changes or commits. It is off by default. The scope picker at the top of the page chooses
whether the switch applies to every project or only to one; a project's own value overrides the
default.

## Worktrees

**Settings ▸ Threads ▸ New threads** has the worktree location (an absolute folder; empty uses
Houston's data folder), whether new worktrees start from the remote, submodule handling and
branch naming. Cleanup of worktrees created by Houston is under **Settings ▸ Threads ▸
Cleanup**.

## Machines

**Settings ▸ Connections ▸ Machines** lists the machines Houston can run work on. Add an
environment with a remote link and pairing code, or over SSH, choose how work is balanced across
environments, share pull requests between trusted environments, and forward ports. See
[Environments and task sources](connections.md).

## Task sources

**Settings ▸ Connections ▸ Task sources** has Slack intake, the Houston 1 import of Notion page
links as issue-backed tasks, and a pointer to issue-backed tasks on the Issues page.

## Access

**Settings ▸ Connections ▸ Access** has this machine's version, endpoint and network access;
Tailscale HTTPS; the WSL backend on Windows; pairing a device and the list of authorized clients.
Access is granted per client and can be revoked.

## Secrets

**Settings ▸ Connections ▸ Secrets** has secret providers, currently 1Password, used as the source
of a provider credential. A stored credential is never shown again. Source control,
issue-tracker and Slack tokens are set on their own screens.

## Storage and upkeep

**Continue threads after restarts**, **Computer while agents work** and **Background activity**
are under **Settings ▸ Threads ▸ While running**. **Settings ▸ Threads ▸ Cleanup ▸ Storage** has
**Delete now**, database storage, browser artifacts and rotated logs, and **Coming from Houston
1**. See [Updating Houston](updating.md#coming-from-houston-1).

**Computer while agents work** (**Settings ▸ Threads ▸ While running**, **Stays awake** by
default) stops the computer from sleeping while at least one agent run is active and lets it sleep
about a minute after the last one ends. **Can sleep** releases the hold at once. It works on Linux
(through `systemd-inhibit`) and Windows; on other platforms it does nothing. Closing a laptop lid
still sleeps the machine.

**Database** (**Settings ▸ Threads ▸ Cleanup ▸ Storage**) appears when a database holds at least
64 MiB of space freed by history cleanup. **Reclaim now** returns it to disk while Houston and
its agent runs keep working, for up to two minutes per click; click again if space is left. It
needs free disk space next to the database for the write-ahead log and refuses, naming the amount
needed and what is free, when there is not enough. A database created before automatic shrinking
can only be shrunk while Houston is stopped; the page then shows the `houston doctor` command to
run.

**Settings ▸ App ▸ Window ▸ Diagnostics** includes **OpenTelemetry export**, which sends traces,
metrics and logs to an OTLP receiver you choose, to Datadog, or to a Datadog Agent on this
machine. See [Exporting diagnostics yourself](privacy.md#exporting-diagnostics-yourself).

## Labs

**Settings ▸ App ▸ Labs** has linked environments (beta), Simlock device hosts (alpha), and optional composer features that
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

**Settings ▸ App ▸ Window ▸ About** has the version, update check, install, release notes and open
source licenses. See [Updating Houston](updating.md).

## Archived threads

**Settings ▸ Threads ▸ Cleanup ▸ Archived threads** lists archived threads, with restore and
delete.
