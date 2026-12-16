#!/usr/bin/env bash
# Runs every *.test.js in this folder against the app on APP_URL (default http://127.0.0.1:3000).
set -uo pipefail
cd "$(dirname "$0")"
fail=0
for t in *.test.js; do
  echo "=== $t"
  node "$t" || fail=1
done
exit $fail
