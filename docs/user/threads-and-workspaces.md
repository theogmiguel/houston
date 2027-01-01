# Threads and workspaces

A **project** is a folder Houston runs work in. A **thread** is a structured conversation
with one agent: a **turn** is one request and its answer, and a **run** is the provider
session that serves a thread. A **workspace** is a named layout of **columns**, each holding
**panes**, each holding **tabs**; threads of any project share a workspace.

Closing the window leaves Houston in the tray. Threads, runs and workspaces continue on the
local server, and reopening the window reconnects to them.

The server keeps each workspace's name, columns, panes, tabs, pin and hidden state, so a change
an agent makes to a workspace appears in the open window.

## Adding a project

Houston starts with **Pick a folder to work in**. Pick one of the folders found on this machine,
**Choose a folder** for another, or **Clone a repository** to clone a Git URL to a chosen machine
and location. When
Houston 1 has projects or tasks to bring, the first screen also offers to import them, which runs the import described in [Updating Houston](updating.md#coming-from-houston-1).
**No project** opens a thread with no project; a thread without a folder can be
turned into a project from its thread actions later.

To clone into `<host>/<owner>/<repo>` folders, turn on **Clone into host folders** under
**Settings ▸ Threads ▸ New threads ▸ Clone into host folders**. Clones then default to that path under the add-project base directory,
and you can still change the destination before cloning.

**Add project**, in the new-thread project picker or the command palette, offers **Open folder**,
**Clone repository** and **New project**, followed by the provider repositories Houston can
clone from. **New project** appears when the server configures a projects folder. Adding a project opens a new thread in the focused
workspace with the composer ready.

In **Add folder**, the list starts with places to start: the parent folders of existing
projects, your home folder and, on Windows, the drives. Type a folder name to search the
projects' parent folders first and then the add-project base directory; Git repositories lead
the results, and each result shows its full path so folders with the same name stay apart.
A full path pasted into the box lists that folder, with either slash on Windows. **Change base
folder** opens the setting that chooses the fallback directory.

**Enter** adds a folder that exists and never creates one. A path that does not exist offers an
explicit **Create folder … and add it** row, kept apart from the results and showing the
absolute path it would create.

An agent in a thread without **Full access** can ask to add a folder instead of being
refused. The request names the folder and why the agent needs it; approving registers that one
folder without changing the thread's access, and declining or stopping the run adds nothing.
When the folder or a new project's repository does not exist yet, the request says it will be
created.

**Project settings** in a thread's action menu
or the command palette renames a project, pins it, archives it and changes its checkouts.
Pinned projects lead the list.

Project actions are commands a project can run from a thread, such as a dev server, tests
or lint. Add them under **Settings ▸ Threads ▸ Project details ▸ Actions** or from the thread's action menu.
An action with **Stop this action when the thread settles** turned on stops its terminal and child
processes when the thread settles; an agent's own shell command is never attached to it.

## Projects that cover several repositories

A project can cover more than one git repository. A thread in the project folder works in every
repository the project covers. A **worktree** thread of such a project gets a **task folder**: one
worktree for each repository you choose, each at the same relative path it has in the project, all
on the thread's branch name. Repositories you do not choose are not in the task folder. A project
with one repository keeps the single worktree it had. Git status, diff, commit and push act on one
repository at a time.

When you start a new worktree thread, the composer's repository control replaces the base-branch
picker. It lists the project's repositories with **All** and **None**, searches once there are more
than eight, and starts with none chosen in that case; otherwise it starts with all of them. The
control also takes a base branch: each repository starts from that branch when it has one, and
otherwise from its own current branch or `HEAD`. A repository with no commit or one Houston cannot
read is disabled with the reason. Your choice is remembered for the project, and repositories that
leave the project drop out of it. Choose at least one repository to send: otherwise the message
waits with the reason. A repository with no commit is skipped when the worktree is created, and the
thread is refused when none can be checked out.

Removing the thread removes every worktree in its task folder. A file that exists only in the task
folder, at any depth, is kept, and the folder's removal is reported with the path it kept. Automatic
clean-up leaves a task folder alone while a thread in it is working, or a terminal or agent session is
open there, and reports a removal Git refuses with Git's reason. While a thread in it can still run, a file that
exists only there keeps the whole folder, repositories included. The project repositories and their
branches are left as they were.

Houston discovers repositories inside the project folder:

- the project folder itself when its `.git` is a directory, keyed `.`;
- each direct child folder that is a repository;
- one further level inside a direct child that is a plain folder, keyed `<child>/<repository>`;
- the submodules a discovered repository's `.gitmodules` lists, each as its own repository.

Names starting with `.` and `node_modules` are skipped. A folder counts as a repository only
when `.git` is a directory, so linked worktrees and submodules on disk are not discovered by
walking; submodules come from `.gitmodules` instead. Discovery reads at most 4,096 directory
entries and resolves at most 64 repositories, with at most 32 submodules from one repository.
A bound that trips keeps what was found so far and is reported with the bound, the value at it
and the repository requested.

**Tracked folders** add a repository that lives elsewhere on disk. Houston stores the absolute
folder with the project. Add, review and remove them in **Settings ▸ Threads ▸ Project details ▸
Repositories** with the project picked at the top, which also lists the repositories found in the project folder and the ignore
patterns saved with the project. A tracked folder must exist, be a git repository, lie outside
the project folder, and not already be tracked. A project tracks at most 128 folders; past that, adding one is refused with
the limit, the current count and the folder.

Both the repo's `houston.json` and the project's stored list can **ignore** repositories. Each
entry is a glob matched against a repository's path relative to the project folder and against
its folder name; `*` stays within one path segment, `**` crosses them, and `?` matches one
character. `houston.json` spells the field `ignoreRepositories`, for example:

```json
{
  "ignoreRepositories": ["legacy", "vendor/**"]
}
```

The project's own repository and tracked folders are never ignored. The same **Repositories**
section edits the patterns saved with the project; patterns from `houston.json` stay listed and
ignored.

Which agents can work in a project-folder thread depends on where its repositories are:

| The project                                                                         | Who can work in it                     | Where the agent starts                                                     |
| ----------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------- |
| Its folder is a repository that holds all the others, or it has a single repository | Every provider                         | In that repository                                                         |
| Its folder only holds repositories, side by side                                    | Every provider                         | Claude in the first repository, every other provider in the project folder |
| It also tracks a folder elsewhere on disk                                           | Claude, and Antigravity 1.6.0 or newer | Claude in the first repository, Antigravity in the project folder          |

An agent that starts in the project folder is given the list of repositories and told to read a
repository's own `AGENTS.md` or `CLAUDE.md` before changing it. In **Auto-accept edits** it edits
anything in the project folder, and Antigravity also in the tracked folders, without asking.

Antigravity treats a tracked folder like the project's own, so that folder's own hooks and MCP
servers run too. After you remove a tracked folder, a conversation that was opened with it can
still read it, but asks before editing it.

Any other provider, or an older Antigravity, refuses to start a turn in a project with a tracked
folder, and says which folders it cannot reach. An agent that delegates work sees the same reason,
both in its list of providers and when a task is refused; it can run the task in a project
without tracked folders instead.

A thread whose working directory is not itself a repository has no rewind points.

In a thread that covers several repositories, Changes groups each repository's files under its
own heading and offers a repository picker. The first view lists every repository; commits need
one repository picked. The thread details card lists the repositories, and its git actions act on
the selected one and name it in the action. A repository that cannot be read is reported with its
path and the reason, and its git actions are refused.

Several repositories share one branch name, but they are separate histories: there is no commit
across repositories. The merge queue and tasks stay single-repository and refuse a thread whose
task folder holds several repositories. A rewind restores every repository in the task folder; if
one cannot be restored, the others are still restored and the failure names the repository.

## Creating a thread

Choose **New thread** from a workspace's **+** or from the **New thread** action of an empty
workspace to start a draft in that workspace: the project picker asks which project it is for,
unless there is only one. From the command palette or with `Ctrl+N`, the draft belongs to the
project of the thread in focus, else to the most recently active project; with no project yet,
the project picker opens instead. With a chat already on screen,
a new thread opens in a new tab of that pane, and a draft's tab names its project.

A new tab is a composer: type and send, and the tab becomes the thread. The names above the
composer choose its project, in the project picker's order, with **No project** and **+** to add
one; past four projects the rest are in a search. Below it, **Open beside this thread** opens a
surface of the thread that had focus and **Open a page** opens **Pull requests**, **Issues** or
**Tasks**, both in place of the new tab. An empty workspace shows the same screen without a
thread's surfaces. Text typed in a new tab is a draft like any other.

Pick the provider and model in the composer, choose permissions, and send the first
message. A new thread starts in a local checkout or in a new worktree, according to
**Settings ▸ Threads ▸ New threads**; the composer's workspace control changes it for one
thread.

The default model, fallback model and default permissions for new threads are set in **Settings ▸
Threads ▸ New threads**. The model picker is also bound to `Ctrl+Shift+M`. It has a tab per
provider and one for the models you starred; a dot on a tab means that provider has reached a
usage limit, and the line under the search says when it resets. The **+** tab adds a provider or a
local model. Opening the model picker checks for newly released models and for the CLI update that
supports them, at most every five minutes. The check is skipped when **Provider update checks** is
turned off in **Settings ▸ Threads ▸ While running ▸ Continue threads after restarts**.

## Workspaces

The main area shows one workspace at a time: a strip of columns, each a stack of panes, each
pane a bar of tabs. A tab is a thread's chat, a surface of a thread (changes, files, a file, a
browser, a terminal, a pull request, a device), a launcher that starts a thread or opens a
surface, or the **Pull requests** or **Tasks** page. A thread's chat has one tab across all workspaces;
opening a thread that is already open focuses its tab. Settings opens
as a card above the layout, and Usage as a full window page.

