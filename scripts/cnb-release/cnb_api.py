"""CNB (cnb.cool) OpenAPI client for release publishing.

CNB's release API differs from GitHub's in three ways that matter here:

* attachments are not posted inline. The upload is a three-step handshake —
  ask for a presigned URL, ``PUT`` the bytes to it, then confirm with the
  verify URL. The presigned PUT carries no auth header; the confirmation
  does.
* ``asset-upload-url`` requires ``size`` to equal the real byte count, so
  the size is measured before asking for a slot.
* creating a release requires ``target_commitish`` to point at a commit
  that exists **in the release repository**. The code repository and the
  release repository are two different repositories, so a local SHA from
  the checkout is rejected with 400 "invalid commit revision" — the release
  repository's own branch name is used instead.

Every request carries ``Accept: application/json`` and
``Authorization: Bearer <token>``.
"""

from __future__ import annotations

import contextlib
import json
import os
import urllib.error
import urllib.request

API_BASE = os.environ.get("CNB_API_BASE", "https://api.cnb.cool")


class CnbError(RuntimeError):
    """A CNB API call that did not succeed."""


def _headers(token: str, *, json_body: bool = False) -> dict[str, str]:
    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {token}",
    }
    if json_body:
        headers["Content-Type"] = "application/json"
    return headers


def _request(
    method: str,
    url: str,
    token: str,
    *,
    body: dict | None = None,
    timeout: int = 60,
) -> tuple[int, str]:
    """Call the CNB API. Returns ``(status, text)``.

    A non-2xx status is returned, not raised: the callers decide whether
    a 404 means "not there yet" (create it) or "the token is wrong" (stop).
    """
    data = None
    headers = _headers(token, json_body=body is not None)
    if body is not None:
        data = json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        text = ""
        with contextlib.suppress(OSError):
            text = exc.read().decode("utf-8", "replace")
        return exc.code, text
    except urllib.error.URLError as exc:
        raise CnbError(f"cannot reach {url}: {exc.reason}") from exc


def _json(status: int, text: str, what: str) -> dict:
    if status < 200 or status >= 300:
        raise CnbError(f"{what} failed (HTTP {status}): {text[:300]}")
    try:
        return json.loads(text or "null") or {}
    except json.JSONDecodeError as exc:
        raise CnbError(f"{what} returned a non-JSON body: {text[:200]}") from exc


def get_release_by_tag(repo: str, tag: str, token: str) -> dict | None:
    """The release ``repo@tag``, or None when there is none yet.

    A 404 means "no release for this tag". 401/403 mean the token is not
    authorised for this repository — that is a different problem and the
    caller must not treat it as "create it".
    """
    status, text = _request("GET", f"{API_BASE}/{repo}/-/releases/tags/{tag}", token)
    if status == 200:
        return _json(status, text, f"reading the release of {tag}")
    if status == 404:
        return None
    if status in (401, 403):
        raise CnbError(
            f"CNB rejected the token (HTTP {status}). The token needs "
            f"repo-release:r / repo-release:rw on {repo}."
        )
    raise CnbError(f"cannot read the release of {tag} (HTTP {status}): {text[:300]}")


def resolve_target_commitish(repo: str, token: str) -> str:
    """A commitish that exists in the **release** repository.

    CNB rejects a release whose ``target_commitish`` is not a commit of the
    repository the release is created in. The code repository and the
    release repository differ, so a local SHA does not work — the release
    repository's default branch does.
    """
    status, text = _request("GET", f"{API_BASE}/{repo}/-/git/branches", token)
    if status == 200:
        try:
            branches = json.loads(text or "[]") or []
            for preferred in ("main", "master"):
                for branch in branches:
                    if isinstance(branch, dict) and branch.get("name") == preferred:
                        return preferred
            for branch in branches:
                if isinstance(branch, dict) and branch.get("name"):
                    return str(branch["name"])
        except json.JSONDecodeError:
            pass
    # Fallback: ask the repository for its HEAD.
    status, text = _request("GET", f"{API_BASE}/{repo}/-/git/head", token)
    if status == 200:
        try:
            info = json.loads(text or "null") or {}
            if info.get("name"):
                return str(info["name"])
        except json.JSONDecodeError:
            pass
    raise CnbError(
        f"cannot decide what the release should point at: {repo} has no "
        f"reachable branch or HEAD. Push an initial commit first."
    )


