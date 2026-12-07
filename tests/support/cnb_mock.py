"""A mock CNB (cnb.cool) OpenAPI for exercising scripts/cnb-release/ end to end.

The CNB publish path had never run in CI, so its failure modes were
untested: a progress line landing in stdout poisoned the release's
``target_commitish``, a download page still pointing at the previous release
was published silently, and a rejected token surfaced as "release not found".

``CNB_API_BASE`` makes the scripts talk to a configurable base, so pointing
them at this server drives the real scripts the way a release does.

The mock implements CNB's three-step attachment handshake:

    POST /-/releases/{id}/asset-upload-url  -> {upload_url, verify_url}
    PUT  <upload_url>                       -> the bytes
    POST <verify_url>                       -> the attachment is recorded

The GitHub side is mocked too, so the whole publish script can run.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

# The CNB paths (the repo slug is one path segment).
RELEASE_BY_TAG_RE = re.compile(r"^/(?P<repo>[^/]+/[^/]+)/-/releases/tags/(?P<tag>.+)$")
RELEASES_RE = re.compile(r"^/(?P<repo>[^/]+/[^/]+)/-/releases$")
RELEASE_ID_RE = re.compile(r"^/(?P<repo>[^/]+/[^/]+)/-/releases/(?P<rid>\d+)$")
UPLOAD_URL_RE = re.compile(r"^/(?P<repo>[^/]+/[^/]+)/-/releases/(?P<rid>\d+)/asset-upload-url$")
VERIFY_RE = re.compile(r"^/verify/(?P<token>[^/]+)/(?P<name>.+)$")
BRANCHES_RE = re.compile(r"^/(?P<repo>[^/]+/[^/]+)/-/git/branches$")
HEAD_RE = re.compile(r"^/(?P<repo>[^/]+/[^/]+)/-/git/head$")
# The GitHub side of the mock: the release metadata and the asset bytes.
GH_RELEASE_RE = re.compile(r"^/gh/repos/[^/]+/[^/]+/releases/tags/(?P<tag>.+)$")
GH_DOWNLOAD_RE = re.compile(r"^/gh/download/(?P<name>.+)$")


def _sha(seed: str) -> str:
    return hashlib.sha1(seed.encode("utf-8")).hexdigest()


class CnbMock:
    """An in-memory CNB OpenAPI. Use it as a context manager.

    ``fault`` injects failures: ``"403:releases,404:releases"`` makes every
    request whose path contains ``releases`` answer 403 (first match wins).
    """

    def __init__(self, fault: str = "") -> None:
        self.fault = fault
        self.requests: list[dict[str, Any]] = []
        self.branches: list[dict[str, str]] = [{"name": "main"}, {"name": "master"}]
        self.releases: dict[str, dict[str, Any]] = {}
        # Attachments: release id -> name -> bytes.
        self.assets: dict[int, dict[str, bytes]] = {}
        # The pending uploads: token -> (release id, name, expected size).
        self.pending: dict[str, tuple[int, str, int]] = {}
        # The bytes received by the presigned PUT, keyed by upload token.
        self.uploaded: dict[str, bytes] = {}
        # GitHub side: the asset bytes the mock serves and the sizes it reports.
        self.github_assets: dict[str, bytes] = {}
        self.github_sizes: dict[str, int] = {}
        # Assets the release promises but the server does not serve (404).
        self.github_missing: set[str] = set()
        self._next_id = 1000
        self._lock = threading.Lock()
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    # -- GitHub side -----------------------------------------------------------
    def set_github_asset(self, name: str, data: bytes, reported_size: int | None = None) -> None:
        """Serve ``data`` for ``name``; report ``reported_size`` bytes.

        A reported size larger than the served bytes simulates a truncated
        download.
        """
        self.github_assets[name] = data
        self.github_sizes[name] = len(data) if reported_size is None else reported_size

    def github_release(self, tag: str) -> dict[str, Any]:
        assets = [
            {
                "name": name,
                "size": self.github_sizes.get(name, len(data)),
                "browser_download_url": f"{self.web_base}/gh/download/{name}",
            }
            for name, data in sorted(self.github_assets.items())
        ]
        assets += [
            {
                "name": name,
                "size": 2048,
                "browser_download_url": f"{self.web_base}/gh/download/{name}",
            }
            for name in sorted(self.github_missing)
        ]
        return {"tag_name": tag, "body": f"Octop {tag}", "assets": assets}

    # -- lifecycle ------------------------------------------------------------
    def __enter__(self) -> CnbMock:
        self.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self.stop()

    def start(self) -> None:
        mock = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args: object) -> None:
                pass

            def _read_body(self) -> bytes:
                """Read the request body.

                Handles both Content-Length and chunked transfer encoding:
                urllib streams a file body with chunked encoding when it does
                not know the length up front.
                """
                if (self.headers.get("Transfer-Encoding") or "").lower() == "chunked":
                    chunks: list[bytes] = []
                    while True:
                        line = self.rfile.readline().strip()
                        if not line:
                            break
                        try:
                            size = int(line.split(b";")[0], 16)
                        except ValueError:
                            break
                        if size == 0:
                            # Consume the trailing CRLF and stop.
                            self.rfile.readline()
                            break
                        chunks.append(self.rfile.read(size))
                        self.rfile.readline()  # the CRLF after the chunk
                    return b"".join(chunks)
                length = int(self.headers.get("Content-Length") or 0)
                return self.rfile.read(length) if length else b""

            def _send(self, status: int, payload: Any) -> None:
                body = b"null" if payload is None else json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if body:
                    self.wfile.write(body)

            def _record(self, method: str, path: str, body: bytes) -> None:
                with mock._lock:
                    mock.requests.append(
                        {
                            "method": method,
                            "path": path,
                            "body": body[:8000].decode("utf-8", "replace"),
                        }
                    )

            def _fault(self, needle: str) -> int | None:
                for item in mock.fault.split(","):
                    if not item.strip():
                        continue
                    code, target = item.split(":", 1)
                    if target in needle:
                        return int(code)
                return None

            def _release_by_id(self, rid: str) -> dict[str, Any] | None:
                for release in mock.releases.values():
                    if str(release.get("id")) == rid:
                        return release
                return None

            def do_GET(self) -> None:  # noqa: N802 - http.server API
                body = self._read_body()
                self._record("GET", self.path, body)
                path = self.path
                fault = self._fault(path)
                if fault:
                    self._send(fault, {"message": "injected fault", "path": path})
                    return

                match = RELEASE_BY_TAG_RE.match(path)
                if match:
                    release = mock.releases.get(match.group("tag"))
                    if release is None:
                        self._send(404, {"message": "Not Found", "path": path})
                        return
                    self._send(200, release)
                    return

                match = BRANCHES_RE.match(path)
                if match:
                    self._send(200, mock.branches)
                    return

                match = HEAD_RE.match(path)
                if match:
                    self._send(200, {"name": "main", "id": _sha("main")})
                    return

                match = RELEASE_ID_RE.match(path)
                if match:
                    release = self._release_by_id(match.group("rid"))
                    if release is None:
                        self._send(404, {"message": "Not Found", "path": path})
                        return
                    self._send(200, release)
                    return

                # GitHub side, so the whole publish script can be driven.
                match = GH_RELEASE_RE.match(path)
                if match:
                    self._send(200, mock.github_release(match.group("tag")))
                    return

                match = GH_DOWNLOAD_RE.match(path)
                if match:
                    name = match.group("name")
                    data = mock.github_assets.get(name)
                    if data is None:
                        self._send(404, {"message": "Not Found", "path": path})
                        return
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return

                self._send(404, {"message": "Not Found", "path": path})

            def do_POST(self) -> None:  # noqa: N802 - http.server API
                body = self._read_body()
                self._record("POST", self.path, body)
                path = self.path
                fault = self._fault(path)
                if fault:
                    self._send(fault, {"message": "injected fault", "path": path})
                    return

                # The verification step of the upload handshake.
                match = VERIFY_RE.match(path)
                if match:
                    token = match.group("token")
                    pending = mock.pending.get(token)
                    if pending is None:
                        self._send(404, {"message": "unknown upload token"})
                        return
                    rid, name, expected = pending
                    data = mock.uploaded.get(token, b"")
                    if len(data) != expected:
                        self._send(
                            400,
                            {"message": (f"size mismatch: expected {expected}, got {len(data)}")},
                        )
                        return
                    mock.assets.setdefault(rid, {})[name] = data
                    release = self._release_by_id(str(rid))
                    if release is not None:
                        release.setdefault("assets", []).append({"name": name, "size": len(data)})
                    self._send(200, {"name": name, "size": len(data)})
                    return

                match = UPLOAD_URL_RE.match(path)
                if match:
                    payload = json.loads(body or b"{}")
                    rid = int(match.group("rid"))
                    name = payload.get("asset_name", "")
                    size = int(payload.get("size", 0))
                    token = _sha(f"{rid}:{name}:{size}")
                    mock.pending[token] = (rid, name, size)
                    self._send(
                        201,
                        {
                            "upload_url": f"{mock.web_base}/upload/{token}",
                            "verify_url": f"{mock.web_base}/verify/{token}/{name}",
                            "expires_in_sec": 3600,
                        },
                    )
                    return

                if RELEASES_RE.match(path):
                    payload = json.loads(body or b"{}")
                    tag = payload.get("tag_name", "")
                    with mock._lock:
                        mock._next_id += 1
                        release = {
                            "id": mock._next_id,
                            "tag_name": tag,
                            "name": payload.get("name", tag),
                            "target_commitish": payload.get("target_commitish", ""),
                            "body": payload.get("body", ""),
                            "assets": [],
                        }
                        mock.releases[tag] = release
                    self._send(201, release)
                    return

                self._send(404, {"message": "Not Found", "path": path})

            def do_PUT(self) -> None:  # noqa: N802 - http.server API
                body = self._read_body()
                self._record("PUT", self.path, body)
                path = self.path
                fault = self._fault(path)
                if fault:
                    self._send(fault, {"message": "injected fault", "path": path})
                    return
                # The presigned upload target: /upload/<token>
                if path.startswith("/upload/"):
                    token = path.rsplit("/", 1)[-1]
                    mock.uploaded[token] = body
                    self.send_response(200)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self._send(404, {"message": "Not Found", "path": path})

            def do_PATCH(self) -> None:  # noqa: N802 - http.server API
                body = self._read_body()
                self._record("PATCH", self.path, body)
                path = self.path
                fault = self._fault(path)
                if fault:
                    self._send(fault, {"message": "injected fault", "path": path})
                    return
                match = RELEASE_ID_RE.match(path)
                if match:
                    release = self._release_by_id(match.group("rid"))
                    if release is None:
                        self._send(404, {"message": "no such release"})
                        return
                    payload = json.loads(body or b"{}")
                    release.update(payload)
                    self._send(200, release)
                    return
                self._send(404, {"message": "Not Found", "path": path})

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    # -- helpers ---------------------------------------------------------------
    @property
    def port(self) -> int:
        assert self._server is not None
        return self._server.server_address[1]

    @property
    def api_base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def web_base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def github_api_base(self) -> str:
        """The base the scripts use for the GitHub side (``GITHUB_API_BASE``)."""
        return f"{self.web_base}/gh"

    def calls(self, method: str, suffix: str) -> list[dict[str, Any]]:
        return [r for r in self.requests if r["method"] == method and r["path"].endswith(suffix)]

    def uploaded_names(self) -> list[str]:
        """Every attachment name that made it through the handshake."""
        return sorted(name for files in self.assets.values() for name in files)