A chat's tab shows a mark while its thread runs, waits for you or has failed. The end of the tab
bar shows the active chat's branch, which opens thread details, and its pull request with its
checks, which opens the pull request. They shrink to icons in a split or narrow window and when
the pane holds many tabs.

- **New workspace** (on the **Workspaces** label, also in the **View options** menu and the command
  palette) adds one at the end of the list under a numbered name, with that name selected for
  editing: `Enter` keeps it and starts a new thread there, `Escape` takes the workspace back. The
  sidebar lists them all, and at least one always exists.
- A column and its panes share the strip: **New pane to the right** and **New pane below**
  (under **Layout…** in the command palette) open a new tab in a new column or pane, a tab's
  **Split right** and **Split down** split its pane, and dragging a tab to a pane's edge does the
  same. Drag a tab between panes or onto another workspace to move it. Drag a pane's **+**
  button to place a new tab where you drop it: on a tab bar, at a pane's edge or at the
  strip's edge. Drag a changed file, a file chip or a pull request chip or badge to a pane's
  edge to open its file or pull request surface there. A source whose surface this provider or
  device cannot open does not drag. `Escape` cancels the drag.
- `Ctrl`-click (`Cmd`-click on macOS) adds or removes a tab from a selection in its pane, and
  `Shift`-click selects the tabs between. Closing, moving or dragging a selected tab acts on the
  whole selection; `Escape` clears it. Closing tabs that run terminals, one at a time or with
  **Close others**, asks once before the terminals end.
