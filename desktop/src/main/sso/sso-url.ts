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
