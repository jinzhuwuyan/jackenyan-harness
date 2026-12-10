#!/usr/bin/env sh
# Paseo runtime wrapper for Hermes Agent (Linux & macOS).
# Resolves hermes locally, then runs it in ACP (Agent Client Protocol) mode.
# Hermes speaks JSON-RPC on stdout in ACP mode; all diagnostics go strictly to stderr.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_DIR="${RUNTIME_DIR:-$(dirname "$SCRIPT_DIR")}"

if [ -x "$RUNTIME_DIR/node24/bin/node" ]; then
  PATH="$RUNTIME_DIR/node24/bin:$PATH"
  export PATH
  NODE_BIN="$RUNTIME_DIR/node24/bin/node"
fi

HERMES_ROOT="${HERMES_HOME:-${HOME:-}/.hermes}"
HERMES_BIN=""
if [ -n "${HERMES_EXE:-}" ] && [ -x "$HERMES_EXE" ]; then
  HERMES_BIN="$HERMES_EXE"
elif [ -n "${HERMES_EXE:-}" ] && HERMES_BIN=$(command -v "$HERMES_EXE" 2>/dev/null) && [ -n "$HERMES_BIN" ]; then
  :
elif [ -n "$HERMES_ROOT" ] && [ -x "$HERMES_ROOT/bin/hermes" ]; then
  HERMES_BIN="$HERMES_ROOT/bin/hermes"
elif [ -n "$HERMES_ROOT" ] && [ -x "$HERMES_ROOT/hermes-agent/.venv/bin/hermes" ]; then
  HERMES_BIN="$HERMES_ROOT/hermes-agent/.venv/bin/hermes"
elif [ -n "$HERMES_ROOT" ] && [ -x "$HERMES_ROOT/hermes-agent/venv/bin/hermes" ]; then
  HERMES_BIN="$HERMES_ROOT/hermes-agent/venv/bin/hermes"
elif [ -n "${HOME:-}" ] && [ -x "$HOME/.local/bin/hermes" ]; then
  HERMES_BIN="$HOME/.local/bin/hermes"
elif HERMES_BIN=$(command -v hermes 2>/dev/null) && [ -n "$HERMES_BIN" ]; then
  :
else
  printf '%s\n' "[run-hermes] Hermes Agent not found. Install it from https://hermesagent.com or set HERMES_EXE to the full path of hermes." >&2
  exit 1
fi

exec "$HERMES_BIN" acp "$@"
