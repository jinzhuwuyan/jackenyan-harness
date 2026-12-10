#!/usr/bin/env bash
set -euo pipefail

# All-in-one idempotent bootstrapper for the Paseo multi-agent harness (Linux & macOS).
# Safe to run on a fresh machine or re-run after Paseo upgrades.
# Compatible with Bash 3.2+ (macOS default /bin/bash) and Bash 4/5 (Linux).

PASEO_HOME="${HOME}/.paseo"
NODE_VERSION="24.22.1"
DRY_RUN=0
SKIP_RUNTIME=0
SKIP_PLUGINS=0
UPDATE_REGISTRY_PLUGINS=0
COPY_AGENTS_MD_TO=""

HARNESS_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

print_usage() {
  cat <<'EOF'
Usage: ./bootstrap.sh [options]

Idempotent All-in-One bootstrapper for the Paseo multi-agent harness on Linux and macOS.

Options:
  --paseo-home <path>         Target Paseo data directory (default: $HOME/.paseo)
  --node-version <ver>        Fallback Node.js version if system Node < 22 (default: 24.22.1)
  --dry-run                   Preview planned actions without modifying any files
  --skip-runtime              Skip runtime wrapper & Node/npm provisioning (Step 2/6)
  --skip-plugins              Skip daemon reload & plugin install/reload (Step 5/6)
  --update-registry-plugins   Run 'paseo plugin update' on already-installed registry plugins
  --copy-agents-md-to <dir>   Copy AGENTS.template.md to <dir>/AGENTS.md
  -h, --help                  Show this help message and exit

Examples:
  ./bootstrap.sh --dry-run
  ./bootstrap.sh
  ./bootstrap.sh --update-registry-plugins
  ./bootstrap.sh --copy-agents-md-to "$HOME/projects/my-repo"
EOF
}

write_step() {
  printf '\n\033[36m==> %s\033[0m\n' "$1"
}

write_info() {
  printf '    %s\n' "$1"
}

write_warn() {
  printf '    \033[33m[WARN] %s\033[0m\n' "$1"
}

write_err() {
  printf '    \033[31m[ERROR] %s\033[0m\n' "$1" >&2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --paseo-home)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        write_err "--paseo-home requires a non-empty path argument."
        exit 1
      fi
      PASEO_HOME="$2"
      shift 2
      ;;
    --paseo-home=*)
      PASEO_HOME="${1#*=}"
      shift
      ;;
    --node-version)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        write_err "--node-version requires a version string (e.g. 24.22.1)."
        exit 1
      fi
      NODE_VERSION="$2"
      shift 2
      ;;
    --node-version=*)
      NODE_VERSION="${1#*=}"
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-runtime)
      SKIP_RUNTIME=1
      shift
      ;;
    --skip-plugins)
      SKIP_PLUGINS=1
      shift
      ;;
    --update-registry-plugins)
      UPDATE_REGISTRY_PLUGINS=1
      shift
      ;;
    --copy-agents-md-to)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        write_err "--copy-agents-md-to requires a target directory argument."
        exit 1
      fi
      COPY_AGENTS_MD_TO="$2"
      shift 2
      ;;
    --copy-agents-md-to=*)
      COPY_AGENTS_MD_TO="${1#*=}"
      shift
      ;;
    -h|--help)
      print_usage
      exit 0
      ;;
    *)
      write_err "Unknown option: $1"
      print_usage >&2
      exit 1
      ;;
  esac
done

# Strip trailing slash from PASEO_HOME (unless root "/")
if [ "$PASEO_HOME" != "/" ]; then
  PASEO_HOME="${PASEO_HOME%/}"
fi

# Convert POSIX paths to mixed paths ONLY when running inside Git Bash / MSYS on Windows
# so Windows node.exe can open files cleanly during --dry-run verification.
to_node_path() {
  local p="$1"
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      if command -v cygpath >/dev/null 2>&1; then
        cygpath -m "$p"
        return
      fi
      ;;
  esac
  printf '%s\n' "$p"
}

run_checked() {
  if [ "$DRY_RUN" -eq 1 ]; then
    write_info "[DryRun] $*"
    return 0
  fi
  "$@"
}

run_checked_in_dir() {
  local dir="$1"
  shift
  if [ "$DRY_RUN" -eq 1 ]; then
    write_info "[DryRun] (cd ${dir} && $*)"
    return 0
  fi
  (
    cd "$dir"
    "$@"
  )
}

# ---- dynamic plugin sync helpers -------------------------------------------------
# Node used for JSON parsing (no jq / python dependency). Resolved after Step 2.
NODE_BIN="node"

