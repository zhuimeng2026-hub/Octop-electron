/**
 * Pure helpers for the desktop WeChat SSO bridge. Kept free of Electron
 * imports so the origin/path/code boundary can be unit tested under node:test
 * without booting Electron.
 */

/** The only SSO kind the desktop client supports (WeChat Open Platform). */
export const DESKTOP_SSO_KIND = "wechat_open";

export class SsoError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "SsoError";
    this.code = code;
  }
}

/**
 * WeChat Quick Login (微信快速登录, 微信 3.9.11+ on Windows / 4.0.0+ on Mac)
 * discovers an already-signed-in local WeChat client through a loopback
 * request from the authorization page. Chromium 142+ gates that behind the
 * `local-network-access` permission, so the SSO authorization window must
 * grant it explicitly — otherwise the page falls back to showing only a QR
 * code even though WeChat is signed in on this machine.
 *
 * The grant is scoped to the WeChat authorization origins only. It is applied
 * on a dedicated in-memory SSO session, never on the app's main session.
 */
export function isWeChatSsoOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.origin === "https://open.weixin.qq.com";
  } catch {
    return false;
  }
}

/**
 * Chromium split the original `local-network-access` permission into
 * `local-network` and `loopback-network`. Electron 45 ships Chromium 156 and
 * emits the new names; granting only the legacy name silently denies the
 * Quick Login probe (no permission-request callback, just a failed fetch).
 * Keep all three: older Electron still emits `local-network-access`.
 */
const LNA_PERMISSIONS = new Set(["local-network-access", "local-network", "loopback-network"]);

export function isLnaPermission(permission: string): boolean {
  return LNA_PERMISSIONS.has(permission);
}

/** All Chromium LNA permission names, for the iframe `allow` attribute. */
export const LNA_IFRAME_ALLOW = "local-network-access; local-network; loopback-network";

/**
 * Let the backend login document delegate LNA to the WeChat frame. The
 * frame also needs its own allow attribute. The Electron permission handlers
 * decide which requesting origin may use the delegated capability.
 */
export const LNA_RESPONSE_POLICY =
  'local-network-access=(self "https://open.weixin.qq.com"), local-network=(self "https://open.weixin.qq.com"), loopback-network=(self "https://open.weixin.qq.com")';

/** Only documents that participate in the SSO flow may receive LNA policy. */
export function isSsoPolicyDocument(resourceType: string, url: string, backendBase: string): boolean {
  try {
    const parsed = new URL(url);
    const backend = new URL(backendBase);
    if (parsed.protocol !== "https:" || backend.protocol !== "https:") return false;
    if (resourceType !== "mainFrame" || parsed.origin !== backend.origin) return false;
    const basePath = backend.pathname.replace(/\/+$/, "");
    return parsed.pathname === `${basePath}/login`;
  } catch {
    return false;
  }
}

/**
 * Add the LNA Permissions-Policy to a response, preserving unrelated
 * directives. Electron/Chromium parses this on navigation commit — injecting
 * it by mutating the DOM afterwards is too late.
 */
export function withLnaResponsePolicy(headers: Record<string, string[]>): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  let existing: string | undefined;
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "permissions-policy") {
      existing = Array.isArray(value) ? value.join(", ") : value;
      continue;
    }
    result[name] = value;
  }
  const kept = (existing ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && !/^(local-network-access|local-network|loopback-network)\s*=/.test(part));
  kept.push(LNA_RESPONSE_POLICY);
  result["Permissions-Policy"] = [kept.join(", ")];
  return result;
}

/** Minimal permission policy for the isolated SSO authorization session. */
export function shouldGrantSsoPermission(permission: string, requestingUrl: string): boolean {
  return isLnaPermission(permission) && isWeChatSsoOrigin(requestingUrl);
}

/**
 * `webContents.getURL()` is always the TOP-level page (our backend `/login`),
 * while the Quick Login probe is issued by the wxLogin.js iframe on
 * `open.weixin.qq.com`. Electron exposes the iframe's URL as
 * `details.requestingUrl`; use it first or the local-network-access grant is
 * evaluated against the wrong origin and the page falls back to a QR code.
 */
