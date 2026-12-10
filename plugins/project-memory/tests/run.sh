#!/usr/bin/env sh
# Runs every test suite with bun. Exits non-zero if any suite fails.
cd "$(dirname "$0")" || exit 1
status=0
for suite in main limits refresh date-import fixes rollout claude-memory block hints; do
  echo "== $suite"
  bun "$suite.ts" || status=1
done
if [ "$status" -ne 0 ]; then echo "Some suites failed."; fi
exit "$status"