# Never shipped into ~/.paseo: per-machine junk, logs, backups and local secrets.
is_excluded_plugin_name() {
  case "$1" in
    .DS_Store|Thumbs.db) return 0 ;;
    *.log) return 0 ;;
    *.bak*) return 0 ;;
    .env*) return 0 ;;
  esac
  return 1
}

is_skipped_plugin_dir() {
  case "$1" in
    node_modules|.git) return 0 ;;
  esac
  return 1
}

# Recursively mirror $1 -> $2, skipping node_modules/.git dirs and junk/secret files.
copy_plugin_tree() {
  local src="$1" dst="$2" entry name
  mkdir -p "$dst"
  for entry in "${src}"/* "${src}"/.*; do
    [ -e "$entry" ] || [ -L "$entry" ] || continue
    name="${entry##*/}"
    case "$name" in
      .|..) continue ;;
    esac
    if [ -d "$entry" ] && [ ! -L "$entry" ]; then
      if is_skipped_plugin_dir "$name" || is_excluded_plugin_name "$name"; then
        continue
      fi
      copy_plugin_tree "$entry" "${dst}/${name}"
    else
      if is_excluded_plugin_name "$name"; then
        continue
      fi
      cp -Rf "$entry" "${dst}/${name}"
    fi
  done
}

# plugin_has_script <package.json> <script-name> -> exit 0 when scripts.<name> exists
plugin_has_script() {
  local pkg="$1" script="$2"
  if [ ! -f "$pkg" ]; then
    return 1
  fi
  if [ -n "$NODE_BIN" ] && { command -v "$NODE_BIN" >/dev/null 2>&1 || [ -x "$NODE_BIN" ]; }; then
    if "$NODE_BIN" -e '
const fs = require("fs");
let pkg = null;
try {
  pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8").replace(/^\uFEFF/, ""));
} catch (e) {
  process.exit(2);
}
const want = process.argv[2];
const hit = !!(pkg && pkg.scripts && typeof pkg.scripts[want] === "string" && pkg.scripts[want].length > 0);
process.exit(hit ? 0 : 1);
' "$pkg" "$script" >/dev/null 2>&1; then
      return 0
    else
      return 1
    fi
  fi
  # Node unavailable: crude key-presence fallback so bootstrap never hard-fails here.
  grep -Eq "\"${script}\"[[:space:]]*:" "$pkg"
}

# Discovers <plugins>/*/paseo-plugin.json and prints one plugin id per line, sorted.
discover_local_plugin_ids() {
  local plugins_dir="$1" entry name
  [ -d "$plugins_dir" ] || return 0
  for entry in "${plugins_dir}"/*; do
    [ -d "$entry" ] || continue
    name="${entry##*/}"
    if [ -f "${entry}/paseo-plugin.json" ]; then
      printf '%s\n' "$name"
    fi
  done | LC_ALL=C sort
}

# Prints managed-plugins.json as "<id>US<source>US<enabled>" lines (array root or {plugins:[...]}).
# US (0x1f) is used instead of TAB on purpose: `read` collapses consecutive IFS *whitespace*
# characters, which would shift an empty <source> into <enabled>.
parse_managed_plugins() {
  local file="$1"
  [ -f "$file" ] || return 1
  [ -n "$NODE_BIN" ] || return 1
  "$NODE_BIN" -e '
const fs = require("fs");
let data = null;
try {
  data = JSON.parse(fs.readFileSync(process.argv[1], "utf8").replace(/^\uFEFF/, ""));
} catch (e) {
  process.exit(1);
}
const list = Array.isArray(data) ? data : (data && Array.isArray(data.plugins) ? data.plugins : []);
const seen = new Set();
for (const item of list) {
  if (!item || typeof item.id !== "string" || item.id.trim() === "") continue;
  const id = item.id.trim();
  if (seen.has(id)) continue;
  seen.add(id);
  const source = typeof item.source === "string" ? item.source.trim() : "";
  process.stdout.write(id + "\u001f" + source + "\u001f" + (item.enabled === false ? "false" : "true") + "\n");
}
' "$file"
}

# 1. Preflight checks
write_step "1/6 Preflight checks (PaseoHome: ${PASEO_HOME})"

RAW_OS="$(uname -s)"
RAW_ARCH="$(uname -m)"
OS_SLUG=""
ARCH_SLUG=""

case "$RAW_OS" in
  Linux)
    OS_SLUG="linux"
    ;;
  Darwin)
    OS_SLUG="darwin"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    if [ "$DRY_RUN" -eq 1 ]; then
      OS_SLUG="linux"
      write_warn "Detected Windows POSIX shell (${RAW_OS}); simulating POSIX (linux) dry-run. Use ./bootstrap.ps1 for Windows deployment."
    else
      write_err "Detected Windows (${RAW_OS}). Please run './bootstrap.ps1' in PowerShell on Windows."
      exit 1
    fi
    ;;
  *)
    write_err "Unsupported operating system: ${RAW_OS} (expected Linux or Darwin)."
    exit 1
    ;;
