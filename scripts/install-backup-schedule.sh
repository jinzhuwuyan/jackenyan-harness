#!/bin/sh
# Install (or remove) the cron entry that backs up the live Paseo harness into
# this repo every N hours.
#
#   sh scripts/install-backup-schedule.sh --dry-run
#   sh scripts/install-backup-schedule.sh --interval-hours 6
#   sh scripts/install-backup-schedule.sh --uninstall
#
# The job runs:  node <harnessRoot>/scripts/sync-harness.mjs --push
# and appends its output to $HOME/.paseo/harness-backup.log.
# The managed line is tagged so re-running the installer only replaces our own
# entry and never touches unrelated crontab lines.

set -u

TAG='# paseo-harness-auto-backup'
INTERVAL_HOURS=6
MODE='install'

SCRIPT_PATH=$0
# Resolve symlinks well enough to find the scripts/ directory we live in.
while [ -L "$SCRIPT_PATH" ]; do
  LINK=$(readlink "$SCRIPT_PATH")
  case $LINK in
    /*) SCRIPT_PATH=$LINK ;;
    *) SCRIPT_PATH=$(dirname "$SCRIPT_PATH")/$LINK ;;
  esac
done
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$SCRIPT_PATH")" && pwd)
HARNESS_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
SYNC_SCRIPT="$SCRIPT_DIR/sync-harness.mjs"
LOG_FILE="$HOME/.paseo/harness-backup.log"

say() { printf '[backup-schedule] %s\n' "$*"; }
warn() { printf '[backup-schedule] WARN: %s\n' "$*" >&2; }
die() { printf '[backup-schedule] ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
Usage: sh scripts/install-backup-schedule.sh [options]

Install or remove a user-level cron job that runs the harness backup engine.

Options:
  --interval-hours <n>  Backup cadence in hours, 1-24 (default: 6)
  --uninstall           Remove the managed cron entry
  --dry-run             Show the exact crontab line; change nothing
  -h, --help            Show this help

Exit codes: 0 ok, 1 error, 2 bad arguments.
USAGE
}

while [ $# -gt 0 ]; do
  case $1 in
    --interval-hours)
      [ $# -ge 2 ] || { warn "--interval-hours needs a value"; exit 2; }
      INTERVAL_HOURS=$2
      shift 2
      ;;
    --interval-hours=*)
      INTERVAL_HOURS=${1#*=}
      shift
      ;;
    --uninstall)
      MODE='uninstall'
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      warn "unknown argument: $1"
      usage >&2
      exit 2
      ;;
  esac
done

DRY_RUN=${DRY_RUN:-0}

case $INTERVAL_HOURS in
  ''|*[!0-9]*) die "interval must be a whole number of hours (got: $INTERVAL_HOURS)" ;;
esac
if [ "$INTERVAL_HOURS" -lt 1 ] || [ "$INTERVAL_HOURS" -gt 24 ]; then
  die "interval must be between 1 and 24 hours (got: $INTERVAL_HOURS)"
fi

[ -f "$SYNC_SCRIPT" ] || die "sync script not found: $SYNC_SCRIPT"

if command -v node >/dev/null 2>&1; then
  NODE_BIN=$(command -v node)
elif [ -x "$HOME/.paseo/runtime/node24/node" ]; then
  NODE_BIN="$HOME/.paseo/runtime/node24/node"
elif [ -x "$HOME/.paseo/runtime/node24/bin/node" ]; then
  NODE_BIN="$HOME/.paseo/runtime/node24/bin/node"
else
  NODE_BIN=node
  warn "no node found on PATH; the cron job will rely on cron's default PATH"
fi

case $INTERVAL_HOURS in
  24) SCHEDULE='0 0 * * *' ;;
  *)
    if [ $((24 % INTERVAL_HOURS)) -eq 0 ]; then
      SCHEDULE="0 */$INTERVAL_HOURS * * *"
    else
      # cron has no reliable "every 5/7/... hours" form; snap to the nearest
      # divisor so the job still runs on a predictable grid.
      for candidate in 1 2 3 4 6 8 12; do
        if [ "$candidate" -ge "$INTERVAL_HOURS" ]; then
          INTERVAL_HOURS=$candidate
          break
        fi
      done
      SCHEDULE="0 */$INTERVAL_HOURS * * *"
      warn "interval snapped to every $INTERVAL_HOURS hour(s) (cron grid)"
    fi
    ;;
esac

LINE="$SCHEDULE \"$NODE_BIN\" \"$SYNC_SCRIPT\" --push >> \"$LOG_FILE\" 2>&1 $TAG"

if command -v crontab >/dev/null 2>&1; then
  CURRENT=$(crontab -l 2>/dev/null || true)
elif [ "$DRY_RUN" -eq 1 ]; then
  warn "crontab is not available on this host; showing the plan only"
  CURRENT=''
else
  die "crontab is not available; install a cron daemon or add a systemd timer / launchd job for:
  $LINE"
fi
CLEANED=$(printf '%s\n' "$CURRENT" | grep -v -F "$TAG" | sed '/^$/d' || true)

if [ "$MODE" = 'uninstall' ]; then
  if ! printf '%s\n' "$CURRENT" | grep -q -F "$TAG"; then
    say "no managed cron entry found; nothing to remove"
    exit 0
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    say '[DryRun] Would remove the tagged line:'
    printf '%s\n' "$CURRENT" | grep -F "$TAG" | sed 's/^/[DryRun]   /' || true
    exit 0
  fi
  if [ -n "$CLEANED" ]; then
    printf '%s\n' "$CLEANED" | crontab - || die "crontab rejected the updated table"
  else
    printf '%s\n' '# managed by paseo-harness install-backup-schedule.sh' | crontab - \
      || die "crontab rejected the updated table"
  fi
  say "removed the managed cron entry"
  exit 0
fi

if [ "$DRY_RUN" -eq 1 ]; then
  say "harness root : $HARNESS_ROOT"
  say "node         : $NODE_BIN"
  say "sync script  : $SYNC_SCRIPT"
  say "log          : $LOG_FILE"
  say '[DryRun] Would install this crontab line:'
  say "  $LINE"
  if printf '%s\n' "$CURRENT" | grep -q -F "$TAG"; then
    say '[DryRun] An existing managed entry would be replaced.'
  fi
  say '[DryRun] crontab not modified.'
  exit 0
fi

NEW_TABLE=$(printf '%s\n%s\n%s\n' '# managed by paseo-harness install-backup-schedule.sh' "$CLEANED" "$LINE" | grep -v '^[[:space:]]*$')
printf '%s\n' "$NEW_TABLE" | crontab - || die "crontab rejected the new table"

say "installed: $SCHEDULE -> sync-harness --push"
say "log      : $LOG_FILE"
say "verify   : crontab -l | grep -F '$TAG'"
exit 0
