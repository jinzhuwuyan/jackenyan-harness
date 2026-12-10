#!/usr/bin/env sh
# OpenClaw ACP entrypoint for Paseo (Linux & macOS): `openclaw acp` speaks ACP JSON-RPC over stdio.
# Stdout carries ACP JSON-RPC; all diagnostics go strictly to stderr.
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
  printf '%s\n' "[run-openclaw] Node.js runtime not found at $RUNTIME_DIR/node24/bin/node or on PATH." >&2
  exit 1
fi

CLAW_ENTRY="$SCRIPT_DIR/node_modules/openclaw/openclaw.mjs"
if [ ! -f "$CLAW_ENTRY" ]; then
  printf '%s\n' "[run-openclaw] OpenClaw is not installed under $SCRIPT_DIR/node_modules." >&2
  exit 1
fi

exec "$NODE_BIN" "$CLAW_ENTRY" acp "$@"
