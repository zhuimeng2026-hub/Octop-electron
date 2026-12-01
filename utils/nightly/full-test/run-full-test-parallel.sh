#!/usr/bin/env bash
# Compatibility entry point. All stages now use the canonical, fail-closed runner.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "$SCRIPT_DIR/run-full-test.sh" "$@"
