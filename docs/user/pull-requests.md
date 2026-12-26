# Pull requests

Open **Pull requests** from the command palette (**Open pull requests**) or a new tab's
**Open a page** list. In a thread, `Ctrl+Shift+K` copies the current request number. The page
lists the requests, and **Merge queue** at its right opens the queue.

## Issues

Open **Issues** from the command palette (**Open issues**) or a new tab's **Open a page** list.
The page lists the issues of every project whose remote is on GitHub, GitLab, Azure DevOps or
Forgejo, grouped by tracker account. Search by title or key. **Filters** narrows by state, by
involvement (everything, issues assigned to you, issues you opened, or issues that mention you),
by label (every chosen label) and by assignee; **Sort** orders them by recent update or newest
first. The labels and people a filter offers are read from the tracker when the menu opens.
**Views** saves the current search, filters and sort under a name on this device; choosing a view
restores it, and it can be updated, renamed or deleted. **Load more** continues the list from
where each tracker stopped.

A row shows the issue's state, key, title, assignees, comment count, author and labels. Select a
row to read it beside the list. The panel shows the description and timeline, with comments,
labels, assignments and state changes. Where the tracker and your account allow it, you can edit
the title and description, comment, react, and change labels, assignees and state. The state menu
offers the issue's own workflow: on github.com, the repository's issue statuses (such as
Backlog, Todo, In progress, In review, Done, Not planned and Duplicate), where each status
decides whether the issue is open or closed; GitHub's Open, Completed, Not planned and Duplicate
on a github.com repository without issue statuses and on any GitHub Enterprise Server host, which
do not show or set statuses; GitLab's and Forgejo's Open and Closed; an Azure DevOps work item's
own type's states; a Linear team's columns. Moving an issue names one of those states. An issue
outside the projects you have open is read-only.

Linked pull requests appear in the issue panel and open beside it. Closing the panel or switching
issues keeps the list where it was.

An issue can back a task. The issue panel shows the task backed by it, with its key and status,
and opens it on the Tasks page. An issue with no task offers **Create task**, **Start** and
**Plan**; Start and Plan create the task from the issue and then start it or plan it.

An issue can be kept with a thread the way a pull request can: open it beside the thread (issue
links in the conversation open there) and use **Link to this thread** in its header; **Unlink**
undoes it. Linked issues are listed in the thread's details beside its pull requests. Agents link
the issues they work on with the `link_issue` tool, and can list, read, file and comment on issues
and change their state through the other issue tools.

To list a Linear team's or a Notion data source's issues beside a project's, connect the
tracker under **Settings ▸ Connections ▸ Source control and issue trackers**, then choose the team or data source for that
project there. A Notion binding also maps the data source's title, status and optional
description, assignee, labels and pull request URL properties; its status options are the
issue states, in the data source's own order, and a status group named Complete closes one.
Notion cannot filter a listing by involvement or by an assignee's login; the page names that
when those filters are chosen. Removing the tracker's credential disconnects it and removes
those project bindings.

## Requests

The page lists the pull requests of the projects in scope, grouped by who has to act:

- **Your turn** — yours that can merge, or whose checks fail, conflict or got changes requested,
  and others' that ask for your review. The row offers the step: **Merge**, **Fix** or
  **Review**.
- **Waiting on others** — waiting for a review, for checks or for their author.
- **Drafts**, and **Merged and closed** when the state filter shows them.

Search by title, branch, author, number or `label:bug`. State and project have their own menus;
**Filter** holds involvement, author, label, checks, sorting, saved filters and the refresh. When
no source can be read, the page gives each host's reason and opens the source control settings.

Involvement narrows the list, and starts at **Everyone**:

- **Mine** — pull requests you authored.
- **Review requested** — pull requests that ask for your review.
- **Agents** — pull requests linked to a thread: those a thread's agent opened or linked, and
  those linked with **Link pull request**. They are read from the threads' links, which Houston
  refreshes in the background, so labels are not shown and a change on the host can take
  several minutes to appear.

A project cloned from a fork, with an `upstream` remote beside `origin`, lists every pull
request of the `origin` repository and, from the `upstream` repository, only the ones you
authored or were asked to review.

Open a request to read it in a tab of its own or beside the list. The card with the next step
(merge, fix, resolve, mark ready) leads a narrow tab and sits at the right of a wide one, with the
open comments, changed files, reviewers and labels:

- **Conversation** — the description, then commits, comments and reviews in the order they
  happened. A review holds the line comments that came with it, and a resolved conversation folds
  to one line. Older activity loads 50 items at a time. Where you can edit the description, you
  can also tick its checkboxes here.
- **Guide** — appears when review guides are turned on in **Settings ▸ Threads ▸ Commits and merging ▸ Review guides (beta)**.
- **Files** — the diff; each file carries a **Viewed** toggle. Files start open, except viewed
  and generated ones and those over 500 changed lines. A viewed file that changes after a new
  push reads unviewed and shows **Changed since viewed**.
- **Checks** — checks with their state; a failing check can show its available log.
- **Queue** — appears when the request is in the merge queue; see below.

The request's **…** menu shows or hides **Bot comments** (hidden by default) and **Resolved or
dismissed** items, and lists the conversation **Newest first**. A comment counts as a bot's when GitHub reports its author as an app. A discussion
counts as a bot's until a person replies.

The merge box offers the methods the repository allows: squash, merge commit or rebase. It
reports checks, required reviews and conflicts with the base branch. **Enable auto-merge**
asks GitHub to merge once the required checks and reviews pass. **Copy link**, **Convert to
draft** / **Ready for review**, **Reopen** and **Close** are in the request's menu.

