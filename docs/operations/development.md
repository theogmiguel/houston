# Development

The WSL2 testbed is [linux-testbed](linux-testbed.md); CI is [`ci.yml`](../../.github/workflows/ci.yml).

## First checkout

Linux, on Debian/Ubuntu (another distribution's package names differ):

1. Rust via rustup (`https://rustup.rs`) for the native helper crates.
2. System packages:

   ```sh
   sudo apt-get install -y \
     build-essential pkg-config libfuse2 xz-utils binutils \
     gnome-keyring dbus-x11 minisign libxkbcommon-dev libwayland-dev
   ```

   `libfuse2`, `xz-utils` and `binutils` are only needed to bundle the AppImage and deb; Ubuntu
   22.04 is the release baseline and names the FUSE 2 runtime `libfuse2`.
   `libxkbcommon-dev` and `libwayland-dev` build the snap-shot crates under `native/`.

Windows: Windows 10 or 11 on x86_64, the Rust MSVC toolchain, Visual Studio C++ build tools, a
Windows SDK, Git for Windows, Node.js and pnpm. Run `./scripts/dev.ps1` from PowerShell.

Close the existing window for a channel before relaunching `./scripts/dev.sh`: a second launch
focuses the running instance instead of loading the rebuilt renderer.

## Channels

- A named channel's directory is `~/.houston-<name>`; its name must match
  `^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$` (mirrors `paths.rs::validate_channel`).
- Never point a development server at `~/.houston`, and never pass `--channel release` unless you
  mean to drive the installed app's own server.
- A v1 install's state under the channel directory is never written by v2: the host's start-up
  cleanup reads it only to stand down while a v1 daemon of the same channel runs, then removes
  that channel's v1 hook entries from the agent CLI configs. The `houston` MCP entries v1 shared
  across channels leave only while no other channel's v1 daemon runs.

## Custom frontend plugin

`desktopFrontendPlugin` in `apps/web/vite/desktopFrontend.ts` lets the desktop app load a
checkout's dev server as its frontend (see `docs/user/custom-frontends.md`). It signs every
response with a per-checkout key kept in `~/.houston-dev/frontend-keys`, outside the served tree
and outside `~/.houston`, and prints the key's fingerprint when the desktop connects.

## Disk usage

Never run two Cargo workloads concurrently, shielded or not: `scripts/oom-shield.sh` bounds one
scope and serializes only shielded runs.

Every checkout and worktree has its own `target/`, which only grows.

- `scripts/sweep-targets.sh` prunes them; it needs `cargo install cargo-sweep`.
- Agent worktrees build and test the dev profile only; `--release` belongs to the main checkout
  when packaging. Remove an agent worktree once its branch is integrated.
- A shared `build.build-dir` (Cargo 1.91+) in your user config moves the intermediates out of each
  `target/`; set it outside the repository, on the same filesystem as the checkouts.

## Checks

### Full gate commands

The commands are in `.github/workflows/ci.yml`. Safety scripts are `scripts/check-*.sh`, run in its
`static` job.

Native crates (`apps/desktop/native/houston-v1-cleanup`, `native/kde-snap-shot`,
`native/hyprland-snap-shot`) are independent; run `cargo fmt --all --check`,
`cargo clippy --all-targets -- -D warnings` and `cargo test -- --test-threads=3` in each.

## Performance profiling

Five manual harnesses measure startup, rendering, stream-event, terminal-input and markdown
cost before and after a change. Numbers without a scenario and a command do not count; record the machine load
alongside any timed figure, and do not freeze figures taken on a loaded machine as targets.

| Tool                   | Command                                                                                                                        | Reports                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch profiler        | `node scripts/profile-startup.mjs`                                                                                             | Server spawn to runtime record to HTTP answer; with a built desktop host, the cold-start split (window, first paint, composer, server ready). `--idle` samples idle CPU/RSS. |
| Render report          | `node scripts/render-metrics.ts`                                                                                               | React commits and component renders per scenario in `apps/web/test/*.renders.tsx`.                                                                                           |
| Stream-event benchmark | `HOUSTON_PERF_EVENTS=2000 pnpm --filter @houston-app/cli exec vp test run src/orchestration-v2/StreamEventPerformance.test.ts` | Microseconds and transactions per `message.updated` event through the store, projection and wire encode over an in-memory SQLite database (no disk sync).                    |
| Streaming markdown     | `pnpm bench:markdown --runs 10 --out DIR`                                                                                      | Total and last-delta milliseconds for many paragraphs, one paragraph and a long table; a failed browser start is retried once.                                               |
| Terminal latency       | `scripts/with-test-keyring.sh node scripts/measure-terminal-latency.ts --out DIR` (Linux; plain `node` on Windows)             | Keystroke-to-paint p50/p95 for the terminal drawer, idle and under load, plus the per-segment split with `--segments`.                                                       |

The launch profiler needs a built server (`pnpm build`) for its server phases. The desktop
part also needs a built host and the Electron runtime
(`pnpm --filter @houston-app/desktop exec node scripts/ensure-electron-runtime.mjs`); it
opens a window on the live display and runs only under the throwaway keyring wrapper:
`scripts/with-test-keyring.sh node scripts/profile-startup.mjs`. The host writes startup
marks only when `HOUSTON_STARTUP_PROFILE_DIR` is set, and the marks stay on the machine.

**Platforms.** The render report, the stream-event benchmark and the streaming-markdown
benchmark run on Linux and Windows. The render report and the markdown runner spawn
`pnpm.cmd` through a shell on Windows (mirroring `scripts/check-changed.ts`); the render
report rejects a `--file` value containing shell metacharacters there instead of quoting
it (a drive letter's `:` is accepted). The launch profiler's `--server-only` mode runs on
both (on Windows its children are not detached, run hidden, and the tree is ended with
`taskkill /T /F /PID` by the spawned child's own PID); its desktop cold-start and `--idle`
modes read `/proc` and are Linux-only — on other platforms they refuse by name and point
at `--server-only`. `--electron-only` skips the server scenarios and measures only the
desktop cold start.

**Isolation.** Every profiler mode (server, `--idle` and desktop) points `HOUSTON_HOME`,
`HOME` and the XDG directories (including `XDG_STATE_HOME`) — and, on Windows,
`USERPROFILE`, `APPDATA` and `LOCALAPPDATA` — at directories under the run's own
temporary root, clears inherited provider-home overrides (`CLAUDE_CONFIG_DIR`,
`CODEX_HOME`, `NODE_COMPILE_CACHE`, `ZDOTDIR`, the Claude plugin cache), and never reads
`~/.houston` or the release channel. A first-launch run gets a fresh root per run, so its
server compile cache (under `XDG_CACHE_HOME`) is cold; relaunch runs reuse one warm root.
The server and `--idle` children get a private `XDG_RUNTIME_DIR` and a bus address that
does not lead to the session bus. The desktop host runs only under
`scripts/with-test-keyring.sh` and refuses by name otherwise: that wrapper provides a
private session bus and a throwaway Secret Service, and the host is launched with
`--password-store=gnome-libsecret`, so neither Chromium's OSCrypt nor the host's keychain
reaches the user's keyring. The wrapper hides the display from the keyring daemon, and the
profiler passes it back to Electron (a relative `WAYLAND_DISPLAY` is resolved against the
session runtime dir). The profiler signals only the processes it spawned itself, by those
children's own PIDs, never a process found by name or pattern; on SIGINT/SIGTERM it stops
the tracked children, removes the temporary roots and exits 130. Reports go to stdout, a
temporary directory, or the file or directory named with `--json`, `--out` or `--out DIR`.
On a machine without a display, use `--server-only`.

**Terminal latency.** On Linux, `scripts/with-test-keyring.sh node scripts/measure-terminal-latency.ts
--out DIR` (on Windows, `node scripts/measure-terminal-latency.ts --out DIR`: the temporary
profile is the keyring wrapper's named equivalent) launches the built desktop app on a throwaway
root and types a fixed script into a real drawer terminal over the server PTY. Three visible
drawer splits running a fixed Node load program exist in both scenarios - idle shells before the
idle run, the load program for the loaded one - so idle and loaded share the drawer geometry;
`--load-threads` below 3 reduces them. Paint is the first animation frame where both the
pre-keystroke cursor cell and the cell to its right changed on the canvas, read in a task posted
after that frame's rendering, so the stamped frame is the one that drew the echo. The paint stamp
is the frame's begin timestamp, not when the echo arrived: under continuous rendering the echo can
land after a frame began but before it drew, so the read-task time is recorded beside it as an
upper bound. Total is paint minus the keydown timestamp, and a keystroke whose echo misses within
one second is counted as a miss and excluded from the percentiles. Each measured key is sent after
a seeded random delay inside the frame period (the seed is in the report), so the sample is not
locked to the frame clock. `prefers-reduced-motion: reduce` is emulated so the cursor is steady,
and the run refuses if the emulation does not take. The JSON report carries the build identity
(HEAD, a `-dirty` describe, and each bundle's mtime), OS, CPU, RAM, the load sample taken before
the run (plus the post-run one), mean frame interval, device pixel ratio, drawer geometry and each
scenario's program, so two platforms are comparable. The load is the one-minute average on Linux;
elsewhere it is the CPU busy share over a one-second sample. `--segments` adds keydown to write
acceptance, acceptance to the first echoed chunk, echoed chunk to the terminal core write, and
core write to paint, with p50/p95 per segment and the paint read time as its upper bound.
`--shell default` adds a labelled scenario at the platform shell prompt (Ctrl+U for bash, Escape
for PowerShell/PSReadLine); it needs a free pane, so it allows at most two load splits. At most
three load splits exist: a terminal group holds four panes including the measured one. Without
`--out` the report goes to a temporary `.json` file outside the run root and its path is printed. The manual `terminal-latency` workflow runs the harness on
`windows-latest` and `ubuntu-latest` and uploads the reports; a Windows number is never inferred
from a Linux run.

The markdown runner raises Vitest's iframe startup window to 180 s and retries a failed
start once. `HOUSTON_PERF_EVENTS` is kept by the test-environment sanitizer in
`packages/shared/src/testing/providerEnv.ts`, so the stream-event command reaches the
benchmark instead of being stripped with provider credentials.

### App-level gates

`scripts/measure-app.ts` measures the built app (`pnpm build:desktop`) while a scripted local
ACP agent stands in for the provider: no account, network or real agent CLI. Each gate is one
command and prints a JSON report with the commit, load, power source, sample count, median and
p95. Linux only.

| Gate | Command                                                       | Reports                                                                                  | About   |
| ---- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------- |
| P2   | `scripts/with-test-keyring.sh node scripts/measure-app.ts p2` | Renderer CPU while a 30 KB reply arrives at 20 deltas/s, window 1440x900.                | 1 min   |
| P3   | `scripts/with-test-keyring.sh node scripts/measure-app.ts p3` | Event Timing of 20 keys/s typed into the composer during that stream.                    | 1.5 min |
| P4   | `node scripts/measure-app.ts p4`                              | Server process CPU with four such streams, no window. `--replies 20` runs ten minutes.   | 1.5 min |
| P5   | `scripts/with-test-keyring.sh node scripts/measure-app.ts p5` | Click to first painted message of a 60-turn thread among 151, after a reload, then warm. | 2.5 min |
| P7   | `scripts/with-test-keyring.sh node scripts/measure-app.ts p7` | Memory left by agents working in five chats drawn in hidden tabs.                        | 5 min   |

CPU is percent of one core over one-second samples of one process, so P2 excludes the GPU and
main processes (reported beside it) and P4 excludes the agents and any git child. The server
forwards assistant text in the default `paragraph` mode, so the renderer updates less often than
the agent sends. P5 reuses the [SQLite load test](#sqlite-load-test)'s 1x database, which takes
about two minutes to build the first time. The desktop gates open a window on the live display;
a window that is hidden or not 1440x900 fails the run. `--items 1200` replaces the reply of P2,
P3 and P4 with one long turn, about five minutes, of commands, edits, reasoning and short
messages, and the report gives the median CPU of each quarter, so a turn that gets slower as it
grows shows. Every run uses a new temporary root and an environment built from nothing. Run one
gate at a time: they share the CPU and scan the same ports. A run at a load of 6 or more, or on
battery at its start or its end, says `directionalOnly` and is not a baseline: on one laptop,
the gates read 1.3 to 2.3 times worse on battery.

P7 forces a collection before each reading and reports the DOM nodes alive against those in
the document, listeners, JavaScript and embedder heap, and the renderer's PSS plus swap by
mapping: `domAndLayout` is Blink's heap, `javascriptAndBuffers` the JavaScript heap with its
array buffers and wasm. Its headline is the nodes alive and not in the document that were
gained per 1,000 items streamed while hidden. It has no threshold: a healthy build stays near 0
and a leak grows with the items, though not in proportion, so compare runs only at the same
`--items`, which sets how many each hidden chat gets (1000). P7
prints its readings and headline in place of a median and p95.

## SQLite load test

`apps/server/scripts/db-load/` times the server's hot-path queries on databases scaled from one
heavy user's history. Run it from `apps/server` on an idle machine:

```bash
pnpm bench:db-load run --scales 1,10,100 --label before --out <dir>
pnpm bench:db-load compare --before <dir>/results.json --after <dir2>/results.json --out <dir3>
pnpm bench:db-load report --results <dir>/results.json
pnpm bench:db-load ab --a <before checkout> --b <after checkout> --scales 1,10,100 --out <dir>
```

- `ab` is the before/after measurement: it alternates the two checkouts in ABBA blocks so both see
  the same machine state. Each side measures its own copy of the databases, so one side's
  migrations never reach the other's. Both checkouts need this suite and the same generator
  version.
- A unit takes about 170 MB and 90 seconds; 100x needs about 18 GB and an hour. 1000x needs more
  disk than a workstation usually has, so reports project it from the fit.
- Maintenance passes run in a rolled-back transaction; stream writes re-write an existing item,
  so each run adds a few hundred events to a reused database.

## Local-model evals

`scripts/evals/local-models/mcp-tool-use/run.ts` is a manual tool for comparing how Pi, Codex and
OpenCode behave on one local model. It is never run by CI or by `pnpm test`; its unit tests
(`local-harnesses.test.ts`) replay fixtures and make no model calls.

```sh
node scripts/evals/local-models/mcp-tool-use/run.ts \
  --base-url http://localhost:8888/v1 --model GLM-5.3-Flash \
  --harness pi,codex,opencode --samples 1 --out /tmp/local-models
```

Refresh the recorded captures in `templates/` with `capture-local.ts codex` or
`capture-local.ts opencode`, which use a scripted model stub and this checkout's MCP stub (no GPU,
no cloud model). Read a refreshed template before committing it.

## Desktop artifacts

`pnpm dist:desktop:linux`, `pnpm dist:desktop:win` and `scripts/build-desktop-artifact.ts` write to
`release/`; `./scripts/install-desktop.sh` installs the AppImage locally. The Windows installer
is not Authenticode-signed unless the release's Azure signing secrets are set
([release](release.md#windows-signing)).
