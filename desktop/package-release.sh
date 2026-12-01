#!/usr/bin/env bash
# Build one native Octop desktop release: Dashboard → portable runtime → Electron package.
# Run once per native platform; the GitHub Actions matrix runs all six variants.
# The Wails/Go shell was retired; packaging now goes through electron-builder.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=desktop/portable/_common.sh
source "${REPO_ROOT}/desktop/portable/_common.sh"

if ! command -v npm >/dev/null 2>&1 && [[ -s "${HOME}/.nvm/nvm.sh" ]]; then
  # shellcheck disable=SC1091
  source "${HOME}/.nvm/nvm.sh"
  nvm use 24 >/dev/null
fi

usage() {
  cat <<'EOF'
Usage: desktop/package-release.sh [platform] [--reuse-portable]

Platforms:
  darwin-arm64 darwin-amd64 linux-arm64 linux-amd64
  windows-arm64 windows-amd64

The platform defaults to the current native host. --reuse-portable skips
rebuilding desktop/portable/release/Octop-portable-<platform>-<version>.zip when it already exists.
EOF
}

plat=""
reuse_portable=0
for arg in "$@"; do
  case "$arg" in
    --reuse-portable) reuse_portable=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown option: $arg" >&2; usage >&2; exit 2 ;;
    *)
      if [[ -n "$plat" ]]; then
        echo "only one platform may be specified" >&2
        exit 2
      fi
      plat="$arg"
      ;;
  esac
done

if [[ -z "$plat" ]]; then
  plat="$(host_plat)"
fi
if ! is_known_plat "$plat"; then
  echo "unknown platform: $plat" >&2
  exit 2
fi
host="$(host_plat)"
if [[ "$plat" != "$host" ]]; then
  echo "Electron release packages require a native runner: requested=${plat}, host=${host}" >&2
  exit 2
fi
# Electron shell prerequisites: pnpm-installed deps and electron-builder config.
shell_dir="${REPO_ROOT}/desktop/src"
if [[ ! -d "$shell_dir/node_modules" ]]; then
  echo "desktop/src/node_modules is missing — run 'cd desktop/src && pnpm install' first." >&2
  exit 1
fi
if [[ ! -f "$shell_dir/electron-builder.config.ts" ]]; then
  echo "electron-builder.config.ts is missing in desktop/src." >&2
  exit 1
fi

arch="${plat##*-}"
ver="$(octop_version)"
portable_zip="${REPO_ROOT}/desktop/portable/release/$(portable_zip_basename "$plat")"
default_server_url="${OCTOP_DESKTOP_DEFAULT_SERVER_URL-https://ocbot.aixifs.com/videogen}"
video_components_url="${OCTOP_DESKTOP_VIDEO_COMPONENTS_URL-}"
thin_windows=0
if [[ "$plat" == windows-* && -n "$default_server_url" ]]; then
  thin_windows=1
fi

echo "[desktop-release] platform=${plat}"
echo "[desktop-release] building Dashboard"
make -C "$REPO_ROOT" build-frontend

if [[ "$thin_windows" == 1 ]]; then
  echo "[desktop-release] thin Windows client: skip portable Python runtime"
else
  if [[ "$reuse_portable" == 1 && -f "$portable_zip" ]]; then
    echo "[desktop-release] reusing ${portable_zip}"
  else
    echo "[desktop-release] building portable runtime"
    bash "${REPO_ROOT}/desktop/portable/bootstrap-runtime.sh" "$plat"
    bash "${REPO_ROOT}/desktop/portable/package.sh" "$plat"
  fi

  staging="${REPO_ROOT}/desktop/portable/release/Octop-${plat}"
  requirements="${REPO_ROOT}/desktop/portable/requirements-${plat}.txt"
  if [[ "$plat" == windows-* ]]; then
    portable_python="${staging}/runtime/python.exe"
  else
    portable_python="${staging}/runtime/bin/python3"
  fi
  if [[ ! -f "$portable_python" || ! -f "$requirements" ]]; then
    echo "portable staging is incomplete for ${plat}" >&2
    exit 1
  fi

  verify_args=(--packages "${staging}/packages" --requirements "$requirements")
  override_file="${REPO_ROOT}/desktop/portable/overrides-${plat}.txt"
  if [[ -f "$override_file" ]]; then
    verify_args+=(--overrides "$override_file")
  fi
  echo "[desktop-release] verifying portable imports"
  PYTHONNOUSERSITE=1 "$portable_python" \
    "${REPO_ROOT}/desktop/portable/verify_imports.py" "${verify_args[@]}"
fi

# ---------------------------------------------------------------- Electron shell
# The Electron shell reads extraResources from desktop/src/resources/portable.
# Stage the portable runtime there (CI's "Stage Electron runtime" step does the
# same), then build the shell and let electron-builder produce the native
# package for this platform — matching the octop-desktop.yml package job.
if [[ "$thin_windows" == 0 ]]; then
  echo "[desktop-release] staging portable runtime into resources/portable"
  rm -rf "${shell_dir}/resources/portable"
  mkdir -p "${shell_dir}/resources/portable"
  if [[ "$plat" == windows-* ]]; then
    cp "$portable_zip" "${shell_dir}/resources/portable/"
  else
    inner="${REPO_ROOT}/desktop/portable/release/Octop-${plat}"
    shopt -s dotglob nullglob
    cp -a "$inner"/. "${shell_dir}/resources/portable/"
    shopt -u dotglob nullglob
  fi
fi

echo "[desktop-release] building Electron shell + native package"
(
  cd "$shell_dir"
  pnpm run build
  case "$plat" in
    darwin-*) target=--mac ;;
    windows-*) target=--win ;;
    linux-*) target=--linux ;;
    *) echo "Unsupported Electron target: $plat" >&2; exit 1 ;;
  esac
  if [[ "$arch" == amd64 ]]; then eb_arch=--x64; else eb_arch=--arm64; fi
  # Bake URLs when provided (electron.vite.config.ts reads these envs at build).
  if [[ -n "$video_components_url" ]]; then
    export OCTOP_DESKTOP_VIDEO_COMPONENTS_URL="$video_components_url"
  fi
  if [[ -n "$default_server_url" ]]; then
    export OCTOP_DESKTOP_URL="$default_server_url"
    export OCTOP_DESKTOP_BACKEND_URL="$default_server_url"
  fi
  # CSC_* empties avoid electron-builder attempting to sign unsigned runners.
  CSC_LINK="" CSC_KEY_PASSWORD="" WIN_CSC_LINK="" WIN_CSC_KEY_PASSWORD="" \
    pnpm exec electron-builder --config electron-builder.config.ts \
      "$target" "$eb_arch" --publish never
)

# electron-builder artifactName: Octop-desktop-<plat>-<version>.<ext>
# Windows ships the no-install green package (ADR-004 §2.5 S5) — a zip of the
# app directory, not an NSIS installer.
ext="zip"; [[ "$plat" == darwin-* ]] && ext="dmg"; [[ "$plat" == linux-* ]] && ext="deb"
output="${shell_dir}/release/Octop-desktop-${plat}-${ver}.${ext}"
if [[ ! -s "$output" ]]; then
  echo "desktop release was not created: ${output}" >&2
  echo "release dir listing:" >&2
  ls -la "${shell_dir}/release/" >&2 || true
  exit 1
fi

echo "[desktop-release] complete"
echo "$output"
