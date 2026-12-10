#!/usr/bin/env sh
# Qwen Code ACP launcher for Paseo (Linux & macOS).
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
  printf '%s\n' "[run-qwen] Node.js runtime not found at $RUNTIME_DIR/node24/bin/node or on PATH." >&2
  exit 1
fi

OPENAI_API_KEY="${OPENAI_API_KEY:-${QWEN_API_KEY:-}}"
if [ -z "$OPENAI_API_KEY" ]; then
  printf '%s\n' "[run-qwen] OPENAI_API_KEY or QWEN_API_KEY is not set in the environment." >&2
  exit 1
fi
export OPENAI_API_KEY

QWEN_TOKEN_PLAN_BASE_URL="${QWEN_TOKEN_PLAN_BASE_URL:-https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1}"
QWEN_CODE_MODEL="${QWEN_CODE_MODEL:-qwen3.8-flash}"
export QWEN_TOKEN_PLAN_BASE_URL QWEN_CODE_MODEL

QWEN_ENTRY="$SCRIPT_DIR/node_modules/@qwen-code/qwen-code/cli-entry.js"
if [ ! -f "$QWEN_ENTRY" ]; then
  printf '%s\n' "[run-qwen] Qwen Code CLI entry missing: $QWEN_ENTRY" >&2
  printf '%s\n' "[run-qwen] Run npm install in $SCRIPT_DIR first." >&2
  exit 1
fi

exec "$NODE_BIN" "$QWEN_ENTRY" \
  --acp \
  --auth-type openai \
  --openai-base-url "$QWEN_TOKEN_PLAN_BASE_URL" \
  --model "$QWEN_CODE_MODEL" \
  "$@"