def create_release(
    repo: str,
    tag: str,
    body: str,
    token: str,
    *,
    name: str | None = None,
    target_commitish: str | None = None,
    make_latest: bool = True,
) -> dict:
    """Create a release and return it."""
    payload: dict = {
        "tag_name": tag,
        "name": name or tag,
        "body": body,
    }
    if make_latest:
        payload["make_latest"] = "true"
    if target_commitish:
        payload["target_commitish"] = target_commitish
    status, text = _request("POST", f"{API_BASE}/{repo}/-/releases", token, body=payload)
    return _json(status, text, f"creating the release {tag}")


def update_release_body(repo: str, release_id: str, body: str, token: str) -> dict:
    """Replace the release description."""
    status, text = _request(
        "PATCH",
        f"{API_BASE}/{repo}/-/releases/{release_id}",
        token,
        body={"body": body},
    )
    return _json(status, text, "updating the release notes")


def list_assets(repo: str, release_id: str, token: str) -> list[dict]:
    """The attachments of a release."""
    status, text = _request("GET", f"{API_BASE}/{repo}/-/releases/{release_id}", token)
    release = _json(status, text, "reading the release")
    assets = release.get("assets") or []
    return [a for a in assets if isinstance(a, dict)]


def upload_asset(
    repo: str,
    release_id: str,
    path: str,
    name: str,
    size: int,
    token: str,
    *,
    overwrite: bool = True,
    timeout: int = 3600,
) -> dict:
    """Upload one file as a release attachment.

    The three steps CNB requires:

    1. ``POST asset-upload-url`` with the exact byte count → a presigned
       ``upload_url`` (PUT, no auth) and a ``verify_url`` (POST, with auth);
    2. ``PUT`` the bytes to the presigned URL;
    3. ``POST`` the verify URL with the auth header to confirm.

    The size must match the real file size — CNB checks it against the
    upload.
    """
    slot_status, slot_text = _request(
        "POST",
        f"{API_BASE}/{repo}/-/releases/{release_id}/asset-upload-url",
        token,
        body={"asset_name": name, "size": size, "overwrite": overwrite},
    )
    slot = _json(slot_status, slot_text, f"getting the upload slot for {name}")
    upload_url = slot.get("upload_url")
    verify_url = slot.get("verify_url")
    if not upload_url or not verify_url:
        raise CnbError(f"the upload slot for {name} is missing upload_url / verify_url")

    _put_file(upload_url, path, timeout=timeout)

    # The confirmation MUST carry the auth header — without it CNB answers 401.
    confirm_status, confirm_text = _request("POST", verify_url, token, timeout=300)
    if confirm_status < 200 or confirm_status >= 300:
        raise CnbError(
            f"confirming the upload of {name} failed (HTTP {confirm_status}): {confirm_text[:300]}"
        )
    return {"name": name, "size": size}


def _put_file(url: str, path: str, *, timeout: int) -> None:
    """PUT the file to a presigned URL.

    The URL is presigned for a single PUT of the whole file, so the body is
    streamed rather than read into memory — a 1 GB attachment must not be
    buffered.
    """
    with open(path, "rb") as handle:
        request = urllib.request.Request(url, data=handle, method="PUT")
        try:
            with urllib.request.urlopen(request, timeout=timeout):
                pass
        except urllib.error.HTTPError as exc:
            text = ""
            with contextlib.suppress(OSError):
                text = exc.read().decode("utf-8", "replace")
            raise CnbError(
                f"uploading {os.path.basename(path)} failed (HTTP {exc.code}): {text[:300]}"
            ) from exc
        except urllib.error.URLError as exc:
            raise CnbError(f"uploading {os.path.basename(path)} failed: {exc.reason}") from exc


def download_url(repo: str, tag: str, name: str) -> str:
    """The public download URL of an attachment."""
    return f"{API_BASE}/{repo}/-/releases/download/{tag}/{name}"