esac

case "$RAW_ARCH" in
  x86_64|amd64)
    ARCH_SLUG="x64"
    ;;
  arm64|aarch64)
    ARCH_SLUG="arm64"
    ;;
  *)
    if [ "$DRY_RUN" -eq 1 ]; then
      ARCH_SLUG="x64"
      write_warn "Unrecognized architecture '${RAW_ARCH}'; simulating x64 for dry-run."
    else
      write_err "Unsupported CPU architecture: ${RAW_ARCH} (expected x86_64/amd64 or arm64/aarch64)."
      exit 1
    fi
    ;;
esac

write_info "$(printf '[OK]      %-14s -> %s-%s (%s %s)' 'platform' "$OS_SLUG" "$ARCH_SLUG" "$RAW_OS" "$RAW_ARCH")"

MISSING_REQUIRED=""

for cli in paseo git node npm tar; do
  if cli_path="$(command -v "$cli" 2>/dev/null)"; then
    write_info "$(printf '[OK]      %-14s -> %s' "$cli" "$cli_path")"
  else
    write_warn "$(printf '%-14s -> MISSING (required)' "$cli")"
    MISSING_REQUIRED="${MISSING_REQUIRED:+$MISSING_REQUIRED }$cli"
  fi
done

DOWNLOADER=""
if dl_path="$(command -v curl 2>/dev/null)"; then
  DOWNLOADER="curl"
  write_info "$(printf '[OK]      %-14s -> %s' 'curl' "$dl_path")"
elif dl_path="$(command -v wget 2>/dev/null)"; then
  DOWNLOADER="wget"
  write_info "$(printf '[OK]      %-14s -> %s' 'wget' "$dl_path")"
else
  write_warn "$(printf '%-14s -> MISSING (required: curl or wget)' 'curl/wget')"
  MISSING_REQUIRED="${MISSING_REQUIRED:+$MISSING_REQUIRED }curl|wget"
fi

for cli in cursor-agent codebuddy agy; do
  if cli_path="$(command -v "$cli" 2>/dev/null)"; then
    write_info "$(printf '[OK]      %-14s -> %s' "$cli" "$cli_path")"
  else
    write_warn "$(printf '%-14s -> MISSING (provider CLI; install & login separately)' "$cli")"
  fi
done

# Check environment variable PRESENCE ONLY (never print secret values!)
if [ -n "${QWEN_API_KEY:-}" ]; then
  write_info "[OK]      env:QWEN_API_KEY"
else
  write_warn "env:QWEN_API_KEY is not set (required if using qwen-code provider)"
fi

if [ -n "${MINIMAX_API_KEY:-}" ]; then
  write_info "[OK]      env:MINIMAX_API_KEY"
else
  write_warn "env:MINIMAX_API_KEY is not set (required if using minimax-code provider)"
fi

if [ -n "${MONID_API_KEY:-}" ]; then
  write_info "[OK]      env:MONID_API_KEY"
else
  write_warn "env:MONID_API_KEY is not set (optional/recommended for monid Free Social API plugin & scripts/monid-api.mjs, or configurable in Paseo Settings > Plugins > Monid API)"
fi

if [ -n "$MISSING_REQUIRED" ] && [ "$DRY_RUN" -eq 0 ]; then
  write_err "Missing required CLI(s): ${MISSING_REQUIRED}. Install them and re-run."
  exit 1
fi

# 2. Runtime provisioning (Node 24 + POSIX runtime wrappers + managed npm runtimes)
RUNTIME_ROOT="${PASEO_HOME}/runtime"
NODE24_DIR="${RUNTIME_ROOT}/node24"
NODE24_BIN="${NODE24_DIR}/bin/node"

get_node_major_version() {
  local node_cmd="$1"
  local raw=""
  local major=""
  if ! command -v "$node_cmd" >/dev/null 2>&1 && [ ! -x "$node_cmd" ]; then
    printf '0'
    return
  fi
  raw="$("$node_cmd" -v 2>/dev/null || true)"
  raw="${raw#v}"
  major="${raw%%.*}"
  case "$major" in
    ''|*[!0-9]*) printf '0' ;;
    *) printf '%s' "$major" ;;
  esac
}

