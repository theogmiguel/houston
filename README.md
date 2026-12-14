<p align="center">
  <img src="assets/prod/houston-black-web-apple-touch-180.png" width="80" height="80" alt="Houston logo" />
</p>

<h1 align="center">Houston</h1>

<p align="center"><strong>Mission control for coding agents.</strong></p>

<p align="center">
  <img src=".github/assets/houston-hero.png" width="100%" alt="Houston with a thread next to the diff of its changes" />
</p>

Houston runs coding agents in persistent threads served by a local server. Agent runs
continue when the window closes, and agents can delegate work to other threads through the
server's orchestration tools.

[Download Houston](https://github.com/theogmiguel/houston/releases) ·
[Documentation](docs/README.md) · [Contributing](#contributing)

## Why Houston

- **Persistent threads.** Closing the window leaves Houston in the tray with its agents
  running. Threads and their history survive restarts.
- **Workspaces.** Arrange threads and their surfaces in columns, panes and tabs; shortcuts, find
  and actions follow the focused pane.
- **Agent orchestration.** An agent can start, message and wait for other threads through
  the server's orchestration tools, and delegate work in managed Git worktrees.
- **Tasks.** Keep a backlog per project, start tasks in isolated worktrees and review the
  result before marking work complete. Issues, Notion and Slack requests can feed it.
- **Workspace tools.** Git changes, files, an editor, a browser and pull requests open in the
  right panel next to the thread. Pull requests include a local merge queue.
- **Session insights.** Thread status, notifications and usage estimates help track work.
- **Local by default.** Houston needs no account. Session state stays on your machine, and
  secrets managed by Houston are kept in files only your user can read.

## Supported agents

Houston runs threads with Claude, Codex, Cursor, Grok, fx, OpenCode, Antigravity, Muse Code,
Pi and agents discovered through the ACP registry, when their executable is installed.
Provider installation and authentication remain the provider's responsibility; see the
[installation guide](docs/user/install.md#providers).

## Install

Download the current release from [GitHub Releases](https://github.com/theogmiguel/houston/releases).

| Platform       | Official artifacts | Support baseline    |
| -------------- | ------------------ | ------------------- |
| Linux x86_64   | AppImage, `.deb`   | glibc 2.35 or newer |
| Linux ARM64    | AppImage, `.deb`   | glibc 2.35 or newer |
| Windows x86_64 | NSIS `.exe`        | Windows 10 or 11    |
| macOS ARM64    | `.dmg`             | macOS 12 or newer   |
| macOS x86_64   | `.dmg`             | macOS 12 or newer   |

Windows ARM64 does not have an official build yet. Alpine, NixOS, BSD and other
non-glibc environments do not receive official packages; community or source builds are
best effort.

The Windows installer is not Authenticode-signed, so SmartScreen may warn on first launch.
The macOS app is not notarized, so its first launch needs **Open Anyway** and its updates
are manual; see the [installation guide](docs/user/install.md#macos).
Updates are verified against the release's checksums before installation.
Some features have platform-specific limits; see the
[installation guide](docs/user/install.md#platform-differences) for the supported paths.

For source builds, prerequisites and platform-specific commands, follow
[`docs/operations/development.md`](docs/operations/development.md).

## How it works

The desktop app starts, or attaches to, a TypeScript server for its channel and
talks to it over one authenticated WebSocket. The server owns threads, provider adapters,
local state and the orchestration tools; agent status comes from each provider's structured
stream. Closing the window removes the client; it does not stop the server or its agent runs.
Quitting Houston stops the server it started.

## Privacy and updates

Houston is local by default, not offline. Agent CLIs, Git and GitHub operations, browser and MCP
integrations and model downloads use their respective network services when invoked. Houston needs
no account; [Privacy and diagnostics](docs/user/privacy.md) describes usage and crash data. Its
background update check queries GitHub, can be disabled, and never installs without an explicit click.

## Documentation

The [documentation index](docs/README.md) explains how to read the docs for an installed
release or the current source.

- [Install Houston and configure providers](docs/user/install.md)
- [Work with threads and workspaces](docs/user/threads-and-workspaces.md)
- [Manage tasks and agent work](docs/user/tasks.md)
- [Inspect Git changes and pull requests](docs/user/changes.md)
- [Configure notifications](docs/user/notifications.md)
- [Inspect token usage and estimated costs](docs/user/usage.md)
- [Connect machines and task sources](docs/user/connections.md)
- [Update an installed release](docs/user/updating.md)
- [Browse the complete documentation index](docs/README.md)

## Contributing

Contributions are welcome. [`AGENTS.md`](AGENTS.md) holds the rules no check enforces; CI
enforces the rest. Feature proposals belong in the
[Ideas discussion](https://github.com/theogmiguel/houston/discussions/categories/ideas).

## License

Houston is licensed under Apache-2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
The licence does not grant rights to the Houston name or marks.
