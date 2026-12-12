# Linux testbed (WSL2)

The Linux native helper crates never compile on a Windows host; only a Linux compile catches a
break there. `scripts/linux-vm.sh` drives a WSL2 clone for that (usage in the script header).

- `bash -lc` is not enough: Ubuntu's `~/.bashrc` early-returns for non-interactive shells before
  the cargo and pnpm exports.
- Multi-line or `$(...)` commands passed as an inline argv string corrupt across the Windows to
  WSL hop, and a `cd` can report success while later commands run as if it had not. Commands go
  over stdin into a file that is sourced.
- WSLg maps no GPU, so `app` runs the AppImage with `--no-sandbox` on software rendering.
  libEGL/MESA warnings are expected noise. Never measure UI performance in this VM.
- `sync` pulls from GitHub; the VM cannot see uncommitted Windows-side work, so push first.
  `sync --force` discards uncommitted changes in the VM clone.
- `gate` runs only a subset of CI's safety scripts. Passing it does not establish that the
  complete CI gate passes; use the safety scripts in `.github/workflows/ci.yml`'s `static` job
  before integration or a release.
- Host keychain tests: the shield (`oom-shield.sh`, which needs the real session bus via
  `systemd-run --user`) wraps `dbus-run-session`, which replaces the bus with a private one.
  The reverse order cannot reach the user manager.
- The `app` window surfaces on the Windows desktop through WSLg and is not visible to
  `wmctrl` or `xwininfo`.