runtime_entry_relpath() {
  case "$1" in
    minimax-code) printf '%s' "node_modules/@minimax-ai/code/cli.js" ;;
    qwen-code)    printf '%s' "node_modules/@qwen-code/qwen-code/cli-entry.js" ;;
    pi)           printf '%s' "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" ;;
    opencode-cli) printf '%s' "node_modules/@opencode/cli/package.json" ;;
    *)            printf '%s' "" ;;
  esac
}

if [ "$SKIP_RUNTIME" -eq 0 ]; then
  write_step "2/6 Provisioning isolated runtimes under ${RUNTIME_ROOT}"
  SYS_NODE_MAJOR="$(get_node_major_version node)"

  if [ -x "$NODE24_BIN" ]; then
    write_info "Reusing existing Node 24 runtime: ${NODE24_BIN} ($("$NODE24_BIN" -v 2>/dev/null || printf 'unknown'))"
  elif [ "$SYS_NODE_MAJOR" -ge 22 ]; then
    write_info "System Node is v${SYS_NODE_MAJOR} (>= 22); wrappers will use system node."
  else
    TAR_NAME="node-v${NODE_VERSION}-${OS_SLUG}-${ARCH_SLUG}"
    TAR_URL="https://nodejs.org/dist/v${NODE_VERSION}/${TAR_NAME}.tar.gz"
    if [ "$DRY_RUN" -eq 1 ]; then
      write_info "[DryRun] Would download ${TAR_URL} and extract into ${NODE24_DIR}"
    else
      write_info "System Node is v${SYS_NODE_MAJOR} (< 22). Downloading Node v${NODE_VERSION} (${OS_SLUG}-${ARCH_SLUG})..."
      tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/paseo-node24.XXXXXX")"
      tmp_tar="${tmp_dir}/${TAR_NAME}.tar.gz"
      if [ "$DOWNLOADER" = "curl" ]; then
        curl -fsSL "$TAR_URL" -o "$tmp_tar"
      else
        wget -qO "$tmp_tar" "$TAR_URL"
      fi
      tar -xzf "$tmp_tar" -C "$tmp_dir"
      mkdir -p "$RUNTIME_ROOT"
      rm -rf "$NODE24_DIR"
      mv "${tmp_dir}/${TAR_NAME}" "$NODE24_DIR"
      rm -rf "$tmp_dir"
      write_info "Installed Node 24 runtime at ${NODE24_BIN} ($("$NODE24_BIN" -v))"
    fi
  fi

  NPM_BIN="npm"
  NPM_PATH_PREFIX=""
  if [ -x "${NODE24_DIR}/bin/npm" ]; then
    NPM_BIN="${NODE24_DIR}/bin/npm"
    NPM_PATH_PREFIX="${NODE24_DIR}/bin:"
  fi

  for rt_name in minimax-code qwen-code pi opencode-cli hermes amp-acp openclaw; do
    src_dir="${HARNESS_ROOT}/runtime/${rt_name}"
    dst_dir="${RUNTIME_ROOT}/${rt_name}"

    if [ ! -d "$src_dir" ]; then
      write_warn "Runtime source directory missing, skipping: ${src_dir}"
      continue
    fi

    sh_names=""
    for sh_candidate in "${src_dir}"/*.sh; do
      if [ -f "$sh_candidate" ]; then
        base_sh="$(basename "$sh_candidate")"
        sh_names="${sh_names:+$sh_names, }$base_sh"
      fi
    done
    if [ -z "$sh_names" ]; then
      sh_names="none"
    fi

    has_pkg="false"
    if [ -f "${src_dir}/package.json" ]; then
      has_pkg="true"
    fi

    entry_rel="$(runtime_entry_relpath "$rt_name")"

    if [ "$DRY_RUN" -eq 1 ]; then
      if [ -n "$entry_rel" ]; then
        needs_install="true"
        if [ -f "${dst_dir}/${entry_rel}" ]; then
          needs_install="false"
        fi
        write_info "[DryRun] Sync ${rt_name} -> ${dst_dir} (wrappers: ${sh_names}, package.json: ${has_pkg}, install if missing: ${needs_install})"
      else
        write_info "[DryRun] Sync ${rt_name} -> ${dst_dir} (wrappers: ${sh_names}, package.json: ${has_pkg})"
      fi
      continue
    fi

    mkdir -p "$dst_dir"
    if [ "$has_pkg" = "true" ]; then
      cp -f "${src_dir}/package.json" "${dst_dir}/package.json"
    fi

    for sh_candidate in "${src_dir}"/*.sh; do
      if [ -f "$sh_candidate" ]; then
        dst_sh="${dst_dir}/$(basename "$sh_candidate")"
        cp -f "$sh_candidate" "$dst_sh"
        chmod +x "$dst_sh"
      fi
    done

    if [ -n "$entry_rel" ]; then
      entry_path="${dst_dir}/${entry_rel}"
      if [ ! -f "$entry_path" ]; then
        write_info "Installing npm packages for ${rt_name}..."
        (
          cd "$dst_dir"
          PATH="${NPM_PATH_PREFIX}${PATH}" "$NPM_BIN" install --no-audit --no-fund
        )
      else
        write_info "${rt_name} already installed; updated POSIX wrapper(s) (${sh_names})."
      fi
    else
      write_info "Synced ${rt_name} runtime wrapper(s) (${sh_names})."
    fi
  done
else
  write_step "2/6 Skipping runtime provisioning (--skip-runtime)"
fi

# 3. Deploy every local plugin found under <harness>/plugins/*/paseo-plugin.json
if [ -x "$NODE24_BIN" ]; then
  NODE_BIN="$NODE24_BIN"