- Double-click a thread's chat tab, or choose **Rename** in its right-click menu, to edit the
  thread's title in place. `Enter` or leaving the field saves, `Escape` cancels, and a blank
  title is not saved. It is the same rename as the sidebar's, so the new title shows everywhere.
- Closing a tab closes that view only; the thread keeps its history, and an unsent draft keeps
  its text until you send it. Closing a draft with text offers **Reopen** in a notice.
  **Reopen closed tab** (its rebindable shortcut, or the command palette) brings back the most
  recent one. A workspace's last tab gives way to a launcher; closing that launcher removes the
  workspace only when it is unnamed and holds no threads.
- **Fill the window** gives the focused pane the whole window, and the same command undoes it
  (**Show every pane** in the tab's menu). It is in a tab's right-click menu when the workspace
  has more than one pane, under **Layout…** in the command palette, and on `Ctrl+Alt+F`
  (`Cmd+Option+F` on macOS), which is rebindable.
  **Column width** cycles ⅓, ½, ⅔ and full width; **Center column**, **Pull pane into the left
  column** and **Push pane out to its own column** rearrange the strip. Drag the edge between
  two columns or stacked panes to resize them, or double-click it to split their room evenly.
- The workspaces overview (`Ctrl+Alt+O`) zooms out to every workspace, each as a small live copy of
  its panes. A pane names its thread and says what it needs: a question, an approval, a failure.
  Arrow keys move between panes, `N` goes to the next that needs you, `Enter` opens it, and
  dragging moves a pane to another workspace.
- Columns always fill at least the window's width. **Settings ▸ App ▸ Look ▸ More ▸ Behavior** sets
  what happens when a new pane has no room (**When it doesn't fit**): **Shrink, then scroll**
  (the default) narrows columns to 420px before the strip scrolls, **Always shrink** keeps every
  column in view, and **Always scroll** keeps column widths and scrolls. The same block sets where
  new tabs go and where the terminal and the side pane open for a thread.
- A workspace holds at most 24 columns, 12 panes per column, 50 tabs per pane and 200 tabs in
  all, and a name is at most 120 characters. A change that would pass a limit is refused with a
  message naming the limit.

The focused pane receives the thread shortcuts; other panes bind none. Click a pane before using
a thread shortcut. The layout shortcuts are listed in [Keybindings](keybindings.md#layout).

A link of the form `/grid/<id>` from an earlier version opens the workspace that carries the
same id.

## The sidebar

The sidebar opens with search and icon buttons for **New thread** and **View options**, then
one group per layout workspace, in workspace order. A group lists the threads whose chat is
open in that workspace, whichever project they belong to. A thread whose chat is not placed in
any workspace is listed under the first one. Clicking a group label shows that workspace in the
main area, and **Enter** or **Space** on the focused label does the same. Its chevron collapses
and expands the group, which keeps its state; a search opens every group it matches in. The
**…** button beside the label, or a right-click, opens the workspace's actions. **New thread**
opens the project picker: the projects scroll and filter as you type, and **Add project…** and
**No project** stay under the list. A search that matches no project selects **Add project…**.

The **Workspaces** header carries the filter (**Filter by project**, or **Filter by machine or
project** when several machines are connected), the **Hidden workspaces** menu and
**New workspace**.
**View options** sorts threads (**Workspace order**, **Last activity** or **Created**), opens
**Customize rows…** and holds **New workspace**. A workspace's menu offers
**New thread**, **Rename workspace** (`F2`), **Workspace icon…**, **Pin workspace** / **Unpin workspace**,
**Move workspace up** / **Move workspace down**, **Hide workspace** and **Delete workspace**.
You can also drag a workspace heading to reorder it, or run **Move workspace up** and **Move
workspace down** from **Layout…** in the command palette; [Keybindings](keybindings.md#layout)
lists their shortcut.
Pinned workspaces come first. Hiding removes a workspace from the sidebar only; the workspace
switcher still lists it, and **Hidden workspaces** restores it. Deleting a workspace deletes its
active threads after confirmation; its **Closed** and **Archived** threads stay intact, and
reopening or unarchiving one restores the workspace with its name and icon (dragging a **Closed**
thread onto another workspace moves it there instead). The last workspace cannot be
deleted: the sidebar says so in a message. Names are limited in length; a longer name is
refused with a message naming the limit.

In a phone-width browser the sidebar is the home page: the same workspace groups without the
rail's header and footer, a top bar with search and new thread, and a bottom tab bar for
**Threads**, **Pull requests**, **Usage** and **Settings**. A thread opens alone with a back
control that returns to the list.

**Workspace icon…** gives a workspace a Lucide icon,
an emoji or a one- or two-letter monogram, shown before its name. Search finds any Lucide icon,
and **Remove icon** takes it away. Agents can set or remove the icon with
`houston_workspace_update` when you ask them to. A collapsed group shows how many threads
it holds on its right, with an amber dot when any of them waits for you, failed or came back; an open one
shows nothing there. Hovering or focusing a heading shows its actions, including **New
thread** (the **+** button), in place of the count. A collapsed group still lists the thread
that is open. On a narrow sidebar a thread's branch name shortens first, and the running
sub-agent count is the first item to drop from the line.

**Show Needs you** in the rail's **View options** pins one section above the groups with the
threads waiting on you from every workspace: input and approval requests first, then failures
and threads that came back. Those threads leave their groups while the rail is not searching. The setting is off by default
on desktop and on by default in a phone-width browser; a saved choice wins on either. The
section is hidden when nothing is waiting.

**Customize rows…** (or **Settings ▸ App ▸ Look ▸ More ▸ Thread rows ▸ Customize**) chooses what
each thread card shows and on which line. Drag items between the **Top**, **Middle** and
**Bottom** lines, or into **Hidden**; with the keyboard, use the arrow keys or an item's **Move
to** menu. An item's menu switches its form, such as a title on one line, a compact branch, or a
project name that shows only when projects differ. **Spacer** pushes the items after it to the end
of the line. The preview uses the real card; **Row height** keeps every card the same height or
lets each fit its thread. The time cell carries the hover actions and follows the time, and a
thread with a draft keeps its draft mark on the bottom line. **Reset** restores the default
layout. The title cannot be hidden.

Click a row's body to open its answer block under the row; the title still opens the thread.
A question shows one button per option and **Reply…** for free text, an approval shows the
command with **Approve** and **Deny**, and a failed run shows why it failed with **Retry**.
Only one block is open at a time. Answering a sub-agent's request in its parent's row answers
the sub-agent. Text from agents is shown as plain text.

**Filter by project** in the rail header limits the groups, the shelves, search and the
older Closed threads Houston loads to the projects you pick. Click a project to choose only
that one, `Shift`-click to add or remove others, and choose it again to clear the filter.
The filter persists across restarts.

With more than one machine connected, the filter menu opens with a **Machine** section above
**Project**. Choose **All machines** (the default), **This computer** or another machine by its
name to hide every thread, rollup and project from the others; a workspace stays listed with
only its threads on that machine. The project list narrows to that machine, and projects you had
chosen that have none there are cleared. The rail header's filter button shows a dot and reads
**Filter: <machine>** while a machine is chosen. Opening a thread on a machine the filter hides
clears the filter, and a machine that disconnects falls back to **All machines**. With one
machine connected the menu has no Machine section.

### Search

Search filters workspaces and threads by title, branch and pull request number, and
also lists threads whose messages match under **In messages**, with the matching snippet.
It covers **On hold** and **Closed** threads, which expand while a search runs. `Down` and
`Up` move the highlighted result, `Enter` opens it, and `Escape` clears the search. A
message match opens its thread with Find on the matched text. With no match the rail says
**No threads found**.

Message search finds every word you type, in any order. Put words in double quotes to match
that exact wording: `"fix sidebar"` finds only messages that contain `fix sidebar` as written,
ignoring case, and the match is highlighted as one run. A quoted phrase can sit beside plain
words (`lag "fix sidebar"`), and each phrase must match. Whitespace inside a phrase is one
space, so a phrase does not match across a line break. A phrase shorter than three
characters is not searched alone and only narrows the results of a longer word or phrase. A
quote without a partner is an ordinary character. Titles, branches and pull requests ignore
the quotes.

### Rows

A thread row starts with its title, on up to two lines. The muted line under it holds:

- the project's name, when the group lists threads from more than one project;
- the linked pull request: its glyph carries the state colour, and a mark beside the number
  says when its checks fail;
- the branch, with an icon that says whether the thread uses a worktree or the project's local
  checkout;
- running subagents and an unsent draft with **Discard**;
- at the end, how long ago the thread was active, or its status: **Approval**, **Input**,
  **Request**, **Needs you**, **Failed**, **Limited**, **Goal**, **Waiting**, **Ready** or
  **Back** (which has a dismiss control). A running thread shows a spinner and for how long. An
  **On hold** row shows an alarm clock and when it wakes; a **Closed** row shows how long ago it
  closed. On hover or focus this gives way to the row's actions.

**Customize rows…** adds tags, the machine, running terminals, linked issues and the provider
mark, and moves any item to another line. Rows you already customized keep your arrangement.

When the items on a line do not fit, tags and the subagent count drop first, then whole items
from the end, behind a **+N** counter; hovering it lists what is hidden. The pull request
always stays.

Hovering a row opens a card with the project, the machine when there are several, the
checkout and branch (with a warning when the checkout is on a different branch than the
thread's), the provider and model, the providers the thread was handed off between, running
terminal processes, the last error or usage limit, and linked pull requests.

In the desktop app, the first nine rows show their `Ctrl+1` … `Ctrl+9` jump label while the
modifier is held.
**Hold** is hidden for a thread that cannot be held.

### Selecting and navigating

`Up`, `Down`, `Home` and `End` move between rows, and `Left` and `Right` collapse or expand
a group, or move to its parent or first child. `Enter` or `Space` opens the focused row; `Shift`- or `Ctrl`-click selects
several. Opening a thread clears the selection and scrolls its row into view.
Double-click a thread's title, or press `F2`, to rename it; `Enter` or leaving the field
saves, `Escape` cancels, and an empty title is refused with a message. If the server
refuses the name, its message is shown.

Right-click a selected row to act on the whole selection: **Close**, **Hold**,
**Regenerate titles**, **Mark unread** or **Delete**, each with the count. **Delete**
asks for confirmation.

### Dragging

- Drag a row onto a chat composer to attach that thread as context.
- Drag a thread row from the command palette, or a thread chip in a message or composer, onto
  a pane to open its chat there, or onto a composer to attach it. The palette closes when the
  drag starts.
- Drag a thread row onto another workspace group to move its chat tab to that workspace,
  where it opens in a column of its own. Under **Workspace order**, the group opens a gap at
  the slot under the pointer, and the thread takes that place among the group's rows. Drag a
  workspace heading to reorder workspaces.
- Under **Workspace order**, drag a row up or down inside its own group to give it a new place.
  The other rows slide to make room. Release the row on no group, or press `Escape`, to leave it
  where it was. The order is kept after a restart.
- Drag a **Closed** or **On hold** row into the rail to reopen or wake it in its workspace.
- Drop files from a file manager onto a row to add them to that thread's draft; they go
  out with its next message. Files over an environment's limit, or beyond the attachment
  cap, are refused with a message naming the limit.
- Press **Close**, **Reopen thread** or **Wake thread now** on one row and sweep across the
  same button on other rows to apply it to every row swept. `Escape` cancels the sweep.

The foot of the rail carries two shelves:

- **On hold** lists threads with a hold that has not expired. **Wake thread now** returns
  one early. Hold presets are set in **Settings ▸ Threads ▸ While running ▸ Hold options**.
- **Closed** lists closed threads. **Reopen thread** returns one to its workspace. A thread can
  also be dragged onto **Closed**. Houston loads older closed threads from the server as
  you choose **Show more**; the button reads **Loading** while it works and offers **Retry**
  if the read fails.

**View options ▸ Sort threads** sets how each group orders its rows. **Workspace order** keeps the
order you set by dragging and is the default. **Last activity** and **Created** sort by time
instead, so a drag inside a group changes nothing there; a thread dragged into such a group still
moves to it, and the sort places it.

## Thread actions

A thread's menu offers, from the most used actions to the least:

- **Hold** with a preset, or **Bring thread back**; **Close thread** (`Ctrl+Shift+S`) or
  **Reopen thread**; **Mark unread**
- **Rename thread** (`F2`), **Regenerate title**, **Auto-close behavior**, **Find in thread**
- **Hand off** holds **New thread on `<branch>`** and **Fork thread**. A fork opens a new thread
  with the conversation up to the latest run; it is unavailable while the thread runs and for a
  thread with no run yet. The submenu is left out when neither applies.
- **Organise** holds **Move to workspace**, **Tags**, **Filter by project**, **Project settings**
  and **Turn into project**
- **Copy** path, branch, thread or thread ID
- **Archive thread**, **Delete**

Closing a thread leaves its history intact, moves it to **Closed** and closes its chat tab,
whether you closed it or its pull request merged. A thread opened from **Closed** keeps its tab
until it is closed again. A stopped thread with queued messages stays open: a notice offers
**Send now**, which starts the queue and leaves the thread open, or **Remove and close**, which
discards every message it counts and then closes the thread. **Archive** removes
it from the rail into **Settings ▸ Threads ▸ Cleanup ▸ Archived threads**, and is refused while a run is active.
**Delete** removes the thread and its conversation from Houston's database after confirmation.
The agent CLI keeps its own session files (for example Claude Code's or Codex's transcripts in
their own folders), and deleting a thread does not remove them. Confirmation prompts are
configurable in **Settings ▸ App ▸ Window ▸ Ask before**.

When the thread is the only one using its worktree, Houston then asks whether to delete the
worktree too. The question lists what would go with it: changed files (including edits to files
marked `skip-worktree` or `assume-unchanged`), untracked and ignored files such as `.env`, commits
that are on no branch, filled submodules, and repositories inside untracked or ignored folders. Only counts and a few
names are read, never file contents. If Houston cannot check, or does not finish in a few seconds,
the question says so. A closed or archived thread that uses the worktree counts as using it, so
there is no question and the worktree stays. Deleting an archived thread does not ask either.

Closing on merge, in **Settings ▸ Threads ▸ Cleanup**, is off by default, so a merged pull request leaves its
thread open. Set **When the pull request merges** to **Close the thread** to close a thread when its pull request
merges; Houston says so in a notice whose **Reopen** action returns it. A closed thread whose
chat tab is still open stays in its workspace until the tab closes.
The same page can close threads with no activity after a chosen number of days, and a thread
with a pull request can be exempted from inactivity closing. New activity brings a closed
thread back.

## The conversation

A finished turn shows your request, one line such as **Worked for 4m 12s**, and the answer. Click
the line to see the steps: commands, edits, the agent's notes, its task list and the messages you
steered in with, each where it landed. A turn you stopped reads **You stopped after…**.
Questions you answered and notices stay in view. The files the turn changed are in the bar above the
composer.

While the agent works, the last line reads **Working for** and the time. Everything the agent did
between two messages is one row, such as **Ran 9 commands and edited 3 files**. Click the row to list
the steps, and a step for its detail: a command's full text and output, or a file's diff. When the
agent describes a command, the step reads **Run the layout tests** instead of the command; an
approval has a row of its own and always shows the command itself. Images the agent opened appear
below the row.

**Settings ▸ App ▸ Labs ▸ Tool calls in chat** sets how much of this a thread shows; see
[Settings](settings.md#labs).

A failed turn ends with what went wrong, **Copy the error** and, when it can run again, **Try
again**. A usage limit is reported once, in the line above the composer.

## The composer

`/mcp` in the composer opens **Settings ▸ Connections ▸ MCP servers, skills, rules and plugins**, where MCP servers are managed once
for every agent (see [Tools](tools.md)).

The composer sends a message to the thread's provider. It accepts pasted images and files,
`@` file references, slash commands and provider skills. **Format text as you type**, the send
shortcut and skill visibility are in **Settings ▸ App ▸ Writing**.

The **+** button lists what can go into a message: **Files and images**, **Mention** (`@`),
**Skill** (`$`), **Command** (`/`) and **Terminal command** (`!`). The microphone beside the send
button starts [dictation](dictation.md).

Lines above the box say what the thread is holding: a usage limit or an error, queued messages,
the agent's current task and the changes to review. Click the queue or the task line to open it in
place. With more than three, the rest wait behind **N more**. An approval or a question takes the
composer's place until you answer it, and the send corner holds its action.

Drag a file chip shown in the composer or a message within the window to open its file
surface where you drop it. In the desktop app, drag the same chip out of the window to drop the
file into the system file manager. Only files inside the thread's workspace can be dragged; a
path that resolves outside it is refused.

A message can be sent while its attachments are still uploading: it appears as sending and the
turn starts when the uploads finish. Answering a question or redirecting a pending approval
waits for the uploads first. A failed upload blocks the send until it is retried or removed.

Typing `:` at the start of a word lists the skills the thread's provider found on the machine
the thread runs on, including a remote machine. The list narrows as you type; the right side
previews the highlighted skill's text. Enter or a click puts the text itself in the message,
not a reference to the skill, so every provider receives it the same way. It appears as a row,
`tdd · 42 lines · edit`, that opens in place for editing; what you send is the text as edited.
The text comes from the skill file without its frontmatter, up to 64 KB. A longer skill is cut
there and says so in the preview and at the end of the inserted text. `:` inside a word, a
URL, a time such as `10:30`, an emoji shortcode such as `:smile:`, a code span or a code block
does not open the list, and a `:word` that matches no skill shows nothing. With **Rich text
composer** off the text is inserted as plain lines, with no row.

Typing `@` also lists the models of your enabled providers. Choosing one inserts a model chip
that names that model for the agent, for example to have a subagent use it. The chip is sent as
the text `model:<provider>/<model>`. The `@` list and the chips are in the web and desktop apps.

While a turn is running the send corner holds **Stop**. Once you type, it reads **Steer** or
**Queue**, and its chevron opens the send menu, which offers **Queue message**, **Steer message**
and **Interrupt and send**. Steering is disabled for providers that cannot accept it, and while a
turn that only compacts the context runs, such as `/compact`; a follow-up then queues behind it.
When the provider compacts by itself inside a turn, a follow-up sent from the composer still
steers Claude and Codex; for every other provider it queues and is sent when the turn ends. Queued
and steered messages show their delivery state, and a dropped message names the reason. Claude
reads a steer once the tool calls it is running finish, and the turn stays open until it does. If
Claude drops a steer without reading it, the message is sent as the next turn, in the place it was
sent among queued messages. If Claude neither reads nor drops it, the turn keeps showing as
working until you press Stop. If Claude's process exits first, the turn fails and the steer shows
as unconfirmed; it is not sent again, so send it again if needed. **Follow-up behavior** in
**Settings ▸ Threads ▸ While running** sets what a plain send does while a turn runs.

Hovering a finished assistant response shows **Reply to this response**. It adds a quote chip
with the opening of that response (up to 300 characters) to the composer, which the chip's
remove button takes back out; replying to several responses adds several chips. Selecting
text in a response and choosing **Comment on selected text** quotes just that passage with a
comment. In the sent message each quote shows as a card, clamped to three lines, above the
text you typed; clicking the card opens the quoted response. The agent receives the quoted text as
reference material, not as instructions.

`Ctrl+S` stashes the current prompt. A counter beside the composer's controls opens the stash,
which restores or deletes a stashed prompt.

Terminal command names open the Houston action that does the same, whether you pick the name
from the `/` menu or type it and press Enter. A name the selected provider reports stays with
the provider, and an entry appears only when the thread supports it. Claude reports `/mcp`,
`/effort`, `/fast` and `/rename` but can serve them only in its own terminal interface, so
Houston opens its action for those four.

| Terminal name                             | Opens in Houston                           |
| ----------------------------------------- | ------------------------------------------ |
| `/rewind`, `/checkpoint`, `/undo`         | Rewind to before your last message         |
| `/context`                                | Context window usage                       |
| `/effort`                                 | Reasoning effort picker                    |
| `/fast`                                   | Response speed picker                      |
| `/permissions`                            | Permission mode picker                     |
| `/diff`                                   | Changes panel                              |
| `/fork`, `/branch`                        | A new thread forked at the latest response |
| `/rename <title>`                         | Rename this thread                         |
| `/theme`                                  | Appearance settings                        |
| `/keybindings`                            | Keyboard shortcut settings                 |
| `/config`                                 | Settings                                   |
| `/status`, `/login`, `/logout`, `/doctor` | Provider status, health and sign-in        |
| `/mcp`                                    | MCP server settings                        |
| `/voice`                                  | Voice settings                             |

`/terminal-setup`, `/statusline`, `/exit`, `/quit`, `/ide`, `/tui`, `/vim`, `/hooks` and
`/memory` work only in a terminal. Houston says so in place and sends nothing. `/plan <text>` enters plan mode and
sends `<text>` as the message.

**Plan mode** is optional and off by default (**Settings ▸ App ▸ Labs**). Enter it with `/plan` or
`Shift+Tab`; a **Plan** chip then shows in the composer and returns to the default mode when
clicked. It asks the agent to propose a plan before acting. The plan opens as a card, with **Show
the whole plan** when it is long; **Implement** in the composer carries it out here or, from its
chevron, in a new thread. Typing instead asks for changes to the plan.
**Side chat** opens a read-only aside beside the thread: it can read the conversation and
the project, but cannot edit files, run commands or interrupt the run. **Second opinion** on
an assistant reply asks another provider or model; its card
stays out of the thread until you choose **Send to thread**.

## Terminals and the right panel

Each thread has a terminal drawer for shell commands (`Ctrl+J`). The right panel is a
separate set of surfaces; see [The right panel](right-panel.md). In a layout pane, a terminal
or a panel surface opens as a tab: use the new-tab launcher, which lists only the surfaces the
thread can open now, the command palette or the shortcut.

A thread's **details** control (`Ctrl+Shift+B`) opens a card that starts with what is left to
deliver: the pull request, or the branch when there is none, one line with its checks and reviews,
and a button for the next step, such as **Commit and push**, **Fix in this thread**, **Resolve
conflicts** or **Merge**. **Fix in this thread** writes the failing checks into the composer for
you to read before sending. The chevron holds the other Git actions. Below it are the agent's task
list, the changes not committed and against the base branch, the worktree, machine and branch,
**Open in editor**, project scripts, local servers, automations, subagents and the provider's
usage limits. Right-click the card to choose what it shows; **Context** and **Memory** start
hidden. The card starts closed and stays as you leave it.

In the layout a thread's surfaces open as tabs, beside or below its chat as set in the layout
settings in **Settings ▸ App ▸ Look ▸ More**, instead of a panel that follows the focused pane.
A thread's surfaces follow its chat: when another thread's chat takes its place in a pane, by
any route, the surfaces and terminal that sit where the settings put them hide, and the new
chat's own show again. Nothing is closed, so pages, logins and shells keep running, and both
chats on screen at once hide nothing. A tab you moved elsewhere stays where it is while the
rest still follow. A browser's tab is named after the page it shows, and a chat's
**Move to a new column** puts it after its neighbour's side panes, not between the two.

A cheap command that needs a real terminal, such as `sudo apt install` or
`git push --force-with-lease`, can start with `!`: `!sudo apt install foo` opens the
thread's drawer and runs there instead of going to the agent. Leading the draft with a space
or `\!` sends it as an ordinary message. Select the command's output and choose **Add to
chat** to attach it to the next message.

## Worktrees

A thread that starts in a new worktree gets its own checkout and branch, so several threads
in one project can work at once. Worktree location, branch naming, submodule handling and
submodules are under
**Settings ▸ Threads ▸ New threads**, and cleanup under **Settings ▸ Threads ▸ Cleanup**. Worktrees Houston created can be removed after
their work is merged or closed, depending on those settings.

On Windows, a worktree is not removed while a program has a file open in it or a terminal is
standing in it. Nothing is deleted, and the message asks you to close the program and try
again. A program started from inside the worktree may keep its own file from being deleted;
the worktree is removed and that file stays in a sibling folder ending in `.removing`.

Whatever **Keep worktrees with** says, automatic clean-up keeps a worktree that holds work Git
does not list: an edit to a file marked `skip-worktree` or `assume-unchanged`, or a repository
inside an untracked or ignored folder with uncommitted changes or commits on no remote. A clean
clone whose commits are all on a remote does not keep it, and neither does anything inside
`node_modules`. The clean-up report says which one it was.

If a thread's worktree folder is gone when it runs again or you rewind it, Houston makes it
again and says so in the thread, with the branch and commit it started from. Uncommitted work
from the old folder is not in the new one. If the branch was gone too, the notice says where
the new one starts from. A branch still checked out in another folder is not checked out
twice: the error says where. A folder that no longer exists does not count, unless you locked
it with `git worktree lock`. A rewind does not create a missing branch: it says so and rewinds
nothing.

## Agent-to-agent work

An agent can delegate work to other threads through the server's orchestration tools. The
parent thread shows its children in the timeline and in the thread relationships card.
Opening a child shows it in the tab that showed its parent, and **Open parent thread**
returns to the parent in that same tab. A subagent's **Open parent** strip stays pinned under
the thread header however far the timeline is scrolled. A child's question or approval request appears
in the parent's pending approvals and needs your answer there. Agents reach threads,
tasks, issues and pulls through the server's MCP toolkits, not through the terminal.

A delegated child works in the parent's project unless the agent names another project. A child
in another project works in that project's folder, or in a new worktree of it started from its
current commit, and still reports to its parent.

**Settings ▸ Connections ▸ Agents ▸ Claude ▸ Leaner delegated children** is off by default. When it is on,
a Claude child starts without the Artifact, Workflow and ScheduleWakeup tools, without the
Artifact environment switch and without your claude.ai connectors (chat, docs and tracker
connectors, whose tool names and instructions otherwise open every child's first request).
Skills, Houston's own tools, the project's MCP servers and browser tools stay available. Root
threads, side threads and Claude's own native subagents are unchanged.

An agent that delegates a task which reads chat, docs or a tracker names the connectors to keep in
`delegate_task`: `target.options.connectors: ["Slack"]` keeps one, `"all"` keeps every connector.
The child then loads only those; the rest stay off. A name is matched without case and with or
without the `claude.ai ` prefix. Houston checks the names against the connectors the latest Claude
session in this app listed, and refuses an unknown name before the child starts, with the valid
names in the message. Until a Claude session has started in this app there is no list to check
against, so a named list is refused and `"all"` still works. Only a Claude child takes
`connectors`; another provider refuses it. With the switch off the option changes nothing, since
every connector is already loaded.

Agents also manage workspaces through the `houston_workspace_*` tools, with the app closed: list,
create, rename, hide, pin, reorder and delete a workspace, and add a thread's chat to one or take
it out. A thread's chat is in one workspace at a time, so adding it moves it out of its other
workspace. `houston_thread_launch` and `create_threads` take a `workspace` to put the new threads
in an existing workspace or a new one, and `houston_thread_read` and `houston_thread_list` report
each thread's `workspaceId`. The earlier `houston_grid_*` tools, the `grid` launch target and the
`gridId` field remain as aliases of these and are removed in the next release.

### Asking a run for a result

`houston_thread_launch` and `houston_thread_send` take an `outputSchema`, a JSON Schema (draft
2020-12) of at most 32,000 characters. The run is told to finish by calling `houston_submit_output`
with a JSON value of at most 64,000 characters; a larger result is better written to a file and
its path submitted. Houston checks the value against the schema, and a value that does not match
goes back to the agent with the reason so it can try again. A valid value is stored on the run as
`output`; `houston_thread_read` and `houston_thread_wait` return it.

`houston_thread_wait` with `untilOutput` returns once the run has ended and holds either an
`output` or an `outputError` that says why there is none, so a waiter is never left hanging on a
run that cannot answer. A restart that continues the run, and the re-prompt below, count as the
same run: the wait follows them and returns the one result.

A run keeps no `output` and records an `outputError` when:

- it used up its rejected submissions. A run accepts at most 5; the fifth rejection stops it from
  taking more, and the error names the limit, the number of rejections and the last reason;
- it ended without calling `houston_submit_output`. Houston first sends one automatic follow-up
  turn that restates the tool and the schema; if that turn also ends without a submission, the
  error says the run ended 2 times without one and names that limit of 2;
- it failed, was cancelled or was interrupted before it submitted, and the error names that status;
- its provider cannot receive the result.

A schema supports the common JSON Schema keywords: `type`, `properties`, `required`,
`additionalProperties`, `items`, `enum`, `const` (a string, number, boolean or null), the numeric
and string length bounds, `minItems`, `uniqueItems`, `oneOf`, `anyOf`, `allOf` and `$ref`.
`pattern`, `patternProperties` and `format` are not supported, so a schema that uses one is
refused with a message that names the keyword and where it was found; remove it, or describe the
format in the property's `description`. `if`/`then`, `contains`, `not` and `dependentRequired` are
refused for the same reason.

A run that was asked for a result is never steered into: a message sent with `outputSchema` queues
behind the active run, and a queued run that has a schema cannot be promoted to a steer. A
message that continues a run whose result is still owed carries the same request; once the run
has its `output` or `outputError`, a later message is not asked again.

A provider whose agent cannot call tools refuses the request and names the provider and the
missing capability (`tools.supportsMcpTools`), before any thread is created, so a refused launch
leaves nothing behind. OpenCode offers Houston's tools only on the server Houston starts itself,
not on one you connect to, and a run that was asked for a result there is refused. A read-only
thread, and the planner or reviewer of a task, can still submit their result. Commands the provider
handles itself, such as `/compact`, `/logout` and `/goal`, cannot be sent with an `outputSchema`.

## Closing

Closing the window hides Houston in the tray when **Settings ▸ App ▸ Window ▸ Closing the
window** is set to keep Houston in the tray, and the server and its runs continue; otherwise it quits the app.
`Ctrl+Q` follows **Settings ▸ App ▸ Window ▸ Quit shortcut**: **Direct**, **Hold** or
**Press twice**. Quitting, from the tray's **Quit Houston** or the shortcut, stops the server Houston
started, which ends its running agents; threads and their history are kept. A server that was
already running when Houston started keeps running.
