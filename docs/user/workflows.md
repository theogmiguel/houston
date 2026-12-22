# Workflows

A workflow is a durable TypeScript script that chains agent threads, code steps, timers, webhooks,
issue and pull request triggers and questions to you into one run. Each finished step is saved, so
a run that was interrupted by a server restart continues where it stopped.

Use a [scheduled task](tasks.md#scheduled-tasks) for one prompt on a timer. Use a workflow when
several stages depend on each other, such as triage, fix, approval and release.

Workflows are **off by default**, and a workflow file does nothing until you approve it.

> **Approving a file lets it run any code as the user who runs the Houston server**, with that
> user's network and file access. There is no sandbox around approved code yet. Read a file in
> full, with the helpers it imports, before you approve it. The settings below bound what
> Houston's own APIs do for a workflow, not what approved code can do by itself.

## Run a workflow from a thread

Ask an agent for the job. It writes a workflow file into the workflows folder and asks the server
to run it, through the `houston_workflow_run` tool, which a thread can use for this.

1. **The agent asks.** If you have not approved this exact file, a card titled **Workflow wants to
   run** appears in that agent's thread. It shows what the file may do, including anything that
   reaches outside this machine (a list of what the file's text spells out: GitHub, webhooks, the
   network, other processes; code that builds its calls at run time shows as computed), the
   workflow it will start and the input it starts with, and the file itself. A file that changed since you last approved it is shown as a diff against that
   version. A file that holds hidden or direction-changing characters shows them written out, and
   its Approve button stays off until you tick that you read them.
2. **You approve in one click.** **Approve** approves the exact file the agent read and starts the
   run. **Deny** drops the request. Nothing runs before you choose, and a request nobody answers
   expires after 10 minutes. The click approves the exact request on the card: if the agent
   replaced it, or it expired or was withdrawn, the card says so and nothing starts; the agent
   has to ask again. If the file changed after the agent asked, the request stays but the card
   offers only **Dismiss**, and the agent has to ask again. The asking thread is told when its
   request was approved, denied, dismissed or expired. **Deny** needs the same permission as
   **Approve**: a session without it sees both buttons off, with the reason.
3. **The run is a child of the thread.** It appears in the thread as a line with how its agents
   stand, such as "2 agents · 1 working · 1 done". Open it to see its steps: code steps, waits and
   what they wait on, each agent with a link to its thread, and questions to you. It also shows
   the tokens used against the budget the workflow declared, its output, and **Resume** and
   **Cancel** for a run a failing step paused.
4. **Running it again asks nothing.** The same approved file starts straight away. A changed file
   asks again, in the thread that asked.

A question a workflow asks you, a run a failing step paused, and an approval an agent asked for
all appear under **Needs you** in the sidebar, so you can answer without opening the thread. A run
that a trigger or the command line started has no thread to belong to; when it needs you, it opens
over the current view from **Needs you**.

> Approving from the app takes one click because the click comes from your signed-in session. The
> code in [Approve a workflow file](#approve-a-workflow-file) is for the command line.

## Turn workflows on

Open **Settings ▸ Threads ▸ Automations**, or set `workflowsEnabled` to `true` in the settings. While it is off, no run advances, no file in the
workflows folder is read, no webhook is served and nothing is polled. Turning it back on resumes
the unfinished runs.

The **Workflows** section of **Settings ▸ Threads ▸ Automations** (next to **Scheduled tasks**) holds the
settings below and lists every workflow file with where it stands, what starts it, its three
latest runs, a switch to turn the file off without losing its approval, and **Revoke**. A run
listed there opens even when the thread that started it was archived or deleted. A file that needs
a decision has **Review…**, which opens the same review as the card in a thread. A changed file
keeps **Revoke** and its switch, because the version you approved still runs; a file that is off
reads **Off**. **Revoke** lets runs that already started finish and starts no new run or trigger
until you approve the file again. The old `/settings/workflows` and `/settings/scheduled-tasks`
addresses open this page.

Two further settings narrow what a running engine may do. Each defaults to **off** and is checked
on every call, so a change takes effect at once:

| Setting                       | Off means                                                             |
| ----------------------------- | --------------------------------------------------------------------- |
| `workflowWebhooksEnabled`     | No webhook URL is served and nothing starts from outside the machine. |
| `workflowForgePollingEnabled` | Houston does not contact GitHub for issue and pull request triggers.  |

`workflowSkippedRunsKept` (default 500) is how many skipped top-level runs are kept per workflow;
older ones are deleted. `workflowMaxRuntimeMode` (**Highest agent mode** in the app, default **Project default**) raises
the most an agent step may ask for above its project's default mode; see
[Agent steps](#agent-steps). A value below a project's default changes nothing for that project.

Every `workflow*` setting can be changed only by a Houston client a person uses, such as the app:
the settings call needs the permission to operate terminals, which the MCP tools and the CLI an
agent holds never get. This does not guard the file itself. Anyone who can write the server's
`settings.json` can turn any of these on, and an agent running as your operating-system user can
write it. See [What stays open](#what-stays-open).

## Approve a workflow file

Workflow files live in the `workflows` folder of Houston's base directory, or in the folder
`HOUSTON_WORKFLOWS` names. The server runs a file only as the exact content you approved:

```sh
houston workflow approvals                      # every file and its state
houston workflow inspect release.ts             # prints the file and the helpers it imports, and their hash
houston workflow approve release.ts --hash <h>  # asks for the approval and prints a code
houston workflow revoke release.ts
```

In the app, **Approve** on a thread's card or in **Settings ▸ Threads ▸ Automations** approves in one click.
From the command line, approval takes two steps, and the second is yours alone:

1. `houston workflow approve` (or the `request_approval` action of the MCP tool) asks the server
   for the approval of the exact hash you read. Nothing is approved yet. The server answers with
   a one-time code such as `K7QM-3WXD`, valid for 10 minutes, and the command prints
   `Confirm in Houston with code K7QM-3WXD`.
2. A Houston client a person uses confirms it: the `houston.workflow.approve` call with the file,
   the hash and the code. It needs the permission to operate terminals, which no MCP tool or CLI
   session has. A wrong code counts against 5 tries and ends the request; an asked-for approval
   that the file has outgrown (its hash changed) is refused. At most 64 requests wait at once,
   and they are kept in memory, so a restart drops them. One thread may have 4 requests waiting
   and ask 12 times in 10 minutes; a request that would pass either limit is refused with the
   limit, the count and the file asked for. A request cannot replace one a different thread is
   waiting on: the refusal names that thread.

The app confirms with the code of the request it shows: its **Approve** button calls
`houston.workflow.approve` from your signed-in session, with that code. An approval without a
code, from **Settings** for a file nobody asked for, approves the file and starts nothing; the
asking thread is told so.

- **Approved**: the file runs, from the content you approved, held in memory.
- **Changed**: the file on disk differs from what you approved. The last approved version keeps
  running until you approve the new hash.
- **Pending**: the file was never approved. It is not loaded, not even its top-level code.
- **Revoked**: the file was approved once and you took the approval away. It is not loaded until
  you approve it again.

A file can also be switched off while it stays approved. It is then not loaded, and its triggers
do nothing, until you switch it back on.

The hash treats a Windows line ending (CRLF) as a Unix one (LF), so the same file checked out on
either system is the same approval, and a Git setting that rewrites line endings does not make an
approved file read as changed. A carriage return that is not part of a line ending changes the hash,
and is shown written out as `\u{000D}`. On Windows a file is approved under its name in any case.

What you approve is everything that can run: the file plus the relative `.ts` and `.js` helpers it
imports from the same folder, at most 64 files and 1 MiB together. Houston reads each file with a
real lexer and refuses, when you ask for the approval, code whose imports it cannot list:

- an `import()` whose address is not a plain string, or is a template literal;
- `require`, `createRequire`, `module.register`, `registerHooks` and `process.getBuiltinModule`, and any import of `node:module`;
- a package, an absolute path or a `file:` address as an import (a helper is imported by a
  relative path, and Node built-ins by name);
- a file or folder in the bundle that is a symbolic link.

At run time the server serves the approved bundle from memory. A file on disk that changed after
you approved is never read, and an import outside the approved set fails with an error that names
the address and the allowed files. `inspect` and the approval list show the runtime modes the
file asks agent steps for, and show control characters, carriage returns, ANSI sequences and
bidirectional or invisible characters as visible `\u{…}` escapes with a warning, so a file cannot
hide code from you in what you read.

The same view lists the `permissions` a file declares and the workflows it may start. Houston
reads them from the options of each `workflow(…)` call, without running the file, and only a
plain spelling is listed as such: `permissions: { threads: "send" }` with literal values. Anything
else, such as a computed or quoted `permissions` key, a spread, options held in a variable, the
`workflow` function under another name, or an `invoke` or `start` of a workflow that is not
defined by name in the same files, is listed as `computed`, because the file may then ask for more
than the view can show. A workflow it starts runs with its own approved permissions. The reading
is checked against the running code: a workflow whose `workflow(…)` call declares a permission the
view did not list for its file is not loaded, and the problem names what was missing, so what the
reading could not see is never granted. A file whose list says `computed` covers any, because the
approval was given knowing the view could not say.

Saving a file from Houston writes it and nothing more. An agent can write files into the folder,
but nothing an agent or an MCP client can call approves one. Revoking a file with unfinished runs
takes effect when those runs end; cancel them to stop it now.

An approval is stored with a signature that includes a random value kept for it, so a changed
row, or one copied from another, fails to verify. The signing key lives in the server's secret
store, a file only the server's user can read. That user can also read it. See
[What stays open](#what-stays-open).

## Write a workflow

```ts
const { workflow, step, ask, stop, title } = Houston;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

`Houston`, `Effect`, `Schema`, `Option`, `Duration` and `Schedule` are globals, read-only. A
workflow file imports no package, whether installed on this machine or not: the globals are the
whole API, and the only imports are relative helper files in the folder and Node built-ins (see
[Approve a workflow file](#approve-a-workflow-file)). A file that imports a package is refused at
approval, naming the import.
File names use letters, digits, `-`, `_` and `.`. Dot-files and subfolders are ignored; put shared
helpers in a subfolder. Keep an older `version` defined while it has unfinished runs, and bump
`version` to deploy new steps next to them.

- `step` runs code once and saves its result. A failed step retries after 5, 20 and 80 minutes, or
  at once on **Resume**.
- `sleep`, `wait` and `signal` pause for a time or for an outside answer.
- `ask` puts a question in front of you; `stop` ends the run early.
- `within("pool", { limit }, …)` limits how many runs hold a section at once (`limit: 1` is a lock).
  Do not nest it on the same pool name.
- `threads`, `issues.wait`, `pullRequests.wait`, `fs.wait`, `until` and `mergeQueue` wait on state
  without spending model tokens; see [Waits that cost no tokens](#waits-that-cost-no-tokens).
- `invoke` starts another workflow and waits for it. The workflow it starts runs with its own
  approved permissions, not the caller's, so the approval view lists the workflows a file may
  start (`May start workflows: …`, or `computed` when a call does not name a workflow defined in
  the same files).
- `agent` runs a thread. It accepts `workspace`, `runtimeMode`, `interactionMode`, `title`,
  `returns` (a schema the answer is checked against) and
  `model: { instanceId, model, options }` to pick any configured provider. A provider that is not
  configured, disabled or not installed, or that cannot return a checked result, is refused: the
  run pauses and its detail names the provider and what it lacks.
- Triggers are `every`, `daily`, `cron`, `webhook`, `issues.opened` and `pullRequests.opened`; see
  [Schedules](#schedules).
- `pullRequests.wait(name, { until: "checks" })` reads the checks the host lists at that moment.
  The host reports no placeholder for a required check that has not started, so right after a push
  a pull request can read `passing` before a required check reports, and `none` counts only once
  no check has been listed for two minutes. A workflow that must not act before a given check
  reports should wait for it by name in its own step.

### Agent steps

A step that starts a thread gets the project's own default runtime mode. It may ask for another
with `runtimeMode`, up to the higher of the project's default and the `workflowMaxRuntimeMode`
setting (so the setting can only raise the ceiling); a step that asks for more is refused with the mode asked for, the project's default and
the setting. On a linked environment the project's default is not known here, so only
`workflowMaxRuntimeMode` allows an explicit mode above `approval-required`.

A step can continue only a thread that a step of the same run started. `thread: …` with a thread
of a person, or of another run, fails and names the thread and the run. A timeout therefore stops
only the run's own threads.

### Text from issues, pull requests and requests

Anything a workflow reads from GitHub or receives on a webhook is data from someone else. Its
prose fields come back as `Untrusted` values, not strings: titles, bodies, comment bodies, event
details, and the names a stranger chooses (labels, branches, logins), and the `body` and `query`
of a webhook request. Put one in a template, a sum, an agent `brief`, a `title` or an `ask` and it
becomes a labelled, fenced block naming where it came from, cut to 8 KiB with a marker that says
how much was cut; in a title or the one line of a question it becomes
`[untrusted, issue title: …]`. There is nothing to remember to call. `Houston.untrusted(source,
text)` does the same for text you read yourself.

An `Untrusted` value is not a string on purpose: `value.raw` is the text as written, for a file
that must parse it, and what a file does with `raw` is its own doing. Identifiers (`number`,
`url`, `key`, states, dates) stay plain. Header values of a webhook stay plain, because only the
headers listed under [Webhooks](#webhooks) are kept at all.

### Questions only a person answers

`ask("ship", { title, choices, humanOnly: true })` takes an answer only from a Houston client a
person is using. An answer from an MCP tool or the CLI is refused with an error that says why, a
signal sent before the question opened is not kept for it, and a message to a channel does not
reach it. Use it for a question whose answer authorises something. Other questions can still be
answered with `houston workflow signal`.

## Waits that cost no tokens

A workflow that has to wait for something in Houston should wait in code, not in an agent that
checks every few minutes. Every wait below is a step of the run: it survives a restart of the
server, it ends when what it waits on happens, is deleted or gone, and `timeout` gives up with
`Option.none()`. None of them starts an agent or uses a model.

```ts
const { workflow, threads } = Houston;

export default workflow(
  "wake-when-idle",
  {
    version: 1,
    payload: Schema.Struct({ a: Schema.String, b: Schema.String }),
    permissions: { threads: "send" },
  },
  Effect.fn(function* (payload) {
    yield* threads.wait("b-idle", payload.b, {
      until: "idle",
      for: "5 minutes",
      timeout: "7 days",
    });
    yield* threads.send("wake-a", payload.a, "Thread B is done. Carry on.");
  }),
);
```

This is the whole job of "wake thread A once thread B is done": no agent runs while it waits,
and the wait reacts to B's own events, so it reads nothing in between. "Done" is `idle`: no turn
running. `settled` is something else, Houston's own settled flag, which a person or the auto-settle
rule sets; a thread whose turn just ended is idle but not necessarily settled, so a wait for
`settled` may last as long as nobody settles the thread.

- **Threads.** `threads.wait(name, thread, { until, for?, timeout? })` waits for a thread to be
  `idle` (no turn running, which a failed thread also is; held since its latest turn ended),
  `settled` (Houston's settled flag) or `failed`; a list of states ends on the first. A thread
  that is deleted ends every wait on it as `deleted`, and one that is archived as `archived`,
  whatever `until` said, because nothing more happens to either. A snoozed thread is judged like
  any other: snoozing changes none of the states. `for` asks that the state has held that long. `threads.any(name, threads, options)` ends on
  the first of several threads and `threads.all` when every one is there at once. A thread is its
  id or what an agent step returned; a thread in a linked environment is refused.
- **Messages and interrupts.** `threads.send(name, thread, text, { mode? })` and
  `threads.interrupt(name, thread)` are steps that happen once, however often the step is
  retried. A message reaches the thread marked as sent by the workflow, with its name and run.
  They act on threads a step of the same run started without asking; on any other thread the
  workflow must declare `permissions: { threads: "send" }`, `"interrupt"` or a list of both in its
  options. The declaration is in the file, so approving the file approves it, and the approval
  view lists it. Waiting needs no permission.
- **Issues and pull requests.** `issues.wait(name, issue, { until: "closed" | "reopened" |
  "labeled", label?, timeout? })` and `pullRequests.wait` with `until` `checks`, `merged`,
  `closed`, `approved`, `changes-requested` or `commented`. The host is asked about once a minute,
  and only while `workflowForgePollingEnabled` is on; nothing is read while it is off.
- **Files.** `fs.wait(name, path, { until: "exists" | "removed" | "changed", timeout? })` watches
  one absolute path inside a project registered in Houston or inside a worktree Houston made for
  one; any other path is refused with its name. The path is checked again at every look, so a link
  swapped to lead elsewhere ends the wait with an error instead of reading outside. `changed`
  means the file's modification time differs from the one it had when the wait began (both read
  from the file system, never compared with the server's clock), or the file was created since;
  a file that was already there, left as it was, does not end it.
- **Merge queue.** `mergeQueue.enqueue(name, pullRequest)` puts a pull request in its project's
  merge queue, which lands it by the project's own rules and settings (an enqueue the queue refuses
  pauses the run with its reason; one already in line stays). It needs `permissions: {
  mergeQueue: "enqueue" }` in the workflow's options, which the approval view lists; without it
  the step is refused, saying what to declare. Like an agent's, a workflow's enqueue cannot put
  back in line a head that already failed in the queue: push a new head, or retry it yourself. `mergeQueue.wait(name, pullRequest,
  { until: "merged" | "removed", timeout? })` ends when the pull request is no longer in line;
  `outcome` says whether the queue merged it or something took it out. Whether it merged is read
  from the queue's own record of that pull request, so a merge that happened while the server was
  down still reads as merged. A pull request that is not in line and was not merged counts as
  removed, and so does one whose project is gone.
- **Anything else.** `until(name, probe, { returns, every, timeout?, maxProbes })` runs a probe
  you write between durable sleeps; the probe answers `Option.some(value)` when it found what it
  looks for. `every` is at least a second, and `maxProbes` is required, at most 10 000: a poll
  that makes that many probes without finding anything fails naming the limit, the count and what
  was asked for. When `timeout` is shorter than `every`, the poll sleeps only until the timeout. A
  probe that fails (its effect fails or throws) pauses the run with the error, like any failed
  step; resuming the run makes that probe again. It costs what the probe does and no model
  tokens, but prefer an event wait when there is one.

```ts
const found =
  yield *
  Houston.until(
    "deploy-live",
    Effect.map(
      Effect.promise(() => fetch(url).then((r) => r.ok)),
      (ok) => (ok ? Option.some("up") : Option.none()),
    ),
    { returns: Schema.String, every: "30 seconds", timeout: "1 hour", maxProbes: 120 },
  );
```

A wait's timeout is a wall-clock deadline. If the machine's clock is set back, a timeout comes
later; it is never lost and never fires twice.

### Schedules

`cron("30 9 * * 1-5", { timezone: "Europe/Lisbon" })` runs at the times a five-field expression
names (minute, hour, day of month, month, day of week; names, lists, ranges and steps work, and
a day of month and a day of week both written without a leading `*` match either; if one starts with `*`, as in `*/2`, both must match), in the IANA time zone given or the
server's own. A time the clocks skip does not run that day; one they repeat runs once. A time
missed by more than ten minutes, because the server was off, is skipped, as for `daily`.

What a trigger does when the previous run from it has not ended is the workflow's `overlap`:
`"queue"` (the default) starts the new run when the old one ends, holding at most 10 and
recording a skipped run that names the limit past that; `"skip"` records a skipped run and starts
nothing; `"allow"` starts it at once.

### Budgets and read-only agents

`budget: { tokens }` in a workflow's options limits the model tokens of the whole run, and in an
`agent` step the tokens of that step. A budget is enforced when a turn ends, never in the middle
of one: a turn that ends over the limit fails the step with the limit and the count, and the
tokens of that turn are already spent. Before another turn starts, a first one, a correction of
the result or a retry, the step and the run are checked, and none starts for a step or a run that
has spent its whole budget.

What counts: the input and output tokens of every provider turn an agent attempt makes, added up
(a turn that continues after a tool call counts as well). The helpers an agent starts have turns
of their own that are not counted, and an attempt that has helpers or a turn that reported
nothing is `partial`: the count is then a floor, and the real spend can be higher. A message the
workflow sends with `threads.send` to a thread one of its own steps started counts too: the step
waits for the turn it starts to end, adds its tokens, and a send is refused once the run has
spent its budget. A message to any other thread starts a turn that belongs to someone else and
is not counted.

A step's verdict is kept with the step, so resuming a run does not fail an earlier step for
tokens a later one spent. Only providers whose adapters record a turn's usage can be budgeted:
Codex, Claude, OpenCode, Muse and Antigravity. Any other provider, and any linked environment, is
refused at the start naming it, and an ACP registry agent that reports no usage ends its step with
the reason. `agent(...)` gives `{ value, thread, usage }`.

`agent("look", { readOnly: true, … })` starts the thread in the provider's read-only sandbox with
no user MCP servers: it can read the project and report back, and cannot change files. A provider
with no read-only mode refuses the step, naming it, and a linked environment cannot enforce it.
It applies to a new thread only, not to `thread: …`.

### Not available: asking through Slack

`ask` does not take `via: "slack"`. Houston's Slack question belongs to a request that arrived in
Slack: it is posted in that request's thread and the answer comes back as a message to the agent
working on it. A workflow has no such request, and posting to a channel of your choice would be a
new feature that sends data off the machine. Use `ask` (answered in Houston) for now.

## Run and follow workflows

```sh
houston workflow start <name> --input '<json>' --key <key>
houston workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
houston workflow show <run>
houston workflow resume <run>
houston workflow cancel <run> [--reason '<why>']
houston workflow questions [--kind <kind>]
houston workflow signal '{"choice":"yes"}' --run <run> --wait <name>
houston workflow signal '<json>' --workflow <name> --channel <channel>
houston workflow withdraw --run <run> --wait <name> [--reason '<why>']
houston workflow hooks [--reveal]
houston workflow store list
houston workflow store set <key> '<json>'
```

`--key` makes a start idempotent: the same key is the same run. A signal sent before its channel
wait is kept for 7 days. `withdraw` cancels an open question so `ask` returns nothing.

Agents use the `houston_workflow_run` MCP tool for the same actions. It is not
`houston_workflow_stop`, which stops a Claude sub-agent workflow. The tool can list approvals,
read what a file would run (`approval`) and ask for an approval, but it cannot give one. It does
show the file's text to its caller.

A thread's agent may list and read the runs that thread started (and the runs those started),
start a workflow, ask for an approval and resume or cancel those runs. It does not see another
thread's runs or their questions. The store, hooks, signals, withdrawals and revoking stay with a
person. The tool is not listed to an agent while workflows are off. A request an agent makes can only start a workflow that the approved file itself
defines, and the person sees that workflow and its input before they approve. Other callers need
full access for the tool's writes.

The app shows a run its agent started inside that thread, and a run that waits on you under
**Needs you**; the commands above list every run from a terminal.

## Webhooks

`houston workflow hooks` lists each webhook's path with its secret token withheld.
`--reveal` reads the token from this machine's secret store and prints the whole path; anyone
holding the path can start a run, so do not paste it where others read it. Tokens are never in
the database, logs, MCP output or settings. When a file stops defining a webhook, its token is
deleted from the secret store at the next reload; if the file defines it again, the URL is new.

Only `POST` starts a run: a `GET`, `PUT` or `PATCH` is refused with `405`, so a link a crawler or
a preview follows starts nothing. The token is checked before the body is read, and a wrong
token and an unknown hook answer the same `404` in the same time. A request keeps at most:

- a body of 256 KiB (`413`) and a query of 8 KiB (`414`), each answer naming the limit;
- these headers: `content-type`, `user-agent`, `x-github-event`, `x-github-delivery`,
  `x-gitlab-event`, `x-gitlab-event-uuid`, `x-gitea-event`, `x-gitea-delivery`, `linear-event`,
  `linear-delivery`, `webhook-id`, `webhook-timestamp`, `idempotency-key` and `x-request-id`.
  `authorization`, `cookie`, signature headers and every other header are dropped before the
  request is stored, so a workflow cannot verify a sender's signature. Keep the secret in the URL.

The kept request is stored in the local database with the run, for as long as the run. Retried
deliveries are deduplicated by their delivery header, and starts are limited to 60 a minute per
hook (`429`). Houston serves the hook itself; no relay sits between the sender and the server.

## Limits

- Runs advance only while the server that started them is online.
- A `daily` or `cron` trigger is skipped if the server was offline more than 10 minutes past its time.
- Issue and pull request triggers poll about once a minute, and only for items opened after the
  workflow first loaded.
- The CLI asks the server for approvals, so the server must be running; it reads no approval
  state of its own.

## What stays open

Houston cannot yet separate approved code from the server it runs in, so some limits remain.
Everything here assumes an agent that runs as your operating-system user, with the CLI and its
MCP credential.

- **Approved code is not sandboxed.** It can open any network connection, read and write any file
  the server's user can, and change what every object in the server process inherits
  (`Object.prototype` pollution). The authoring API is frozen against replacement by assignment,
  and the globals `Houston`, `Effect`, `Schema`, `Option`, `Duration` and `Schedule` cannot be
  rebound, but that does not stop a file that is already approved from harming the process.
- **Files the server's user can read are readable by an agent.** The approval signing key and the
  session signing material are 0600 files in the secret store, the database sits in the base
  directory and `settings.json` is a plain file. An agent that reads them, or writes the settings
  file, goes around the checks above that sit in the server. The CLI also mints its own session
  from local state. The two-step approval, the settings scope and `humanOnly` protect against an
  agent using Houston's APIs, not against one acting as your operating-system user directly.
- **"A person's client" means a session with the permission to operate terminals.** The app and
  paired devices have it; MCP and CLI sessions do not. It is not proof of a person at the keyboard.
- **Pending approval requests live in memory** and are lost on restart.
- The server's `stripTypeScriptTypes` prints a one-time experimental warning on first use.
