/**
 * Reverse-proxy the ``octop://app/api/*`` path to the external backend (§5.2).
 *
 * The renderer never learns the real port or any credential. The main process
 * strips hop-by-hop / connection-level headers and forwards the stream with
 * backpressure, so SSE and streaming responses are not buffered in memory.
 *
 * S7: the shell hosts no backend of its own. The upstream is always an
 * external service; the loopback sidecar this file used to forward to is gone.
 */

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Headers we always drop on the way to the backend (spoofable connection state). */
const STRIP_REQUEST = new Set(["host", "origin", "cookie", "content-length"]);

export function sanitizeForwardHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower)) return;
    if (STRIP_REQUEST.has(lower)) return;
    out[key] = value;
  });
  return out;
}

/**
 * Map ``octop://app/api/...`` to ``<base>/api/...`` on the external backend.
 *
 * ``base`` is an origin plus optional path prefix (the backend may be mounted
 * under a sub-path such as ``/videogen``). The request path is appended as-is
 * so the backend sees the same ``/api`` route it would serve directly.
 *
 * Returns null when no backend is configured — the caller must fail closed
 * rather than forward anywhere.
 */
export function toBackendUrl(
  base: string | null,
  pathname: string,
  search: string,
): string | null {
  if (!base) return null;
  const trimmed = base.replace(/\/+$/, "");
  const rest = pathname.replace(/^\/api/, "");
  return `${trimmed}/api${rest}${search}`;
}

/** Only the app's own ``/api/*`` route is proxied — everything else is static. */
export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}
