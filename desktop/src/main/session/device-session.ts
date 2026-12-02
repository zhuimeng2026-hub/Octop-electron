import type { IssuedSession } from "../../shared/ipc-contract";
import { desktopLog } from "../log/desktop-log";
import type { DeviceCredentialStore } from "./device-credential";

/**
 * Trades the stored device credential for a JWT (§7 accounts).
 *
 * Runs in the main process only: the renderer asks for a token, never for the
 * credential.
 *
 * **Loopback-only, and disabled for the S7 external backend.** The three
 * `/api/auth/device/*` endpoints refuse anything that is not a loopback client
 * of a shell that set `OCTOP_DESKTOP_SHELL=1`
 * (`src/octop/api/routers/auth_device.py` → `_require_desktop_loopback`). That
 * was true while the shell spawned its own sidecar; since S7 the green build
 * talks to `https://ocbot.aixifs.com/videogen` instead, where the call can only
 * end in a 403. So every operation here first checks
 * `isLoopbackBackendUrl(baseUrl())` and answers "no session" without touching
 * the network — a WeChat SSO user falls back to the login page instead.
 *
 * The credential and the `uname === "local"` eligibility rule are unchanged;
 * re-enabling this for a remote backend is a separate requirement that has to
 * redesign the server-side trust boundary first.
 */

export interface DeviceSessionOptions {
  store: DeviceCredentialStore;
  /**
   * External backend base URL, or null while API admission is closed.
   *
   * Only an `http:` loopback backend may be used for device sessions — see
   * `isLoopbackBackendUrl`. Remote backends are refused remotely, so asking
   * is pointless and only produces 403 noise in the shell log.
   */
  baseUrl: () => string | null;
  /** Device label recorded server-side, e.g. "darwin-arm64". */
  label: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Hosts the backend accepts as a desktop client (`_LOOPBACK_HOSTS`).
 *
 * `URL#hostname` keeps the brackets on an IPv6 literal and normalises the
 * IPv4-mapped form to `[::ffff:7f00:1]`, so both spellings are listed.
 */
const LOOPBACK_HOSTS = new Set([
  "127.0.0.1",
  "::1",
  "[::1]",
  "::ffff:127.0.0.1",
  "[::ffff:127.0.0.1]",
  "[::ffff:7f00:1]",
]);

/**
 * True when device sessions may be attempted against this backend.
 *
 * The server's rule is loopback **and** plain `http:` (a TLS hop would make the
 * peer address unknowable to it). Anything else — including every S7 external
 * backend — returns false.
 */
export function isLoopbackBackendUrl(raw: string | null | undefined): boolean {
  const value = (raw ?? "").trim();
  if (!value) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  return LOOPBACK_HOSTS.has(parsed.hostname);
}

interface JsonResponse {
  status: number;
  data: unknown;
}

export class DeviceSessionClient {
  // Assigned field-by-field: parameter properties are not supported by the
  // strip-only TypeScript loader the tests use.
  private readonly options: DeviceSessionOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  /** Backend URL already reported as "device sessions disabled". */
  private warnedBase: string | null = null;

  constructor(options: DeviceSessionOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  /**
   * Bind the stored credential to the signed-in user.
   *
   * Called whenever the renderer has a valid JWT (first setup, a later login, or
   * any request after an app upgrade) so an install that predates this feature
   * registers itself without user action.
   */
  async register(accessToken: string): Promise<boolean> {
    if (!accessToken) return false;
    if (!this.enabled()) return false;
    const { secret } = await this.options.store.getOrCreate();
    const res = await this.post(
      "/api/auth/device/register",
      { device_token: secret, label: this.options.label },
      accessToken,
    );
    if (res.status !== 200) {
      desktopLog().warn(`[desktop] device registration returned ${res.status}`);
      return false;
    }
    desktopLog().info("[login] device session registered");
    return true;
  }

  /** Mint a fresh JWT, or null when there is no usable credential. */
  async renew(): Promise<IssuedSession | null> {
    if (!this.enabled()) return null;
    const secret = await this.options.store.read();
    if (!secret) return null;
    const res = await this.post("/api/auth/device/token", { device_token: secret });
    if (res.status !== 200) {
      desktopLog().warn(`[desktop] device session renewal returned ${res.status}`);
      return null;
    }
    const body = res.data as Partial<IssuedSession> | null;
    if (!body || typeof body.access_token !== "string" || !body.access_token) return null;
    desktopLog().info("[login] device session renewed");
    return {
      access_token: body.access_token,
      expires_in: typeof body.expires_in === "number" ? body.expires_in : 0,
    };
  }

  /** Stop future renewals for this install (the JWT in hand keeps working). */
  async revoke(accessToken: string): Promise<boolean> {
    if (!accessToken) return false;
    // The local credential is only dropped on a server confirmation, so a
    // refused revocation keeps it on disk for a later loopback session.
    if (!this.enabled()) return false;
    const res = await this.post("/api/auth/device/revoke", {}, accessToken);
    if (res.status !== 200) return false;
    await this.options.store.clear();
    return true;
  }

  /**
   * Whether this backend may be asked at all.
   *
   * Logged once per refused backend rather than per call: sliding renewal can
   * fire on every 401, and one explanatory line beats a flood of noise.
   */
  private enabled(): boolean {
    const base = this.options.baseUrl();
    if (!base) return false;
    if (isLoopbackBackendUrl(base)) return true;
    this.warnDisabled(base);
    return false;
  }

  private warnDisabled(base: string): void {
    if (this.warnedBase === base) return;
    this.warnedBase = base;
    desktopLog().info(
      `[desktop] device sessions disabled for non-loopback backend ${base} (S7: use SSO)`,
    );
  }

  private async post(path: string, body: unknown, accessToken?: string): Promise<JsonResponse> {
    const base = this.options.baseUrl();
    if (!base) return { status: 0, data: null };
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    try {
      const res = await this.fetchImpl(base + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      return { status: res.status, data };
    } catch (err) {
      // Sidecar restarting, port not up yet, or a slow machine: the caller just
      // falls back to the login screen. Log the message only — a stack trace on
      // every boot attempt would drown the desktop log.
      const detail = err instanceof Error ? err.message : String(err);
      desktopLog().warn(`[desktop] ${path} failed: ${detail}`);
      return { status: 0, data: null };
    }
  }
}
