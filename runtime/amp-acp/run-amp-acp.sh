#!/usr/bin/env sh
# amp-acp launcher for Paseo (Linux & macOS): resolves the Amp CLI binary, exports AMP_CLI_PATH,
# and starts the ACP bridge over stdio. Stdout carries ACP JSON-RPC; diagnostics go to stderr.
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
  printf '%s\n' "[run-amp-acp] Node.js runtime not found at $RUNTIME_DIR/node24/bin/node or on PATH." >&2
  exit 1
fi

RESOLVED_AMP=""
if [ -n "${AMP_CLI_PATH:-}" ] && [ -x "$AMP_CLI_PATH" ]; then
  RESOLVED_AMP="$AMP_CLI_PATH"
elif [ -n "${AMP_CLI_PATH:-}" ] && RESOLVED_AMP=$(command -v "$AMP_CLI_PATH" 2>/dev/null) && [ -n "$RESOLVED_AMP" ]; then
  :
elif [ -n "${HOME:-}" ] && [ -x "$HOME/.amp/bin/amp" ]; then
  RESOLVED_AMP="$HOME/.amp/bin/amp"
elif [ -x "$SCRIPT_DIR/node_modules/@ampcode/cli/bin/amp" ]; then
  RESOLVED_AMP="$SCRIPT_DIR/node_modules/@ampcode/cli/bin/amp"
elif [ -x "$SCRIPT_DIR/node_modules/@sourcegraph/amp/node_modules/@ampcode/cli/bin/amp" ]; then
  RESOLVED_AMP="$SCRIPT_DIR/node_modules/@sourcegraph/amp/node_modules/@ampcode/cli/bin/amp"
elif RESOLVED_AMP=$(command -v amp 2>/dev/null) && [ -n "$RESOLVED_AMP" ]; then
  :
else
  printf '%s\n' "[run-amp-acp] Amp CLI (amp) not found." >&2
  printf '%s\n' "[run-amp-acp] Install it from https://ampcode.com, npm install @sourcegraph/amp in $SCRIPT_DIR, or set AMP_CLI_PATH." >&2
  exit 1
fi

AMP_CLI_PATH="$RESOLVED_AMP"
export AMP_CLI_PATH

ACP_ENTRY="$SCRIPT_DIR/node_modules/amp-acp/dist/index.js"
if [ ! -f "$ACP_ENTRY" ]; then
  printf '%s\n' "[run-amp-acp] amp-acp entry missing: $ACP_ENTRY" >&2
  exit 1
fi

exec "$NODE_BIN" "$ACP_ENTRY" "$@"
