#!/usr/bin/env bash
# Runs the whole test suite on Linux (Chromium and Firefox ESR) in a container: test/e2e/docker.sh [run.mjs args]
# The repo is mounted read-only and copied inside, so nothing is written to your checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
args=("$@"); [ ${#args[@]} -eq 0 ] && args=(brave firefox)
docker build -q -t markbridge-e2e -f test/e2e/Dockerfile test/e2e >/dev/null
docker run --rm -e E2E_SLOW=3 -v "$PWD":/src:ro markbridge-e2e bash -c '
  set -e
  cp -r /src/. /app && cd /app && rm -rf node_modules
  npm ci --silent && npm i --no-save --silent puppeteer-core
  node --test test/ 2>&1 | grep -E "^ℹ (pass|fail)"
  nvim --headless -u NONE -l test/merge_spec.lua 2>&1 | tail -1
  nvim --headless -u NONE -l test/server_spec.lua 2>&1 | tail -1
  node test/e2e/run.mjs "$@"
' _ "${args[@]}"
