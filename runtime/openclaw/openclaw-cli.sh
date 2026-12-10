#!/usr/bin/env sh
# Raw OpenClaw CLI launcher for Paseo (Linux & macOS).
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
  printf '%s\n' "[openclaw-cli] Node.js runtime not found at $RUNTIME_DIR/node24/bin/node or on PATH." >&2
  exit 1
fi

CLAW_ENTRY="$SCRIPT_DIR/node_modules/openclaw/openclaw.mjs"
if [ ! -f "$CLAW_ENTRY" ]; then
  printf '%s\n' "[openclaw-cli] OpenClaw is not installed under $SCRIPT_DIR/node_modules." >&2
  exit 1
fi

exec "$NODE_BIN" "$CLAW_ENTRY" "$@"
