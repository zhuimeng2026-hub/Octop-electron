export function validateWeChatStart(
  rawAuthorizationURL: unknown,
  rawState: unknown,
  callbackURL: string,
): URL {
  if (typeof rawAuthorizationURL !== "string" || typeof rawState !== "string" || !rawState) throw new Error("SSO start failed");
  const url = new URL(rawAuthorizationURL);
  if (url.protocol !== "https:" || url.hostname !== "open.weixin.qq.com" || url.port || url.username || url.password || url.pathname !== "/connect/qrconnect") throw new Error("SSO provider URL rejected");
  if (url.searchParams.get("state") !== rawState) throw new Error("SSO state rejected");
  if (url.searchParams.get("redirect_uri") !== callbackURL) throw new Error("SSO callback rejected");
  return url;
}

export function isExpectedSsoNavigation(raw: string, callbackURL: URL, completeURL: URL, loginPath: string): boolean {
  try {
    const url = new URL(raw);
    return (url.origin === callbackURL.origin && url.pathname === callbackURL.pathname) ||
      (url.origin === completeURL.origin && (url.pathname === completeURL.pathname || url.pathname === loginPath)) ||
      (url.protocol === "https:" && url.hostname === "open.weixin.qq.com" && url.pathname === "/connect/qrconnect");
  } catch { return false; }
}
