# Houston docs

Documentation for using and contributing to Houston on Linux and Windows.

Documentation on `main` follows the current source, including changes awaiting a release.
For an installed build, use the documentation at its version tag from the
[releases page](https://github.com/theogmiguel/houston/releases).

## Using Houston

- [Installing Houston](user/install.md) — requirements, the desktop app, providers and first
  run
- [Threads and workspaces](user/threads-and-workspaces.md) — projects, threads, workspaces, the
  sidebar and agent-to-agent work
- [The right panel](user/right-panel.md) — Files, Diff, Browser, pull requests, side chat and
  the browser's consent model
- [Agent status](user/agent-status.md) — how Houston reports agent state and provider
  readiness
- [Context](user/context.md) — where a thread's context use is shown, and what it reads
- [Tasks](user/tasks.md) — the queue, projects, sources, planning and handback
- [Workflows](user/workflows.md) — durable multi-step scripts, and approving a workflow file
- [Settings](user/settings.md) — every settings page and what it controls
- [Environments and task sources](user/connections.md) — machines, access, Slack, Notion
  issues, Notion and secrets
- [Remote access](user/remote-access.md) — the environments map and linking several machines
- [Secrets](user/secrets.md) — secret providers, references and agent secret requests
- [Changes](user/changes.md) — the Git surface, branches, worktrees and stashes
- [Pull requests](user/pull-requests.md) — requests, review, checks and the merge queue
- [Usage](user/usage.md) — token, cost and limit figures, and what they do not cover
- [Keybindings](user/keybindings.md) — defaults, conditions and terminal keys
- [Dictation](user/dictation.md) — voice input, the speech model download and where audio goes
- [Appearance](user/appearance.md) — themes, typography, chat and diff settings
- [Custom frontends](user/custom-frontends.md) — run the desktop app on a build folder or a Vite
  server, and how it is trusted
- [Notifications](user/notifications.md) — thread and in-app notices
- [Updating Houston](user/updating.md) — the update check, and the one-time Houston 1 import
- [Privacy and diagnostics](user/privacy.md) — what leaves the machine, usage and crash data,
  and exporting diagnostics

## Working on Houston

Start with the [development runbook](operations/development.md). The rules that bind a change
and that no check enforces are in [`AGENTS.md`](../AGENTS.md).

### Runbooks

- [Development](operations/development.md) — first checkout, channels, `dev.sh`, the gates,
  desktop artifacts
- [Release](operations/release.md) — versions, tags, the draft release, install
- [Linux testbed](operations/linux-testbed.md) — the VM from a Windows host

What changed for a user is in each release's generated notes on the
[releases page](https://github.com/theogmiguel/houston/releases).