elif ! command -v node >/dev/null 2>&1; then
  NODE_BIN=""
fi

LOCAL_PLUGIN_IDS="$(discover_local_plugin_ids "${HARNESS_ROOT}/plugins" | tr '\n' ' ')"
LOCAL_PLUGIN_IDS="${LOCAL_PLUGIN_IDS% }"

NPM_BIN_FOR_PLUGINS="npm"
NPM_PATH_PREFIX_FOR_PLUGINS=""
if [ -x "${NODE24_DIR}/bin/npm" ]; then
  NPM_BIN_FOR_PLUGINS="${NODE24_DIR}/bin/npm"
  NPM_PATH_PREFIX_FOR_PLUGINS="${NODE24_DIR}/bin:"
fi

if [ -n "$LOCAL_PLUGIN_IDS" ]; then
  write_step "3/6 Deploying local plugins (discovered: $(printf '%s' "$LOCAL_PLUGIN_IDS" | tr ' ' ',' | sed 's/,/, /g'))"
else
  write_step "3/6 Deploying local plugins (discovered: none)"
  write_warn "No plugin folder with paseo-plugin.json found under ${HARNESS_ROOT}/plugins; nothing to sync."
fi

for id in $LOCAL_PLUGIN_IDS; do
  plugin_src="${HARNESS_ROOT}/plugins/${id}"
  plugin_dst="${PASEO_HOME}/local-plugins/${id}"

  if [ ! -d "$plugin_src" ]; then
    write_warn "Local plugin source directory not found, skipping sync: ${plugin_src}"
    continue
  fi

  top_file_count=0
  subdirs_label=""
  for entry in "${plugin_src}"/* "${plugin_src}"/.*; do
    [ -e "$entry" ] || continue
    name="${entry##*/}"
    case "$name" in
      .|..) continue ;;
    esac
    if [ -d "$entry" ] && [ ! -L "$entry" ]; then
      if is_skipped_plugin_dir "$name"; then
        continue
      fi
      if is_excluded_plugin_name "$name"; then
        continue
      fi
      if [ -z "$subdirs_label" ]; then
        subdirs_label="$name"
      else
        subdirs_label="${subdirs_label}, ${name}"
      fi
    elif [ -f "$entry" ] || [ -L "$entry" ]; then
      if is_excluded_plugin_name "$name"; then
        continue
      fi
      top_file_count=$((top_file_count + 1))
    fi
  done
  subdirs_label="${subdirs_label:-none}"

  has_pkg="false"
  if [ -f "${plugin_src}/package.json" ]; then
    has_pkg="true"
  fi
  needs_install="false"
  if [ "$has_pkg" = "true" ] && [ ! -d "${plugin_dst}/node_modules/@getpaseo/plugin" ]; then
    needs_install="true"
  fi
  if [ "$has_pkg" = "true" ]; then
    if plugin_has_script "${plugin_src}/package.json" "typecheck"; then
      typecheck_label="yes"
    else
      typecheck_label="skip (no typecheck script)"
    fi
  else
    typecheck_label="no (no package.json)"
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    write_info "[DryRun] Sync local plugin '${id}': ${plugin_src} -> ${plugin_dst} (files: ${top_file_count}, dirs: ${subdirs_label}, npm install: ${needs_install}, typecheck: ${typecheck_label})"
    continue
  fi

  copy_plugin_tree "$plugin_src" "$plugin_dst"
  write_info "Synced '${id}': ${top_file_count} top-level file(s), dirs [${subdirs_label}] -> ${plugin_dst}"

  if [ "$needs_install" = "true" ]; then
    write_info "Installing dependencies for ${id}..."
    (
      cd "$plugin_dst"
      PATH="${NPM_PATH_PREFIX_FOR_PLUGINS}${PATH}" "$NPM_BIN_FOR_PLUGINS" install --no-audit --no-fund
    )
  fi

  if [ "$has_pkg" != "true" ]; then
    write_info "Skipping npm install and typecheck for ${id} (no package.json)."
    continue
  fi

  if plugin_has_script "${plugin_dst}/package.json" "typecheck"; then
    write_info "Typechecking ${id}..."
    (
      cd "$plugin_dst"
      PATH="${NPM_PATH_PREFIX_FOR_PLUGINS}${PATH}" "$NPM_BIN_FOR_PLUGINS" run typecheck
    )
  else
    write_info "Skipping typecheck for ${id} (no typecheck script in package.json)"
  fi