export function resolveSsoRequestingPage(
  webContentsUrl: string | undefined,
  detailsRequestingUrl: string | undefined,
): string {
  return detailsRequestingUrl || webContentsUrl || "";
}

/**
 * Quick Login probes the signed-in desktop WeChat client over HTTPS on
 * ``localhost.weixin.qq.com:<port>/api/check-login``. The probing itself is
 * done by WeChat's own wxLogin.js, which walks a port list; we only observe
 * it for logging. The port changed across WeChat releases (3.x used 13014,
 * 4.x uses 14013/14016/...), so detection is HOSTNAME-based, not port-based —
 * pinning a port would silently drop other WeChat versions.
 */
export function isWeChatLocalProbe(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "localhost.weixin.qq.com";
  } catch {
    return false;
  }
}

/**
 * Label the probe port for diagnostics only. Never gates behavior: the probe
 * is issued by wxLogin.js and we must not assume one WeChat version.
 * Known: 13014 (WeChat 3.x), 14013/14016/... (WeChat 4.x).
 */
export function weChatProbeVersion(url: string): "3.x" | "4.x" | "unknown" {
  try {
    const port = new URL(url).port;
    if (port === "13014") return "3.x";
    if (/^14\d{3}$/.test(port)) return "4.x";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/** Keep only Electron's stable network error enum for diagnostics. */
export function webRequestErrorCategory(error: string): string {
  return /^net::ERR_[A-Z0-9_]+$/.test(error) ? error : "network-error";
}

/** WeChat Quick Login rejects Electron's default UA; keep a plain Chrome one. */
export function standardBrowserUserAgent(electronUa: string): string {
  const cleaned = electronUa
    .replace(/\s+Electron\/\S+/gi, "")
    // Electron inserts "<AppName>/<version>" just before "Chrome/<version>".
    .replace(/\s+[A-Za-z][\w.-]*\/\d+(?:\.\d+)+(?=\s+Chrome\/)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || electronUa;
}

/** Parse the backend's qrconnect URL into wxLogin.js constructor arguments. */
export function wechatEmbedArgs(authorizationUrl: string): Record<string, string> | null {
  let parsed: URL;
  try {
    parsed = new URL(authorizationUrl);
  } catch {
    return null;
  }
  if (parsed.origin !== "https://open.weixin.qq.com" || parsed.pathname !== "/connect/qrconnect") {
    return null;
  }
  const appid = parsed.searchParams.get("appid") ?? "";
  const redirectUri = parsed.searchParams.get("redirect_uri") ?? "";
  if (!appid || !redirectUri) return null;
  // wxLogin.js concatenates every value verbatim into the iframe URL, so each
  // one must be encoded exactly once (URLSearchParams.get already decoded it).
  return {
    appid: encodeURIComponent(appid),
    scope: encodeURIComponent(parsed.searchParams.get("scope") || "snsapi_login"),
    state: encodeURIComponent(parsed.searchParams.get("state") || ""),
    redirectUri: encodeURIComponent(redirectUri),
  };
}

/** Extract the one-time exchange code from the backend's oidc-complete redirect. */
export function isCodeCompleteUrl(url: string, backendBase: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  let base: URL;
  try {
    base = new URL(backendBase);
  } catch {
    return null;
  }
  if (parsed.origin !== base.origin) return null;
  if (!parsed.pathname.endsWith("/login/oidc/complete")) return null;
  // Canonical callback carries the code in the fragment; accept query too for
  // older/deployed backends that put it on the URL search string.
  const fromHash = new URLSearchParams(parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash);
  const fromQuery = new URLSearchParams(parsed.search.startsWith("?") ? parsed.search.slice(1) : parsed.search);
  const code = fromHash.get("code") || fromQuery.get("code");
  return code && code.length <= 4096 ? code : null;
}
