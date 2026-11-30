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
const WECHAT_SSO_HOSTS = new Set(["open.weixin.qq.com", "res.wx.qq.com", "wx.qq.com"]);

export function isWeChatSsoOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && WECHAT_SSO_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/** Minimal permission policy for the isolated SSO authorization session. */
export function shouldGrantSsoPermission(permission: string, requestingUrl: string): boolean {
  return permission === "local-network-access" && isWeChatSsoOrigin(requestingUrl);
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
