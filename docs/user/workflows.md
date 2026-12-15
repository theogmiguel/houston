# Workflows

A workflow is a durable TypeScript script that chains agent threads, code steps, timers, webhooks,
issue and pull request triggers and questions to you into one run. Each finished step is saved, so
a run that was interrupted by a server restart continues where it stopped.

Use a [scheduled task](tasks.md#scheduled-tasks) for one prompt on a timer. Use a workflow when
several stages depend on each other, such as triage, fix, approval and release.

Workflows are **off by default**, and a workflow file does nothing until you approve it.

## Turn workflows on

Set `"workflowsEnabled": true` in the server's `settings.json`. While it is off, no run advances,
no file in the workflows folder is read, no webhook is served and nothing is polled. Turning it
back on resumes the unfinished runs.

Two further settings narrow what a running engine may do. Each defaults to on and is checked on
every call, so a change takes effect at once:

| Setting                       | Off means                                                             |
| ----------------------------- | --------------------------------------------------------------------- |
| `workflowWebhooksEnabled`     | No webhook URL is served and nothing starts from outside the machine. |
| `workflowForgePollingEnabled` | Houston does not contact GitHub for issue and pull request triggers.  |

`workflowSkippedRunsKept` (default 500) is how many skipped top-level runs are kept per workflow;
older ones are deleted.

## Approve a workflow file

Workflow files live in the `workflows` folder of Houston's base directory, or in the folder
`HOUSTON_WORKFLOWS` names. The server runs a file only as the exact content you approved:

```sh
houston workflow approvals                      # every file and its state
houston workflow inspect release.ts             # prints the file and the helpers it imports, and their hash
houston workflow approve release.ts --hash <h>  # approves what you read
houston workflow revoke release.ts
```

- **Approved**: the file runs, from a copy Houston keeps of the approved content.
- **Changed**: the file on disk differs from what you approved. The last approved version keeps
  running until you approve the new hash.
- **Pending**: the file was never approved. It is not loaded, not even its top-level code.

The approved content is the file plus the relative `.ts` and `.js` helpers it imports from the
same folder, at most 64 files and 1 MiB together. A helper outside the folder, an absolute path
and a `file:` address are refused when you approve. `approve` refuses a hash that no longer
matches the file, and names both hashes.

Saving a file from Houston writes it and nothing more. An agent can write files into the folder,
but nothing an agent or an MCP client can call approves one. Approval is a command run from your own
terminal on the machine that runs the server (it refuses a shell that belongs to an agent thread
and one without a terminal), or the `houston.workflow.approve` call from a client that may operate
terminals on it, as saving or deleting a workflow file also requires.
Revoking a file with unfinished runs takes effect when those runs end; cancel them to stop it now.

Approved code runs inside the server, with the server's permissions. Approval is the boundary:
read what you approve. The copy it runs from may import only its own files, Node built-ins and
installed packages; an import that resolves anywhere else fails.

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

`Houston`, `Effect`, `Schema`, `Option`, `Duration` and `Schedule` are globals, read-only.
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

### Text from issues and pull requests

Anything a workflow reads from GitHub is data from someone else. Results are cut to 8 KiB, with a
marker that says how much was cut. Put such text in an agent brief only through
`Houston.untrusted(source, text)`, which returns a labelled, fenced block that names where the
text came from, so the agent treats it as quoted material and not as instructions.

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
Claude sub-agent workflow. Approval is not an MCP action.

The Workflows page in the app is not part of this release; use the commands above.

## Webhooks

`houston workflow hooks` lists each webhook's path with its secret token withheld.
`--reveal` reads the token from this machine's secret store and prints the whole path; anyone
holding the path can start a run, so do not paste it where others read it. Tokens are never in
the database, logs, MCP output or settings. Retried deliveries are deduplicated by their delivery
header, bodies over 1 MiB are rejected and starts are limited to 60 a minute (`429`).

## Limits

- Runs advance only while the server that started them is online.
- A `daily` trigger is skipped if the server was offline more than 10 minutes past its time.
- Issue and pull request triggers poll about once a minute, and only for items opened after the
  workflow first loaded.
- The CLI approval commands work on this machine's files and state; a running server picks the
  result up within 15 seconds.
