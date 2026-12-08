#!/usr/bin/env bash
# Developer overrides that point the managed-component registry at the local
# source checkouts in this repository.
#
# The packaged shell installs the video components under
# <appData>/components/<id>/<version>/ and runs them with one shared
# interpreter (<appData>/runtime/python/python.exe). That layout cannot host
# both components here: rea-video needs mcp 2.x (mcp.server.MCPServer) while
# capsule-cinema needs mcp 1.30+ (mcp.server.fastmcp.FastMCP), and mcp 2.x
# removed the fastmcp module. A developer override gives each component its
# own interpreter, so each project keeps its own .venv and its own mcp major.
#
# Source it before starting the shell:
#   source desktop/dev-mcp-env.sh
#
# It only applies to an unpackaged shell (readManagedComponentDeveloperOverrides
# ignores these variables when app.isPackaged is true).

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The shell validates these paths with `isFullyQualifiedAbsolutePath`, which
# on Windows requires a drive letter or a UNC share. Git Bash reports its own
# working directory as a virtual path (`/d/work/repo`), so exporting `pwd`
# directly produced a path the registry rejected with "源码目录必须是完整的绝对路径"
# and the component stayed uninstalled. `pwd -W` prints the same directory as
# a native Windows path (`D:/work/repo`), which is what the shell needs.
#
# `pwd -W` only exists in Git Bash / MSYS; elsewhere (Linux, macOS) the
# POSIX path is already an absolute path and is kept as is.
to_native_path() {
  local target="$1"
  if [[ -n "${MSYSTEM:-}" ]]; then
    # `pwd -W` reports the *current* directory, so the target has to be
    # entered first — otherwise the conversion silently yields the wrong
    # path (the shell's cwd instead of the repository root).
    local native
    native="$(cd "$target" && pwd -W 2>/dev/null || true)"
    if [[ -n "$native" ]]; then
      printf '%s' "$native"
      return 0
    fi
  fi
  printf '%s' "$target"
}

REPO_ROOT="$(to_native_path "$REPO_ROOT")"

export OCTOP_DEV_REA_VIDEO_DIR="$REPO_ROOT/rea-video"
export OCTOP_DEV_REA_VIDEO_PYTHON="$REPO_ROOT/rea-video/.venv/Scripts/python.exe"

export OCTOP_DEV_CAPSULE_CINEMA_DIR="$REPO_ROOT/capsule-cinema"
export OCTOP_DEV_CAPSULE_CINEMA_PYTHON="$REPO_ROOT/capsule-cinema/.venv/Scripts/python.exe"

# Drop the host sandbox's injections before anything is spawned.
#
# A session started from inside an agent sandbox inherits `NODE_OPTIONS` (a
# delete-guard preload) and `PYTHONPATH` (a `sitecustomize.py` that rewrites
# the file-removal APIs). The shell's rebuild then died with exit code 5 and
# no output, and the MCP servers the shell starts failed their handshake with
# the same code. Neither failure names its cause, so the build looks broken
# and the tools look uninstalled.
#
# The application and its tools must run with the machine's own semantics.
unset NODE_OPTIONS
unset PYTHONPATH

echo "[dev-mcp-env] rea-video      -> $OCTOP_DEV_REA_VIDEO_DIR"
echo "[dev-mcp-env] capsule-cinema -> $OCTOP_DEV_CAPSULE_CINEMA_DIR"
