# Houston contributor instructions

Houston is mission control for coding agents. An Electron host starts a TypeScript server
(`apps/server`) per channel; the renderer (`apps/web`) is only a client, so closing the window
never stops a run. CI enforces formatting, lint, PR titles, release notes, a test in every fix,
version manifests, baselines, comment hygiene and the doc tree; this file holds only what no
check can catch.

## Never do these

You may be running inside the installed release: check `HOUSTON_SESSION` before anything that
could affect the pane hosting you.

1. Stop a server only by the PID its channel's `server-runtime.json` names. Host code signals
   processes only through `crate::sys::pid`.
2. Never point a development server at `~/.houston` or `~/.houston/v2`; use `--channel release`
   only when told to. Tests use temporary directories, never the real home.
3. Keep the server ownership lock: a second server for one base directory exits.
4. Never touch the host keyring. Server tests use the in-memory secret store; Secret Service tests
   run through `scripts/with-test-keyring.sh`.
5. Git run for the user neutralises configuration that reaches outside their worktree
   (`rebase.updateRefs`, `push.followTags`, hooks, signing, submodule recursion), pushes only with
   a lease to branches the server owns, and leaves their checkout byte-identical.
6. Never write v1 state under `~/.houston`; the import reads v1's `houston.db` read-only.
7. Changes to an agent CLI's configuration are reversible managed-marker blocks; `~/.claude.json`
   changes only through `claude mcp`.

## Product rules

- Secrets live in the secret store only, never in the database, logs, traces, errors, RPC replies
  or stream events. Telemetry never carries source, prompts, responses, file contents,
  credentials or paths.
- A feature that sends data off the machine can be turned off, sends nothing while off, and is
  listed in `docs/user/privacy.md` before it ships.
- Agent status comes from each provider's structured stream, never from terminal output.
- Text from GitHub, Notion, Slack or imported files is bounded and attributed before it reaches a
  prompt. A read-only thread runs in the provider's read-only sandbox with no user MCP servers.
- Houston's code sits under `houston/` directories, with `houston.*` RPC names and the Houston
  migration track, so upstream syncs stay cheap. Wire types live in `packages/contracts`.
- A change reaches every provider (a refusal names the provider and the missing capability), Linux
  and Windows, and the `docs/user/` page when usage changes.

## Verifying

- Focused tests: `pnpm --filter <package> exec vp test run <files>`. A filter or `-t` that matches
  nothing exits 0; confirm with `--reporter=verbose` that the test ran.
- A bug fix carries a regression test that fails before the fix.
- Before a push: `pnpm check:changed`.
- Code that reaches a provider, GitHub, Notion, Slack or the secret store runs against replay
  fixtures and fakes, never the real service.
- Native crates (`apps/desktop/native`, `native`): `cargo fmt`, `cargo clippy --all-targets -- -D
  warnings`, `cargo test`. On Linux wrap heavy builds in `scripts/oom-shield.sh` with `-j 3`;
  never run Cargo workloads concurrently.
