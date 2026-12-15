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

## Turn workflows on

Set `workflowsEnabled` to `true` in the settings. While it is off, no run advances, no file in the
workflows folder is read, no webhook is served and nothing is polled. Turning it back on resumes
the unfinished runs.

Two further settings narrow what a running engine may do. Each defaults to **off** and is checked
on every call, so a change takes effect at once:

| Setting                       | Off means                                                             |
| ----------------------------- | --------------------------------------------------------------------- |
| `workflowWebhooksEnabled`     | No webhook URL is served and nothing starts from outside the machine. |
| `workflowForgePollingEnabled` | Houston does not contact GitHub for issue and pull request triggers.  |

`workflowSkippedRunsKept` (default 500) is how many skipped top-level runs are kept per workflow;
older ones are deleted. `workflowMaxRuntimeMode` (default none) is the most an agent step may ask
for when it starts a thread; see [Agent steps](#agent-steps).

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

Approval takes two steps, and the second is yours alone:

1. `houston workflow approve` (or the `request_approval` action of the MCP tool) asks the server
   for the approval of the exact hash you read. Nothing is approved yet. The server answers with
   a one-time code such as `K7QM-3WXD`, valid for 10 minutes, and the command prints
   `Confirm in Houston with code K7QM-3WXD`.
2. A Houston client a person uses confirms it: the `houston.workflow.approve` call with the file,
   the hash and the code. It needs the permission to operate terminals, which no MCP tool or CLI
   session has. A wrong code counts against 5 tries and ends the request; an asked-for approval
   that the file has outgrown (its hash changed) is refused. At most 64 requests wait at once,
   and they are kept in memory, so a restart drops them.

The app has no confirmation screen in this release. Until it does, confirming needs a client that
calls `houston.workflow.approve`.

- **Approved**: the file runs, from the content you approved, held in memory.
- **Changed**: the file on disk differs from what you approved. The last approved version keeps
  running until you approve the new hash.
- **Pending**: the file was never approved. It is not loaded, not even its top-level code.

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
- `invoke` starts another workflow and waits for it.
- `agent` runs a thread. It accepts `workspace`, `runtimeMode`, `interactionMode`, `title`,
  `returns` (a schema the answer is checked against) and
  `model: { instanceId, model, options }` to pick any configured provider. A provider that is not
  configured, disabled or not installed, or that cannot return a checked result, is refused: the
  run pauses and its detail names the provider and what it lacks.
- Triggers are `every`, `daily`, `webhook`, `issues.opened` and `pullRequests.opened`.
- `pullRequests.wait(name, { until: "checks" })` reads the checks the host lists at that moment.
  The host reports no placeholder for a required check that has not started, so right after a push
  a pull request can read `passing` before a required check reports, and `none` counts only once
  no check has been listed for two minutes. A workflow that must not act before a given check
  reports should wait for it by name in its own step.

### Agent steps

A step that starts a thread gets the project's own default runtime mode. It may ask for another
with `runtimeMode`, up to the project's default or the `workflowMaxRuntimeMode` setting, whichever
is higher; a step that asks for more is refused with the mode asked for, the project's default and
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

Agents use the `houston_workflow_run` MCP tool for the same actions. It is hidden from threads,
and its writes need a caller with full access. It is not `houston_workflow_stop`, which stops a
Claude sub-agent workflow. The tool can list approvals, read what a file would run (`approval`)
and ask for an approval, but it cannot give one. It does show the file's text to its caller.

The Workflows page in the app is not part of this release; use the commands above.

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
- A `daily` trigger is skipped if the server was offline more than 10 minutes past its time.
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
