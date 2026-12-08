#!/usr/bin/env bash
# Formats the file an agent just wrote, so CI's changed-file format check never sees it unformatted.

set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
file="$(jq -r '.tool_input.file_path // empty' 2>/dev/null)"
[ -n "$file" ] || exit 0

case "$file" in
  *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.mts|*.cts|*.json|*.jsonc|*.css|*.md|*.yml|*.yaml) ;;
  *) exit 0 ;;
esac

cd "$repo_root" && pnpm exec vp fmt --no-error-on-unmatched-pattern "$file" >/dev/null 2>&1
exit 0
