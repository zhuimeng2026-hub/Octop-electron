#!/usr/bin/env bash
# Run the Electron shell with automatic shell rebuild/restart and Dashboard HMR.
# S7: all API/WS traffic uses the external OCTOP_DESKTOP_BACKEND_URL; no local
# Python runtime is started. Requires dashboard npm and desktop/src pnpm deps.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SHELL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$SHELL_DIR/../.." && pwd)"
DASHBOARD_DIR="$REPO_ROOT/src/octop/dashboard"

BUILD=1
SANDBOX=1
SUPERVISED=0
EXTRA_ARGS=()
ORIGINAL_ARGS=("$@")

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-build) BUILD=0; shift ;;
    --no-sandbox) SANDBOX=0; shift ;;
    --supervised) SUPERVISED=1; shift ;;
    -h | --help)
      echo "Usage: run-dev.sh [--no-build] [--no-sandbox] [-- <Electron args>]"
      exit 0
      ;;
    --)
      shift
      EXTRA_ARGS=("$@")
      break
      ;;
    *) echo "[dev] unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
done

# The supervisor owns cleanup of Electron and the Dashboard Vite child.
if ((!SUPERVISED)); then
  if [[ ${#ORIGINAL_ARGS[@]} -gt 0 ]]; then
    exec node "$SCRIPT_DIR/dev-process.mjs" bash "$SCRIPT_DIR/run-dev.sh" --supervised "${ORIGINAL_ARGS[@]}"
  fi
  exec node "$SCRIPT_DIR/dev-process.mjs" bash "$SCRIPT_DIR/run-dev.sh" --supervised
fi

BACKEND_URL="${OCTOP_DESKTOP_BACKEND_URL:-https://ocbot.aixifs.com/videogen}"
unset ELECTRON_RUN_AS_NODE OCTOP_DESKTOP_URL

# Point the managed-component registry at the local source checkouts, so the
# video components run from this working tree instead of an installed copy.
# The overrides are only honoured by an unpackaged shell.
DEV_MCP_ENV="$SHELL_DIR/../dev-mcp-env.sh"
if [[ -f "$DEV_MCP_ENV" ]]; then
  # shellcheck source=/dev/null
  source "$DEV_MCP_ENV"
fi

watcher_args=()
if ((!BUILD)); then watcher_args+=(--no-build); fi
if ((!SANDBOX)); then watcher_args+=(--no-sandbox); fi
if [[ ${#EXTRA_ARGS[@]} -gt 0 ]]; then watcher_args+=(-- "${EXTRA_ARGS[@]}"); fi
if [[ ${#watcher_args[@]} -gt 0 ]]; then
  set -- "${watcher_args[@]}"
else
  set --
fi

exec env OCTOP_DESKTOP_BACKEND_URL="$BACKEND_URL" \
  OCTOP_DASHBOARD_DIR="$DASHBOARD_DIR" \
  OCTOP_DASHBOARD_DEV=1 \
  OCTOP_DASHBOARD_SOURCE="$REPO_ROOT/dashboard" \
  OCTOP_DASHBOARD_DEV_PORT="${OCTOP_DASHBOARD_DEV_PORT:-5173}" \
  node "$SCRIPT_DIR/dev-watch.mjs" "$@"
