#!/usr/bin/env sh
# Pi coding agent launcher for Paseo (Linux & macOS).
# Prefers Paseo-pinned Node 24 runtime when installed; falls back to node on PATH.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_DIR="${RUNTIME_DIR:-$(dirname "$SCRIPT_DIR")}"

if [ -x "$RUNTIME_DIR/node24/bin/node" ]; then
  PATH="$RUNTIME_DIR/node24/bin:$PATH"
  export PATH
  NODE_BIN="$RUNTIME_DIR/node24/bin/node"
elif NODE_BIN=$(command -v node 2>/dev/null) && [ -n "$NODE_BIN" ]; then
  :
else
  printf '%s\n' "[run-pi] Node.js runtime not found at $RUNTIME_DIR/node24/bin/node or on PATH." >&2
  printf '%s\n' "[run-pi] Point RUNTIME_DIR at the Paseo runtime root or install Node.js >= 22.19.0." >&2
  exit 1
fi

PI_CLI="$SCRIPT_DIR/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
if [ ! -f "$PI_CLI" ]; then
  printf '%s\n' "[run-pi] Pi CLI bundle missing: $PI_CLI" >&2
  printf '%s\n' "[run-pi] Run npm install for @earendil-works/pi-coding-agent in $SCRIPT_DIR first." >&2
  exit 1
fi

exec "$NODE_BIN" "$PI_CLI" "$@"
