#!/bin/bash
# Desktop shell against an already-running Octop backend (hot reload).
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
WAILS3_PKG="github.com/wailsapp/wails/v3/cmd/wails3@latest"

if ! command -v go >/dev/null 2>&1; then
  echo "go is not installed (need Go 1.25+)." >&2
  echo "  macOS:  brew install go" >&2
  echo "  Linux:  https://go.dev/dl/" >&2
  echo "  then:   export PATH=\"\$(go env GOPATH)/bin:\$PATH\"" >&2
  exit 1
fi
if ! command -v wails3 >/dev/null 2>&1; then
  echo "wails3 is not installed." >&2
  echo "  go install ${WAILS3_PKG}" >&2
  echo "  export PATH=\"\$(go env GOPATH)/bin:\$PATH\"" >&2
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

cd "$REPO/desktop/src"
OCTOP_DESKTOP_BACKEND_URL="$URL" OCTOP_DESKTOP_URL="$URL" wails3 dev
