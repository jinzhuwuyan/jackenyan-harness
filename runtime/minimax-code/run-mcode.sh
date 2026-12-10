#!/usr/bin/env sh
# MiniMax Code ACP launcher for Paseo (Linux & macOS).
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
  printf '%s\n' "[run-mcode] Node.js runtime not found at $RUNTIME_DIR/node24/bin/node or on PATH." >&2
  exit 1
fi

MCODE_ENTRY="$SCRIPT_DIR/node_modules/@minimax-ai/code/cli.js"
if [ ! -f "$MCODE_ENTRY" ]; then
  printf '%s\n' "[run-mcode] MiniMax Code CLI entry missing: $MCODE_ENTRY" >&2
  printf '%s\n' "[run-mcode] Run npm install in $SCRIPT_DIR first." >&2
  exit 1
fi

exec "$NODE_BIN" "$MCODE_ENTRY" acp "$@"
