/**
 * Backend transport for the desktop shell (§5.2).
 *
 * The Dashboard's API traffic reaches the external backend through
 * ``octop://app/api/*`` → the main process → the backend. Which network path
 * that hop takes decides whether a login feels instant or glacial:
 *
 * - Chromium's stack (``net.fetch`` / ``session.fetch``) resolves the system
 *   proxy (WinINET / PAC / WPAD). On a machine whose proxy is ON, every
 *   request to the backend pays the proxy hop — measured 1.5–4.9 s per
 *   request on a clash + fake-ip setup, versus 45–214 ms direct.
 * - The backend is the user's own service; reaching it directly is the
 *   normal case.
 *
 * So the shell keeps **two** Chromium sessions:
 *
 * - a dedicated *direct* session (``mode: "direct"``) used for the backend;
 * - the default session, which keeps the system proxy for everything else
 *   (update checks, links the user opens, …).
 *
 * The direct path is not assumed to work: a network that only reaches the
 * backend through a proxy must keep working. The transport probes once
 * (``warm``) and falls back to the system-proxy session on any network-level
 * failure, then re-probes later so a changed network is picked up.
 *
 * The probe also pays the TLS handshake *before* the user clicks "微信登录".
 * A cold handshake to the backend costs 1.2–2.9 s on a slow path; paying it
 * during boot removes it from the login timeline.
 */

export type BackendRoute = "unknown" | "direct" | "system-proxy";

/** A transport request: only what the protocol handler needs. */
export interface BackendRequestInit {
  method: string;
  headers: Record<string, string>;
  body?: BodyInit | null;
  duplex?: "half";
  signal?: AbortSignal;
}

export interface BackendTransportDeps {
  /** Chromium fetch on the dedicated direct session. */
  directFetch: (url: string, init: BackendRequestInit) => Promise<Response>;
  /** Chromium fetch on the default session (system proxy semantics). */
  systemFetch: (url: string, init: BackendRequestInit) => Promise<Response>;
  log?: (line: string) => void;
  /** Timeout for the boot-time probe. */
  probeTimeoutMs?: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

/**
 * The endpoint used to warm the connection to the backend.
 *
 * ``/api/setup/status`` is public (the login page needs it), answers with a
 * few hundred bytes, and lives on the same origin as every other API call —
 * so one probe warms the pool the login path will use.
 */
export function backendWarmUrl(base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  return `${trimmed}/api/setup/status`;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
}

export class BackendTransport {
  private route: BackendRoute = "unknown";
  private readonly deps: BackendTransportDeps;

  constructor(deps: BackendTransportDeps) {
    this.deps = deps;
  }

  /** The path currently in use. Exposed for the shell log. */
  get currentRoute(): BackendRoute {
    return this.route;
  }

  /**
   * Pay the connection setup before the user asks for it.
   *
   * Never throws and never blocks the caller: it runs in the background and
   * only decides which session the API path uses.
   */
  async warm(base: string): Promise<void> {
    const url = backendWarmUrl(base);
    const timeout = this.deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const started = Date.now();
    try {
      const res = await this.deps.directFetch(url, {
        method: "GET",
        headers: {},
        signal: AbortSignal.timeout(timeout),
      });
      const ms = Date.now() - started;
      if (!res.ok) {
        // An HTTP answer means the path works; the status is the backend's
        // business, not the network's.
        this.route = "direct";
        this.log(`backend route=direct probe=${res.status} ms=${ms}`);
        return;
      }
      this.route = "direct";
      this.log(`backend route=direct probe=${res.status} ms=${ms}`);
    } catch (err) {
      const ms = Date.now() - started;
      this.route = "system-proxy";
      this.log(
        `backend route=system-proxy probe failed ms=${ms} ` +
          `error=${isAbortError(err) ? "timeout" : String(err).slice(0, 120)}`,
      );
    }
  }

  /**
   * Send one request to the backend.
   *
   * Direct first; on a network-level failure fall back to the system-proxy
   * session. HTTP status codes are *not* failures here — only a rejected
   * promise (DNS, connect, TLS, timeout) means "this path is broken".
   */
  async fetch(target: string, init: BackendRequestInit): Promise<Response> {
    if (this.route === "system-proxy") {
      try {
        return await this.deps.systemFetch(target, init);
      } catch (err) {
        // The network may have changed (proxy switched off, VPN dropped).
        // Give the direct path one chance before giving up.
        this.log(`backend system-proxy request failed; retrying direct`);
        try {
          const res = await this.deps.directFetch(target, init);
          this.route = "direct";
          return res;
        } catch {
          this.route = "unknown";
          throw err;
        }
      }
    }

    try {
      return await this.deps.directFetch(target, init);
    } catch (err) {
      this.log(`backend direct request failed; falling back to system proxy`);
      try {
        const res = await this.deps.systemFetch(target, init);
        this.route = "system-proxy";
        return res;
      } catch {
        // Both paths are broken: the caller sees the original failure and the
        // next request re-probes instead of trusting a stale route.
        this.route = "unknown";
        throw err;
      }
    }
  }

  private log(line: string): void {
    this.deps.log?.(line);
  }
}
