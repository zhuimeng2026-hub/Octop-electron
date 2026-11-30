#!/bin/bash
# Electron desktop shell against an already-running Octop backend (hot reload).
#
# S7: the shell hosts no backend of its own. This script does NOT start
# `octop run`; it points the shell at an external deployment and leaves the
# backend lifecycle to whoever owns that deployment (a server, or a separate
# terminal during backend development).
#
# The default target is the production deployment. Override it with
# OCTOP_DEV_REMOTE_URL to develop against another one:
#
#   OCTOP_DEV_REMOTE_URL=http://127.0.0.1:8088 ./package-dev.sh
#
# For the Electron shell's own dev loop (Vite hot reload for dashboard/),
# prefer `desktop/src/scripts/run-dev.sh` (`pnpm dev`).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
REMOTE="${OCTOP_DEV_REMOTE_URL:-https://ocbot.aixifs.com/videogen}"
URL="${OCTOP_DESKTOP_URL:-$REMOTE}"
HEALTH="${URL%/}/api/health"
SHELL_DIR="$REPO/desktop/src"
ELECTRON_EXE="$SHELL_DIR/node_modules/electron/dist/electron.exe"

# Electron shell prerequisites (the Wails/Go toolchain is no longer used).
if [[ ! -x "$ELECTRON_EXE" ]] && [[ ! -f "$SHELL_DIR/node_modules/electron/dist/electron" ]]; then
  echo "Electron is not installed in desktop/src." >&2
  echo "  cd desktop/src && pnpm install  (pnpm via 'corepack enable pnpm')" >&2
  exit 1
fi
if [[ ! -f "$SHELL_DIR/out/main/index.js" ]]; then
  echo "Electron shell is not built — run 'cd desktop/src && pnpm run build' first." >&2
  exit 1
fi

# The backend must already be reachable — this script deliberately starts no
# local one (S7).
if ! curl -sf -o /dev/null --max-time 2 "$HEALTH"; then
  echo "backend not reachable at ${URL}" >&2
  echo "  start it separately (it is a server concern, not the shell's)," >&2
  echo "  or set OCTOP_DEV_REMOTE_URL to a deployment that is up." >&2
  exit 1
fi

echo "using backend ${URL} (started elsewhere — the shell starts none)"

# Electron reads OCTOP_DESKTOP_URL (remote Dashboard) and OCTOP_DESKTOP_BACKEND_URL
# (API/WS upstream, S7) from the environment. The Wails-era DEV / AUTH_URL
# variables are no longer read by the shell.
cd "$SHELL_DIR"
OCTOP_DESKTOP_BACKEND_URL="$URL" OCTOP_DESKTOP_URL="$URL" "$ELECTRON_EXE" .
