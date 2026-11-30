#!/bin/bash
# Electron desktop shell against a source Octop (hot reload). Not ~/.octop/portable.
# Starts Octop in this shell and stops it when Electron / this script exits.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${OCTOP_PORT:-8088}"
URL="${OCTOP_DESKTOP_URL:-http://127.0.0.1:${PORT}}"
HEALTH="${URL%/}/api/health"
SHELL_DIR="$REPO/desktop/src"
ELECTRON_EXE="$SHELL_DIR/node_modules/electron/dist/electron.exe"

if [[ ! -x "$ELECTRON_EXE" ]] && [[ ! -f "$SHELL_DIR/node_modules/electron/dist/electron" ]]; then
  echo "Electron is not installed in desktop/src." >&2
  echo "  cd desktop/src && pnpm install  (pnpm via 'corepack enable pnpm')" >&2
  exit 1
fi
if [[ ! -f "$SHELL_DIR/out/main/index.js" ]]; then
  echo "Electron shell is not built — run 'cd desktop/src && pnpm run build' first." >&2
  exit 1
fi

octop_pid=""
cleaned=0

cleanup() {
  [[ "$cleaned" -eq 1 ]] && return
  cleaned=1
  trap - EXIT INT TERM
  if [[ -n "$octop_pid" ]] && kill -0 "$octop_pid" 2>/dev/null; then
    kill -TERM "$octop_pid" 2>/dev/null || true
    wait "$octop_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if curl -sf -o /dev/null --max-time 1 "$HEALTH"; then
  echo "Octop already listening at ${URL}; stop it first so this script can own the process." >&2
  exit 1
fi

echo "starting octop --reload on port ${PORT}"
(
  cd "$REPO"
  # Env overrides apply for this process and are not written back to config.json.
  exec env OCTOP_DESKTOP=1 OCTOP_BIND_HOST=127.0.0.1 OCTOP_PORT="$PORT" uv run octop run --reload
) &
octop_pid=$!

for _ in $(seq 1 60); do
  if curl -sf -o /dev/null --max-time 1 "$HEALTH"; then
    break
  fi
  if ! kill -0 "$octop_pid" 2>/dev/null; then
    echo "Octop 进程在就绪前退出了，请查看上方日志。" >&2
    exit 1
  fi
  sleep 0.5
done

if ! curl -sf -o /dev/null --max-time 1 "$HEALTH"; then
  echo "Octop 未在 30 秒内就绪（${URL}）。" >&2
  echo "请查看上方 octop run 的输出；常见原因：端口被占用、依赖缺失，或服务启动失败。" >&2
  exit 1
fi

# Electron reads OCTOP_DESKTOP_URL to load the source backend directly.
cd "$SHELL_DIR"
OCTOP_DESKTOP_URL="$URL" "$ELECTRON_EXE" .
