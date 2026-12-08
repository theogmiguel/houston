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