done

# 3b. Sync portable skills to ~/.agents/skills and ~/.claude/skills
write_step "3b/6 Syncing portable skills (~/.agents/skills & ~/.claude/skills)"
SKILLS_SRC_ROOT="${HARNESS_ROOT}/skills"
if [ -d "$SKILLS_SRC_ROOT" ]; then
  found_skill=0
  for skill_dir in "${SKILLS_SRC_ROOT}"/*; do
    if [ ! -d "$skill_dir" ]; then
      continue
    fi
    found_skill=1
    skill_id="$(basename "$skill_dir")"
    for target_root in "${HOME}/.agents/skills" "${HOME}/.claude/skills"; do
      skill_dst="${target_root}/${skill_id}"
      managed_marker="${skill_dst}/.paseo-managed-files.json"
      if [ -f "$managed_marker" ]; then
        write_warn "Skipping portable skill '${skill_id}' at ${skill_dst} (contains .paseo-managed-files.json; official Paseo-managed skill protected)"
        continue
      fi
      if [ "$DRY_RUN" -eq 1 ]; then
        write_info "[DryRun] Sync portable skill '${skill_id}' -> ${skill_dst}"
      else
        mkdir -p "$skill_dst"
        cp -Rf "${skill_dir}/." "$skill_dst/"
        write_info "Synced portable skill '${skill_id}' -> ${skill_dst}"
      fi
    done
  done
  if [ "$found_skill" -eq 0 ]; then
    write_info "No portable skill folders found under ${SKILLS_SRC_ROOT}"
  fi
else
  write_info "No skills directory found at ${SKILLS_SRC_ROOT}; skipping portable skills sync."
fi

# 4. Safe deep-merge config.template.json into $PASEO_HOME/config.json (via Node.js, zero jq/python dependency)
CONFIG_PATH="${PASEO_HOME}/config.json"
TEMPLATE_PATH="${HARNESS_ROOT}/config.template.json"
write_step "4/6 Merging config.template.json into ${CONFIG_PATH}"

NODE_FOR_MERGE="node"
if [ -x "$NODE24_BIN" ]; then
  NODE_FOR_MERGE="$NODE24_BIN"
fi

MERGE_SCRIPT='
const fs = require("fs");
const path = require("path");

const templatePath = process.env.PASEO_TPL_PATH;
const configPath = process.env.PASEO_CFG_PATH;
const paseoHome = process.env.PASEO_HOME_VAL;
const dryRun = process.env.PASEO_DRY_RUN === "1";

const escapedHome = JSON.stringify(paseoHome).slice(1, -1);
const rawTemplate = fs.readFileSync(templatePath, "utf8").replace(/^\uFEFF/, "");
const rendered = rawTemplate.split("{{PASEO_HOME}}").join(escapedHome);
const overlay = JSON.parse(rendered);

const posixCommands = {
  "minimax-code": ["/bin/sh", `${paseoHome}/runtime/minimax-code/run-mcode.sh`],
  "qwen-code": ["/bin/sh", `${paseoHome}/runtime/qwen-code/run-qwen.sh`],
  "hermes": ["/bin/sh", `${paseoHome}/runtime/hermes/run-hermes.sh`],
  "pi": ["/bin/sh", `${paseoHome}/runtime/pi/run-pi.sh`],
  "opencode": ["/bin/sh", `${paseoHome}/runtime/opencode-cli/run-opencode.sh`],
  "amp-acp": ["/bin/sh", `${paseoHome}/runtime/amp-acp/run-amp-acp.sh`],
  "openclaw": ["/bin/sh", `${paseoHome}/runtime/openclaw/run-openclaw.sh`],
};

if (overlay.agents && overlay.agents.providers) {
  for (const [providerId, cmd] of Object.entries(posixCommands)) {
    if (overlay.agents.providers[providerId]) {
      overlay.agents.providers[providerId].command = cmd;
    }
  }
}

function isPlainObject(val) {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function mergeJsonObject(base, over) {
  for (const [key, overlayVal] of Object.entries(over)) {
    if (!Object.prototype.hasOwnProperty.call(base, key)) {
      base[key] = overlayVal;
      continue;
    }
    const baseVal = base[key];
    if (key === "agentProfiles" && Array.isArray(baseVal) && Array.isArray(overlayVal)) {
      const overlayById = new Map();
      for (const item of overlayVal) {
        if (item && item.id != null) {
          overlayById.set(item.id, item);
        }
      }
      const seenIds = new Set();
      const merged = [];
      for (const item of baseVal) {
        if (item && item.id != null && overlayById.has(item.id)) {
          merged.push(overlayById.get(item.id));
          seenIds.add(item.id);
        } else {
          merged.push(item);
        }
      }
      for (const item of overlayVal) {
        if (!item || item.id == null || !seenIds.has(item.id)) {
          merged.push(item);
        }
      }
      base[key] = merged;
    } else if (isPlainObject(baseVal) && isPlainObject(overlayVal)) {
      mergeJsonObject(baseVal, overlayVal);
    } else {
      base[key] = overlayVal;
    }
  }
  return base;
}

if (dryRun) {
  process.exit(0);
}

fs.mkdirSync(path.dirname(configPath), { recursive: true });
let baseObj = { version: 1 };
if (fs.existsSync(configPath)) {
  const baseRaw = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
  baseObj = JSON.parse(baseRaw);
}

const mergedObj = mergeJsonObject(baseObj, overlay);
fs.writeFileSync(configPath, JSON.stringify(mergedObj, null, 2) + "\n", "utf8");
'

NODE_TEMPLATE_PATH="$(to_node_path "$TEMPLATE_PATH")"
NODE_CONFIG_PATH="$(to_node_path "$CONFIG_PATH")"

if [ "$DRY_RUN" -eq 1 ]; then
  if command -v "$NODE_FOR_MERGE" >/dev/null 2>&1 || [ -x "$NODE_FOR_MERGE" ]; then
    PASEO_TPL_PATH="$NODE_TEMPLATE_PATH" \
    PASEO_CFG_PATH="$NODE_CONFIG_PATH" \
    PASEO_HOME_VAL="$PASEO_HOME" \
    PASEO_DRY_RUN="1" \
      "$NODE_FOR_MERGE" -e "$MERGE_SCRIPT"
  fi
  write_info "[DryRun] Validated template & POSIX provider command rewrites (/bin/sh launchers for minimax-code, qwen-code, hermes, pi, opencode, amp-acp, openclaw)."
  write_info "[DryRun] Would backup ${CONFIG_PATH} (if present) and deep-merge managed keys while preserving relay, cors, hosts, and plugins."
else
  mkdir -p "$PASEO_HOME"
  if [ -f "$CONFIG_PATH" ]; then
    stamp="$(date +"%Y%m%d-%H%M%S")"
    backup_path="${CONFIG_PATH}.bak.${stamp}"
    cp -f "$CONFIG_PATH" "$backup_path"
    write_info "Backed up existing config to ${backup_path}"
  fi

  PASEO_TPL_PATH="$NODE_TEMPLATE_PATH" \
  PASEO_CFG_PATH="$NODE_CONFIG_PATH" \
  PASEO_HOME_VAL="$PASEO_HOME" \
  PASEO_DRY_RUN="0" \
    "$NODE_FOR_MERGE" -e "$MERGE_SCRIPT"

  write_info "Updated ${CONFIG_PATH} (rewrote POSIX /bin/sh runtime commands and preserved machine-local keys such as relay, cors, hosts, and existing plugins)."
fi

# 5. Reload daemon config & install/reload plugins (registry plugins from managed-plugins.json + all local plugins)
get_installed_plugin_status() {
  local target_id="$1"
  printf '%s\n' "$PLUGIN_LS_OUTPUT" | awk -v id="$target_id" '
    $1 == id && ($2 == "running" || $2 == "stopped" || $2 == "disabled" || $2 == "failed" || $2 == "loading" || $2 == "error") {
      print $2
      exit
    }
  '
}

if [ "$SKIP_PLUGINS" -eq 0 ]; then
  write_step "5/6 Reloading Paseo config and aligning plugins"
  run_checked paseo reload --json

  PLUGIN_LS_OUTPUT="$(paseo plugin ls 2>/dev/null || true)"
  if [ "$DRY_RUN" -eq 1 ]; then
    detected_count="$(printf '%s\n' "$PLUGIN_LS_OUTPUT" | awk '
      $2 == "running" || $2 == "stopped" || $2 == "disabled" || $2 == "failed" || $2 == "loading" || $2 == "error" { c++ }
      END { print c + 0 }')"
    write_info "[DryRun] paseo plugin ls (read-only) reported ${detected_count} installed plugin(s)."
  elif [ -z "$PLUGIN_LS_OUTPUT" ]; then
    write_warn "Could not read 'paseo plugin ls' output (daemon offline or CLI missing); treating every plugin as not installed."
  fi

  MANAGED_FILE="${HARNESS_ROOT}/managed-plugins.json"
  MANAGED_LIST=""
  if [ -f "$MANAGED_FILE" ]; then
    MANAGED_LIST="$(parse_managed_plugins "$MANAGED_FILE" || true)"
    if [ -z "$MANAGED_LIST" ]; then
      write_warn "managed-plugins.json has no usable entries (invalid JSON or Node unavailable); using the default core registry plugin list."
    fi
  else
    write_info "managed-plugins.json not found; using the default core registry plugin list."
  fi
  if [ -z "$MANAGED_LIST" ]; then
    MANAGED_LIST="$(printf 'orchestrator\037matteoeleouet/orchestrator\037true\nagent-observatory\037zhjiang22/agent-observatory\037true\nproject-memory\037github:wlecki/paseo-project-memory\037true')"
  fi

  while IFS=$'\037' read -r m_id m_source m_enabled; do
    [ -n "$m_id" ] || continue
    if [ "$m_enabled" = "false" ]; then
      write_info "Plugin ${m_id} is disabled in managed-plugins.json; leaving untouched."
      continue
    fi
    if [ -f "${HARNESS_ROOT}/plugins/${m_id}/paseo-plugin.json" ]; then
      write_info "Plugin ${m_id} is shipped as a local plugin (plugins/${m_id}); skipping registry install/update."
      continue
    fi
    m_status="$(get_installed_plugin_status "$m_id")"
    if [ -z "$m_status" ]; then
      if [ -z "$m_source" ]; then
        write_warn "Plugin ${m_id} is not installed and has no 'source' in managed-plugins.json; skipping install."
        continue
      fi
      write_info "Installing plugin ${m_id} from ${m_source}..."
      run_checked paseo plugin install "$m_source"
    elif [ "$UPDATE_REGISTRY_PLUGINS" -eq 1 ]; then
      write_info "Updating plugin ${m_id}..."
      run_checked paseo plugin update "$m_id"
    else
      write_info "Plugin ${m_id} already installed (status: ${m_status}); leaving untouched."
    fi
  done <<MANAGED_EOF
${MANAGED_LIST}
MANAGED_EOF

  if [ -z "$LOCAL_PLUGIN_IDS" ]; then
    write_info "No local plugins discovered; nothing to install or reload from plugins/."
  fi
  for id in $LOCAL_PLUGIN_IDS; do
    plugin_dst="${PASEO_HOME}/local-plugins/${id}"
    if [ ! -d "$plugin_dst" ]; then
      if [ "$DRY_RUN" -eq 1 ] && [ -d "${HARNESS_ROOT}/plugins/${id}" ]; then
        write_info "[DryRun] Would install local plugin '${id}' from ${plugin_dst} (created by Step 3)"
      else
        write_warn "Local plugin directory missing, skipping install/reload: ${plugin_dst}"
      fi
      continue
    fi
    p_status="$(get_installed_plugin_status "$id")"
    if [ -n "$p_status" ]; then
      write_info "Reloading local plugin ${id}..."
      run_checked paseo plugin reload "$id"
    else
      write_info "Installing local plugin ${id}..."
      run_checked paseo plugin install "$plugin_dst"
    fi
  done
else
  write_step "5/6 Skipping plugin install/reload (--skip-plugins)"
fi

# Optional: copy AGENTS.template.md into a target repository
if [ -n "$COPY_AGENTS_MD_TO" ]; then
  AGENTS_TARGET="${COPY_AGENTS_MD_TO%/}/AGENTS.md"
  if [ "$DRY_RUN" -eq 1 ]; then
    write_info "[DryRun] Copy AGENTS.template.md -> ${AGENTS_TARGET}"
  else
    mkdir -p "$COPY_AGENTS_MD_TO"
    cp -f "${HARNESS_ROOT}/AGENTS.template.md" "$AGENTS_TARGET"
    write_info "Copied AGENTS.md to ${AGENTS_TARGET}"
  fi
fi

# 6. Verification
write_step "6/6 Verification"
if [ "$DRY_RUN" -eq 1 ]; then
  write_info "[DryRun] Complete. Re-run without --dry-run to apply changes."
elif [ "$SKIP_PLUGINS" -eq 0 ]; then
  paseo plugin ls
fi
printf '\n\033[32mDone. Your Paseo harness is aligned.\033[0m\n'
