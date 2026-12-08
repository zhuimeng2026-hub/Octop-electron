#!/usr/bin/env bash
# Publish a GitHub Release to a CNB (cnb.cool) release in one go.
#
#   scripts/cnb-release/publish_from_github.sh --tag v1.6.0 [--source-repo owner/repo]
#       [--repo mengxa.com/ZHIYINGJIANG] [--work-dir <dir>]
#       [--platform windows|all]
#
# Steps:
#   1. download the release assets that belong to the platform this round
#      delivers (CNB accepts attachments up to 5 GB, so the Windows green
#      package is uploaded directly instead of being linked out to GitHub)
#   2. build the release notes from the GitHub release body
#   3. sync the download page into the CNB release repository
#   4. create the CNB release and upload the assets
#
# Tokens:
#   CNB    $CNB_TOKEN / ~/.cnb_token
#   GitHub $GH_TOKEN / ~/.github_token / ~/.git-credentials / the gh CLI
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPTS="${REPO_ROOT}/scripts/cnb-release"

tag=""
source_repo=""
repo="mengxa.com/ZHIYINGJIANG"
work_dir=""
# This round delivers the Windows client only — see docs/desktop-windows-build.md.
platform="windows"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tag) tag="$2"; shift 2 ;;
    --source-repo) source_repo="$2"; shift 2 ;;
    --repo) repo="$2"; shift 2 ;;
    --work-dir) work_dir="$2"; shift 2 ;;
    --platform) platform="$2"; shift 2 ;;
    *) echo "usage: $0 --tag <v1.2.3> [--source-repo owner/repo] [--repo owner/repo] [--work-dir d] [--platform windows|all]" >&2; exit 2 ;;
  esac
done

[[ -n "$tag" ]] || { echo "usage: $0 --tag <v1.2.3> ..." >&2; exit 2; }
source_repo="${source_repo:-${GITHUB_REPOSITORY:-zhuimeng2026-hub/Octop}}"

if [[ -z "$work_dir" ]]; then
  work_dir="$(mktemp -d "${TMPDIR:-/tmp}/octop-cnb-XXXXXX")"
  trap 'rm -rf "$work_dir"' EXIT
fi
assets_dir="${work_dir}/assets"
mkdir -p "$assets_dir"

# --- the GitHub token ------------------------------------------------------
gh_token="${GH_TOKEN:-}"
if [[ -z "$gh_token" && -f "${HOME}/.github_token" ]]; then
  gh_token="$(tr -d '[:space:]' < "${HOME}/.github_token")"
fi
if [[ -z "$gh_token" && -f "${HOME}/.git-credentials" ]]; then
  gh_token="$(python3 - "${HOME}/.git-credentials" <<'PY'
import re, sys
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    m = re.search(r"https://[^:]+:([^@]+)@github\.com", line)
    if m:
        print(m.group(1))
        break
PY
)"
fi
if [[ -z "$gh_token" ]] && command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  gh_token="$(gh auth token 2>/dev/null || true)"
fi
if [[ -z "$gh_token" ]]; then
  echo "::error::no GitHub token: set GH_TOKEN, write ~/.github_token, or log in with gh" >&2
  exit 1
fi

# --- the CNB token ---------------------------------------------------------
cnb_token="${CNB_TOKEN:-}"
if [[ -z "$cnb_token" && -f "${HOME}/.cnb_token" ]]; then
  # ~/.cnb_token holds "cnb:<token>" — the password part is the bearer token.
  cnb_token="$(tr -d '[:space:]' < "${HOME}/.cnb_token" | sed 's/^cnb://')"
fi
if [[ -z "$cnb_token" ]]; then
  echo "::error::no CNB token: set CNB_TOKEN or write it to ~/.cnb_token" >&2
  exit 1
fi

# --- 1. the assets that belong on the release ------------------------------
echo "Reading the release ${source_repo}@${tag} (platform: ${platform})"
GH_TOKEN="${gh_token}" python3 "${SCRIPTS}/list_release_assets.py" \
  --repo "${source_repo}" --tag "${tag}" --platform "${platform}" > "${work_dir}/assets.tsv"

assets="$(cat "${work_dir}/assets.tsv")"

if [[ -z "$assets" ]]; then
  echo "::error::the release has no asset for platform ${platform}" >&2
  exit 1
fi

while IFS=$'\t' read -r name size url; do
  [[ -n "$name" ]] || continue
  name="${name%$'\r'}"
  size="${size%$'\r'}"
  url="${url%$'\r'}"
  echo "  downloading ${name}"
  # --fail: without it a 404 would be saved as the asset itself — a page of
  # HTML that later gets uploaded as if it were the artifact.
  curl -sSL --fail --max-time 1800 -H "Authorization: Bearer ${gh_token}" \
    -o "${assets_dir}/${name}" "$url"
  # A truncated download would be uploaded as a broken artifact. The size the
  # GitHub API reported is the contract.
  actual="$(wc -c < "${assets_dir}/${name}" | tr -d ' ')"
  if [[ -n "$size" && "$size" != "0" && "$actual" != "$size" ]]; then
    echo "::error::${name} is truncated: expected ${size} bytes, got ${actual}" >&2
    exit 1
  fi
done <<< "$assets"

# --- 2. the release notes ---------------------------------------------------
GH_TOKEN="${gh_token}" python3 "${SCRIPTS}/release_notes.py" \
  --repo "${source_repo}" --tag "${tag}" --platform "${platform}" \
  --cnb-repo "${repo}" \
  --out "${work_dir}/release-notes.md"
# Windows: python text-mode writes CRLF; normalise so markdown and metadata stay clean.
sed -i 's/\r$//' "${work_dir}/release-notes.md"

# --- 3. the download page ---------------------------------------------------
echo "Syncing the download page into ${repo}"
sha="$(python3 "${SCRIPTS}/push_readme.py" --repo "${repo}" --tag "${tag}" \
  --token "${cnb_token}" | tr -d '\r' | tail -1)"

# --- 4. the release ---------------------------------------------------------
bash "${SCRIPTS}/publish_release.sh" \
  --tag "${tag}" --repo "${repo}" --token "${cnb_token}" \
  --assets-dir "${assets_dir}" \
  --body-file "${work_dir}/release-notes.md"
