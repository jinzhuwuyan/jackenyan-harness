#!/usr/bin/env sh
# OpenCode v2 CLI launcher for Paseo (Linux & macOS).
# Directory is deliberately "opencode-cli": sibling "opencode" belongs to Paseo's internal runtime.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_DIR="${RUNTIME_DIR:-$(dirname "$SCRIPT_DIR")}"

if [ -x "$RUNTIME_DIR/node24/bin/node" ]; then
  PATH="$RUNTIME_DIR/node24/bin:$PATH"
  export PATH
  NODE_BIN="$RUNTIME_DIR/node24/bin/node"
elif NODE_BIN=$(command -v node 2>/dev/null) && [ -n "$NODE_BIN" ]; then
  :
fi

OC_BIN=""
if [ -x "$SCRIPT_DIR/node_modules/@opencode/cli/bin/opencode" ]; then
  OC_BIN="$SCRIPT_DIR/node_modules/@opencode/cli/bin/opencode"
elif [ -x "$SCRIPT_DIR/node_modules/@opencode/cli/bin/opencode.exe" ]; then
  OC_BIN="$SCRIPT_DIR/node_modules/@opencode/cli/bin/opencode.exe"
elif [ -x "$SCRIPT_DIR/node_modules/.bin/opencode" ]; then
  OC_BIN="$SCRIPT_DIR/node_modules/.bin/opencode"
elif OC_BIN=$(command -v opencode 2>/dev/null) && [ -n "$OC_BIN" ]; then
  :
else
  printf '%s\n' "[run-opencode] @opencode/cli is not installed under $SCRIPT_DIR/node_modules and opencode is not on PATH." >&2
  printf '%s\n' "[run-opencode] Run npm install in $SCRIPT_DIR without --ignore-scripts (postinstall picks the platform binary)." >&2
  exit 1
fi

exec "$OC_BIN" "$@"
