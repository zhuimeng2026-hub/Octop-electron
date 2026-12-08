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

export OCTOP_DEV_REA_VIDEO_DIR="$REPO_ROOT/rea-video"
export OCTOP_DEV_REA_VIDEO_PYTHON="$REPO_ROOT/rea-video/.venv/Scripts/python.exe"

export OCTOP_DEV_CAPSULE_CINEMA_DIR="$REPO_ROOT/capsule-cinema"
export OCTOP_DEV_CAPSULE_CINEMA_PYTHON="$REPO_ROOT/capsule-cinema/.venv/Scripts/python.exe"

echo "[dev-mcp-env] rea-video      -> $OCTOP_DEV_REA_VIDEO_DIR"
echo "[dev-mcp-env] capsule-cinema -> $OCTOP_DEV_CAPSULE_CINEMA_DIR"
