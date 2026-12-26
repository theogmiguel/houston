# Tasks

Tasks are a project backlog. Open **Tasks** from the command palette (**Open tasks**) or a new
tab's **Open a page** list.

## Views

The menu beside the search picks how tasks are listed, and **Sources** is at the right:

- **By next step** groups work as **Your turn**, **Agents working**, **Stopped**, **Up next** and
  **Backlog**, each row with its next action. Done and archived tasks are folded below the
  list under **Done and archived**.
- **By project** lists each project's deliveries, their slices, then ungrouped tasks. It
  shows delivery count and slice progress and opens the project editor.
- **Sources** shows where work comes from: Slack requests and each source's state. Notion
  pages and GitHub, GitLab, Azure DevOps, Forgejo and Linear issues are on the Issues page,
  and a task can be created from an issue.

Search by title or key, and scope the list to one project or **All projects**. Select a
task to open its detail in the right panel; the task's URL carries its key.

## Task fields

A task has a title, description, status, priority, project, kind, an optional parent
delivery, and an acceptance list. Kinds are **Delivery** and **Slice**; a slice names its
parent delivery and a delivery groups slices. Priorities are **Urgent**, **High**,
**Medium**, **Low** and **No priority**.

Statuses are **Backlog**, **To do**, **In progress**, **In review**, **Done** and
**Canceled**. Starting, handing back and merging move a task; you can also set its status
directly.

Each task gets a key such as `HOU-42`. Keys are unique, and a task keeps its key when its
project changes. `Ctrl`-click a key in a terminal to open that task.

Acceptance items are the checks the work must satisfy. Tick them in the detail panel, or
have the implementing agent tick them during handback. Comments and recorded changes share
one activity feed.

The editor saves with **Save task**. The status, priority, kind and project pills in the
detail save as you choose them. If the task changed elsewhere first, a **This task changed
elsewhere** banner appears with **Reload** before you overwrite anything.

## Issue-backed tasks

A task can be backed by one issue. The issue's title names the task, and its description
points at the issue instead of copying its text: the issue's own words stay on the tracker. The
detail shows the issue; select it to read it in the right panel. **Unlink** removes the link
without touching the task, and **Link** backs a task with the issue a URL names. An issue has
at most one unarchived task.

The issue panel offers **Create task**, **Start** and **Plan**. **Start** and **Plan** create the
task from the issue first, then run the flow below; **Create task** only creates it. Starting,
planning or reviewing an issue-backed task links the issue to the thread it launches, and the
run brief names the issue's key and URL and asks the agent to read it with the issue tools.
Planning reads the live issue body as untrusted context.

**Update the linked issue's state** in the **By project** project editor is off by default. When
it is on, **In progress**, **In review**, **Done** and **Canceled** move the issue to its tracker's
state: Done closes it with the tracker's first closed state, and the others use a state of that
name when the tracker has one, leaving the issue alone otherwise. A tracker refusal appears in the
task's activity and never holds the task back. A task's issue section shows whether the setting is
on and points to the project editor; the switch is project-wide, not per task.

## Creating and editing

Choose **New task** in the Tasks page, or **New task** in the command palette. The editor
sets the title, description, status, priority, project, kind, parent delivery and acceptance
list. A task without a project is unassigned; **Workspace** in its detail assigns one.

**New project** in the **By project** view creates a project grouping for tasks. The
project editor sets the project name, a tracker description and local decisions, opens the
tracker in the system browser and archives the project. Local decisions and corrections are
kept separately from the tracker's unverified description.

## Starting, planning and review

**Start** launches a thread for the task in a new worktree. The branch is
`houston/task/hou-<number>-<slug>`, and the thread is named after the task key and title.
Starting again after a stop, or **Resume** after an interrupted run, reuses the same
worktree and branch.

**Start** is refused while the task has no project, no verifiable acceptance item, an
unanswered planning question, an open planning session or an unfinished blocker. The
refusal names what is missing; **Start anyway** bypasses the content checks for a manual
start, while the queue never does.

**Plan** opens a read-only planning agent with the task, project context and repository.
The proposal contains a description, acceptance items, file pointers, exclusions and open
questions. Answer the questions, then **Approve plan** to apply it. Approval and execution
are separate. **Plan** is disabled with its reason when the task cannot be planned.

An implementation attempt offers **Review with an agent** in its **…** menu. The reviewer
runs on the same branch, reads the task text and the diff, and records its verdict and
findings on the run. The reviewer never closes a task.

While a task is in review with a linked pull request, Houston watches the request. When it
merges, the task moves to **Done**. A stopped, failed or interrupted attempt can be
**Retry**ed or resumed.

## Sources

Slack is configured in **Settings ▸ Connections ▸ Task sources**; it can also be opened from the **Sources**
view. Every issue tracker is on the **Issues** page, and a task is created from an issue rather
than imported by a source.

- **Slack** turns a bot mention in a mapped channel into a pending task. The configured
  owner starts it with Slack's white-check reaction; another member's reaction does not
  approve it. Tokens live in the server's secret store.

A task's hand-back is posted as a comment on its linked issue. When the project's issue-tracker
binding maps a pull request URL property, the task's pull request URL is written there as well.
A tracker refusal appears in the task's activity and never holds the task back.

## Agent access

Agents in a thread reach the backlog through the server's task tools: list, get, next,
create, update, comment, check, claim and hand back, plus execute and review when the
thread may spawn children. Agents can create and change tasks in their own project or on an
unassigned task; another project's task is read-only. Task text an agent reads is labelled
as untrusted data, and every field is capped.

When an agent claims a task, it records the claiming thread and moves the task to **In
progress**. Handback writes the summary as a comment and moves the task to **In review**.
Agent operations cannot mark a task **Done**: completion comes from a merged pull request
or your own decision.

## Scheduled tasks

**Settings ▸ Threads ▸ Automations ▸ Scheduled tasks** runs a prompt on a schedule, optionally with a webhook.
A scheduled task survives closing the window because the server owns it. **New task** sets
the prompt, schedule, project, provider and model; each row can be enabled, run now or
deleted, and shows its next run and webhook deliveries.
A row's badge is the result of the run the task last started. It reads **running** until that run
ends, then **succeeded** or **failed** with the run's error; a run you stopped reads failed.
**Running** includes waiting in the thread's queue, a turn a server restart continues, and a usage
limit that Houston will resume the thread after. A run stopped by a limit reads failed when nothing
will resume it. A failed one-time task is not run again by itself.
With no task yet, the page explains what a task does and offers three starters (a nightly check,
issue triage on weekdays and a flaky-test watch); a starter fills in **New task** and creates
nothing until you save.
A task not bound to a thread runs in a new worktree, which follows **Settings ▸ Threads ▸ New threads ▸
Start worktrees from** (or the project's override).

A task that continues one conversation can choose what happens when a run fires while that
thread is busy. **Wait for the turn to finish** (the default, and what every earlier task does)
queues the prompt behind the running turn. **Steer into the running turn** delivers it inside
that turn, as a message sent while the agent works. An idle thread starts a new turn either way.
If the thread's provider cannot steer a running turn, the prompt waits for the turn to end
instead, and the task's row says which provider could not steer. Fresh-session and
new-thread tasks have no running turn to join, so the choice is not offered for them, and an
agent saving a task with `delivery: "steer"` and either of those modes gets an error naming both.
