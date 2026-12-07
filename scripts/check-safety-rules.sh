#!/usr/bin/env bash
# Mechanical half of the hard rules: process selection by pattern and the host
# keyring daemon. Each rule names its allowlist; --self-test proves each fires.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

code_globs=('*.sh' '*.ps1' '*.mjs' '*.cjs' '*.js' '*.ts' '*.tsx' '*.rs' '*.py' '*.yml' '*.yaml' '*.json' '*.jsonc')

# rule id % regex % allowed paths (regex) % what to do instead
rules=(
  "pattern-kill%\\b(pkill|killall|pgrep)\\b%^(scripts/check-safety-rules\\.sh|knip\\.jsonc|apps/desktop/scripts/dev-electron\\.mjs)$%stop a server only by the PID its channel's server-runtime.json names"
  "keyring-daemon%gnome-keyring-daemon%^(scripts/check-safety-rules\\.sh|scripts/with-test-keyring\\.sh)$%run Secret Service tests through scripts/with-test-keyring.sh; never start the user's keyring daemon"
)

scan() {
  local root="$1" fail=0 rule id regex allow fix hits
  for rule in "${rules[@]}"; do
    IFS='%' read -r id regex allow fix <<<"$rule"
    hits="$(cd "$root" && git grep -nIE "$regex" -- "${code_globs[@]}" ':!**/node_modules/**' ':!**/fixtures/**' 2>/dev/null \
      | grep -vE "^[^:]+:[0-9]+:[[:space:]]*(//|#|\\*)" \
      | awk -F: -v allow="$allow" '$1 !~ allow' || true)"
    if [ -n "$hits" ]; then
      echo "FAIL: $id: $(wc -l <<<"$hits") hit(s); expected 0 outside the allowlist. Instead: $fix" >&2
      echo "$hits" >&2
      fail=1
    fi
  done
  return "$fail"
}

if [ "${1:-}" = "--self-test" ]; then
  fixture="$(mktemp -d)"
  trap 'rm -r "$fixture"' EXIT
  git -C "$fixture" init -q
  for rule in "${rules[@]}"; do
    IFS='%' read -r id _ _ _ <<<"$rule"
    case "$id" in
      pattern-kill) printf 'spawnSync("pkill", ["-f", "houston"]);\n' > "$fixture/bad.ts" ;;
      keyring-daemon) printf 'gnome-keyring-daemon --unlock\n' > "$fixture/bad.sh" ;;
    esac
    git -C "$fixture" add -- "$(cd "$fixture" && ls bad.*)"
    if scan "$fixture" 2>/dev/null; then
      echo "FAIL: self-test: rule $id did not fire on its bad fixture" >&2
      exit 1
    fi
    git -C "$fixture" rm -q --cached bad.* && rm "$fixture"/bad.*
  done
  echo "ok: every safety rule fires on its bad fixture"
  exit 0
fi

scan . && echo "ok: no pattern kills or keyring-daemon starts outside their allowlists"