The thread's **Linked pull requests** tab lists requests linked to the thread. **Link pull request**
links one by URL or number, and **Unlink from thread** removes the association without
closing the request on the host. Create a new request from the Git menu's create action.

Checking a request out brings a local branch of the same name up to the request's head, also
after a force-push. A branch holding commits that are not on the remote is left unchanged, and
the checkout fails with a message naming it: push those commits, keep them on another branch, or
delete the branch if you do not need them, then try again.

## Merging from the page

**Merge** and auto-merge on a pull request's page, and **Merge** on a thread's pull request
card, act on what is shown there: the head commit and base branch. If new commits were pushed or
the base branch changed since, nothing merges, you are told, and it reloads. A check or review
thread that changed since does not block the merge; it shows after the reload. A workflow's merge
does the same when it passes `expectedHeadSha` or `expectedBaseBranch`. **Merge** on a row of the
pull request list shows no commit, so it merges what the host holds at that moment.

## Merge queue

**Merge queue** lists the open pull requests waiting to merge in the selected project, in
the order they merge. Add a request with **Add to merge queue** in its menu or from the
command palette; agents add theirs with the server's merge-queue tool. A request from a fork
or another repository, or a project without a GitHub remote, is refused.

Entries merge first in, first out. An entry added with a dependency waits behind the one it
depends on. The view groups them as **In line**, **Parked** and **Today**. Each row shows
its place, status and one reason. Select a row for its gates:

- **Mergeable** — GitHub's requirements, checks and conflicts allow the merge.
- **No unresolved review threads**.
- **Reviewer passed** — for a task slice, the newest reviewer verdict is a pass. Other
  requests skip this gate.
- **Verification** — when the project has a verification command, the head passed it on the
  current base. Without a command this gate does not apply.

Houston re-reads queued requests once a minute. Until a request has been read, or when a
read fails, it is **Blocked**. A request merged or closed outside the queue leaves it.

The queue works on the first entry in line that is not blocked. A blocked entry keeps its
place while the entries behind it go ahead; when it clears it goes first again. A request
that depends on a blocked one waits with it. While Houston has no answer for an entry — it
has not been read, a read failed, checks are still running, or GitHub is still computing
mergeability — the whole queue waits and later entries name it as their reason.

Only the entry that goes next can be merged from the queue. Its **Merge head** merges the
exact commit shown, with the repository's allowed method (squash when allowed). Before any
merge Houston reads the request from GitHub again. If the head moved, the base moved since
Houston last read it or a gate fails, nothing merges; after a base that moved, a second
**Merge head** merges onto the new one. To merge another queued request, **Dequeue** it first,
then merge it from its merge box. A queue holds at most 32 entries.

A request whose base branch is changed after it was queued is **Parked**. **Retry** accepts
the new base; a push does not. A request GitHub moves because its old base branch was deleted
stays in line. A request GitHub already holds, in its merge queue or with auto-merge, is
GitHub's to land.

### Verification and automatic merging

Set the queue up in **Settings ▸ Threads ▸ Project details ▸ Merge queue**:

- **Verification command** — the command that proves a request works, such as
  `cargo nextest run`. It is stored in Houston, never read from the repository, so a request
  cannot change its own test. At most 1,024 bytes.
- **Time limit** — a run past it counts as failed. 1 to 240 minutes.
- **Merge when verified** — off by default. It cannot be turned on while the command is
  empty.
- **Queue** — shows whether the queue is paused, with **Pause** and **Resume**.
- **Every project** — pauses every project's queue on this machine.

With a command set, Houston verifies the entry that goes next in a scratch worktree at
lowered priority and removes the worktree afterwards. One verification runs at a time on
this machine; other entries show **Waiting for a slot**. A verification holds until the head
or the base moves.

When verification fails, a rebase conflict names the conflicting files and a failing or
timed-out command shows the last lines of its output. A request whose thread is still open
gets one message with that detail and shows **Fixing**. Otherwise it is **Parked** with its
reason. Pushing a new commit to the branch puts it back in line; **Retry** does the same for
the same commit. **Hand to a new thread** opens a thread in the request's worktree with the
failure as its first message.

When a merge is not answered, the queue does not treat it as refused. If the host did not
process it, as during a rate limit, the request keeps its place and says why. If the answer was
lost, or Houston stopped while waiting for it, Houston reads the request first: a merge that did
land goes into Merge history with its **Revert**, also when you dequeued it meanwhile. With a
verification command and **Merge when verified** the queue tries again by itself, and parks a
request whose merge got no answer five times; otherwise press **Merge head** again after the
time shown.

**Pause** on the queue view or in **Settings ▸ Threads ▸ Project details**, or the command palette's pause command, stops
pushes and merges at once; entries keep their place. Every push and merge the queue makes is
logged under **Merge history** there. **Revert** on a merge opens a revert pull request
on GitHub; Houston never pushes to the base to undo a merge.

When the queue merged or parked requests on its own, one notice at the top says how many,
with **Acknowledge** to dismiss it.

A pull request Houston cannot read from its host shows no state. A private Bitbucket
repository without API credentials in **Settings ▸ Connections ▸ Source control and issue trackers** is one example. An agent
that links or watches such a request is told so, and a watch on it stops at once with a notice
that names what the host needs.

When a host rate-limits reads, a watch stays on and Houston keeps retrying. After 15 minutes
without a successful read it sends one notice to the thread, and it continues until it can
read the request again.

## What leaves the machine

Reads, merges, reviews and reverts use your Git credentials and the repository's host
through the source control integration configured in **Settings ▸ Connections ▸ Source control and issue trackers**. Nothing
is sent to Houston.
