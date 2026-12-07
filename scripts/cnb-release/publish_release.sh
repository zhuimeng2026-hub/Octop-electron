#!/usr/bin/env bash
# Publish release assets to a CNB (cnb.cool) release.
#
#   scripts/cnb-release/publish_release.sh --tag v1.4.0 --repo mengxa.com/ZHIYINGJIANG \
#       --token <token> --assets-dir <dir> [--body-file <file>]
#
# CNB accepts a release attachment up to 5 GB, so the Windows green package
# (~1.1 GB) is uploaded directly — no "too big, link it from the notes"
# dance that the Gitee pipeline needed.
#
# The upload is CNB's three-step handshake:
#   1. POST /-/releases/{id}/asset-upload-url  -> presigned upload_url + verify_url
#   2. PUT the bytes to upload_url               (no auth header)
#   3. POST verify_url                           (auth header required)
#
# The tag must exist in the release repository. When the release does not
# exist yet it is created against the release repository's own branch —
# CNB rejects a target_commitish that is not a commit of the repository the
# release lives in, and the code repository is a different one.
set -euo pipefail

API_BASE="${CNB_API_BASE:-https://api.cnb.cool}"

usage() {
  echo "usage: $0 --tag <v1.2.3> --repo <owner/repo> --token <token> --assets-dir <dir> [--body-file <file>] [--no-overwrite]" >&2
  exit 2
}

tag=""
repo=""
token=""
assets_dir=""
body_file=""
overwrite="true"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tag) tag="$2"; shift 2 ;;
    --repo) repo="$2"; shift 2 ;;
    --token) token="$2"; shift 2 ;;
    --assets-dir) assets_dir="$2"; shift 2 ;;
    --body-file) body_file="$2"; shift 2 ;;
    --no-overwrite) overwrite="false"; shift ;;
    *) usage ;;
  esac
done

[[ -n "$tag" && -n "$repo" && -n "$assets_dir" ]] || usage
# Token: --token wins, then $CNB_TOKEN, then ~/.cnb_token.
if [[ -z "$token" ]]; then
  token="${CNB_TOKEN:-}"
fi
if [[ -z "$token" && -f "${HOME}/.cnb_token" ]]; then
  # ~/.cnb_token holds "cnb:<token>" — the password part is the bearer token.
  token="$(tr -d '[:space:]' < "${HOME}/.cnb_token" | sed 's/^cnb://')"
fi
[[ -n "$token" ]] || {
  echo "::error::no CNB token: pass --token, set CNB_TOKEN, or write it to ~/.cnb_token" >&2
  exit 1
}
if [[ ! "$tag" =~ ^v[0-9][0-9A-Za-z.+_-]*$ ]]; then
  echo "::error::invalid tag: ${tag}" >&2
  exit 1
fi
if [[ ! -d "$assets_dir" ]]; then
  echo "::error::assets directory does not exist: ${assets_dir}" >&2
  exit 1
fi

body=""
if [[ -n "$body_file" ]]; then
  if [[ ! -f "$body_file" ]]; then
    echo "::error::body file does not exist: ${body_file}" >&2
    exit 1
  fi
  body="$(cat "$body_file")"
  # The notes are published verbatim, so normalise CRLF — a notes file written
  # on Windows would otherwise reach the release page with Windows line ends.
  body="${body//$'\r'/}"
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/octop-cnb-release-XXXXXX")"
# rm -rf on a mktemp path can trip the host's safe-delete guard on Windows.
trap 'python3 - "$WORK_DIR" <<'"'"'PY'"'"' 2>/dev/null || true
import shutil, sys
try:
    shutil.rmtree(sys.argv[1], ignore_errors=True)
except OSError:
    pass
PY' EXIT

export CNB_API_BASE API_BASE_TOKEN="$token"

# --- 1. find or create the release ------------------------------------------
echo "Looking up the release ${repo}@${tag}"
release_json="$(python3 "${REPO_ROOT:-.}/scripts/cnb-release/cnb_release.py" \
  --repo "$repo" --tag "$tag" --token "$token" --action get 2>&1)" || {
  echo "$release_json" >&2
  exit 1
}
release_id="$(printf '%s' "$release_json" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))')"

if [[ -z "$release_id" ]]; then
  echo "Creating the release ${tag}"
  # target_commitish must exist in the RELEASE repository, not the code one.
  target="$(python3 "${REPO_ROOT:-.}/scripts/cnb-release/cnb_release.py" \
    --repo "$repo" --token "$token" --action target)"
  echo "  target_commitish = ${target}"
  release_json="$(python3 "${REPO_ROOT:-.}/scripts/cnb-release/cnb_release.py" \
    --repo "$repo" --tag "$tag" --token "$token" --action create \
    --body "$body" --target "$target")"
  release_id="$(printf '%s' "$release_json" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))')"
  if [[ -z "$release_id" ]]; then
    echo "::error::the created release has no id" >&2
    exit 1
  fi
  echo "  release id = ${release_id}"
else
  echo "  reusing release id = ${release_id}"
  if [[ -n "$body" ]]; then
    # The body carries the download links and the asset list. A re-publish with
    # fresh notes must update it, or the release page keeps advertising the
    # previous round's files.
    echo "  updating the release notes"
    python3 "${REPO_ROOT:-.}/scripts/cnb-release/cnb_release.py" \
      --repo "$repo" --release-id "$release_id" --token "$token" \
      --action update --body "$body" > /dev/null
  fi
fi

# --- 2. upload the attachments ----------------------------------------------
echo "Uploading the assets from ${assets_dir}"
uploaded=()
shopt -s nullglob
for path in "$assets_dir"/*; do
  [[ -f "$path" ]] || continue
  name="$(basename "$path")"
  size="$(wc -c < "$path" | tr -d ' ')"
  echo "  ${name} ($((size / 1024 / 1024)) MB)"
  python3 "${REPO_ROOT:-.}/scripts/cnb-release/cnb_release.py" \
    --repo "$repo" --release-id "$release_id" --token "$token" \
    --action upload --file "$path" --name "$name" --size "$size" \
    --overwrite "$overwrite"
  uploaded+=("$name")
done
shopt -u nullglob

echo "Uploaded ${#uploaded[@]} file(s) to https://cnb.cool/${repo}/-/releases/tag/${tag}"
echo "Download URLs:"
for name in "${uploaded[@]}"; do
  echo "  ${API_BASE}/${repo}/-/releases/download/${tag}/${name}"
done
