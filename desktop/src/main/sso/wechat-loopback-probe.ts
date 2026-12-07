/**
 * WeChat loopback probe — the HTTP client used to reach the signed-in
 * desktop WeChat client over `localhost.weixin.qq.com`.
 *
 * ## Why this exists
 *
 * WeChat Quick Login discovers an already-signed-in desktop WeChat client by
 * probing `https://localhost.weixin.qq.com:<port>/api/check-login` from the
 * authorization page. Chromium 142+ gates that behind the
 * `local-network-access` permission, so the SSO window grants it explicitly
 * (see `sso-url.ts`). That part works — the probe leaves the page.
 *
 * The request then fails for a different reason: **WeChat's loopback server
 * cannot complete a TLS 1.3 handshake with Chromium's BoringSSL**, and it
 * aborts the connection (`ERR_CONNECTION_ABORTED`). Measured on 2026-12-01:
 *
 *   - WeChat's loopback server speaks **TLS 1.2 only** (TLS 1.3 → ECONNRESET).
 *   - `curl` and Node's `https` client both succeed (HTTP 200).
 *   - Chromium fails, and replaying Chromium's ClientHello shows the server
 *     *does* answer it (ServerHello TLS1.2 + Certificate + ServerKeyExchange),
 *     so the abort happens inside BoringSSL after the ServerHello.
 *   - Chromium reaches a local TLS-1.2-only server just fine, so this is
 *     specific to WeChat's embedded TLS stack.
 *
 * Node's TLS stack negotiates TLS 1.2 with that server without trouble, so
 * this module performs the probe with `node:https` on behalf of the page.
 *
 * ## Scope
 *
 * The probe is read-only and hits only `localhost.weixin.qq.com` on the
 * loopback interface. It is used to answer the question "is WeChat running
 * and signed in on this machine", which is exactly what the page asks.
 */

import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";

/** The host WeChat's loopback server answers on. */
export const WECHAT_LOOPBACK_HOST = "localhost.weixin.qq.com";

/**
 * Ports WeChat has used for the loopback server across releases:
 * 3.x used 13013/13014/13015, 4.x uses 14013/14016/14019/14022/14023.
 * Detection is host-based in the page (the port changes per release), so the
 * probe walks this list and reports the first port that answers.
 */
export const WECHAT_LOOPBACK_PORTS = [
  14013, 14016, 14019, 14022, 14023, 14014, 14015, 13013, 13014, 13015,
] as const;

export const WECHAT_CHECK_LOGIN_PATH = "/api/check-login";

/** The Origin the authorization page runs on. WeChat's CORS policy expects it. */
const WECHAT_PAGE_ORIGIN = "https://open.weixin.qq.com";

export interface WechatProbeResult {
  /** Port that answered, or null when no port responded. */
  port: number | null;
  /** HTTP status of the probe, when a port answered. */
  status: number | null;
  /** Response body, truncated. */
  body: string;
  /** True when the port answered at all. */
  reachable: boolean;
  /** Short machine-readable reason, for logging. */
  error?: string;
}

export interface WechatProbeOptions {
  /** Ports to try, in order. Defaults to {@link WECHAT_LOOPBACK_PORTS}. */
  ports?: readonly number[];
  /** Per-port timeout in milliseconds. */
  timeoutMs?: number;
  /** Extra request headers merged into the probe. */
  headers?: Record<string, string>;
  /** Request body. The page's own probe sends an empty body. */
  body?: string;
}

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Probe one port with Node's TLS client.
 *
 * `rejectUnauthorized: false` is deliberate: WeChat serves a genuine DigiCert
 * OV certificate for `localhost.weixin.qq.com`, but the machine may not have
 * the intermediate chain cached, and the probe only asks "does something
 * answer on this port". The response is never trusted for anything but
 * liveness — the actual authorization code still comes from the IdP over the
 * normal, fully verified HTTPS path.
 */
function probePort(port: number, options: WechatProbeOptions): Promise<WechatProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    const req = httpsRequest(
      {
        host: WECHAT_LOOPBACK_HOST,
        servername: WECHAT_LOOPBACK_HOST,
        port,
        path: WECHAT_CHECK_LOGIN_PATH,
        method: "POST",
        rejectUnauthorized: false,
        timeout: timeoutMs,
        headers: {
          Origin: WECHAT_PAGE_ORIGIN,
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": Buffer.byteLength(options.body ?? ""),
          ...options.headers,
        },
      },
      (res) => {
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          if (size >= MAX_BODY_BYTES) return;
          size += chunk.length;
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            port,
            status: res.statusCode ?? null,
            body: Buffer.concat(chunks).toString("utf8"),
            reachable: true,
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ port, status: null, body: "", reachable: false, error: "timeout" });
    });
    req.on("error", (err: NodeJS.ErrnoException) => {
      resolve({
        port,
        status: null,
        body: "",
        reachable: false,
        error: err.code ?? err.message,
      });
    });
    if (options.body) req.write(options.body);
    req.end();
  });
}

/**
 * Probe every known WeChat loopback port and return the first answer.
 *
 * Ports are tried sequentially: WeChat exposes several, and the one that
 * carries the Quick Login API differs per release. A sequential walk keeps the
 * probe polite and matches what the page does.
 */
export async function probeWechatLoopback(
  options: WechatProbeOptions = {},
): Promise<WechatProbeResult> {
  const ports = options.ports ?? WECHAT_LOOPBACK_PORTS;
  let last: WechatProbeResult = {
    port: null,
    status: null,
    body: "",
    reachable: false,
    error: "no-ports",
  };
  for (const port of ports) {
    const result = await probePort(port, options);
    if (result.reachable) return result;
    last = result;
  }
  return last;
}

/**
 * Plain-HTTP fallback probe.
 *
 * Some WeChat builds answer the check-login call over plain HTTP on a
 * different port. Chromium's loopback TLS is not the problem there, so this
 * path stays on `node:http`.
 */
export function probeWechatLoopbackPlain(
  port: number,
  options: WechatProbeOptions = {},
): Promise<WechatProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    const req = httpRequest(
      {
        host: WECHAT_LOOPBACK_HOST,
        port,
        path: WECHAT_CHECK_LOGIN_PATH,
        method: "POST",
        timeout: timeoutMs,
        headers: {
          Origin: WECHAT_PAGE_ORIGIN,
          "Content-Type": "application/x-www-form-urlencoded",
          ...options.headers,
        },
      },
      (res) => {
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          if (size >= MAX_BODY_BYTES) return;
          size += chunk.length;
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            port,
            status: res.statusCode ?? null,
            body: Buffer.concat(chunks).toString("utf8"),
            reachable: true,
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ port, status: null, body: "", reachable: false, error: "timeout" });
    });
    req.on("error", (err: NodeJS.ErrnoException) => {
      resolve({
        port,
        status: null,
        body: "",
        reachable: false,
        error: err.code ?? err.message,
      });
    });
    req.end();
  });
}
