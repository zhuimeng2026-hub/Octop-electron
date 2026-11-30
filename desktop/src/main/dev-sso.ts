import { BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { isExpectedSsoNavigation, validateWeChatStart } from "./sso-validation";

export interface DevSsoOptions {
  backendBase: () => string | null;
  dashboardOrigin: () => string | null;
}

let activeSso = false;

function trustedSender(event: Electron.IpcMainInvokeEvent, origin: string | null): boolean {
  if (!origin || event.senderFrame !== event.sender.mainFrame) return false;
  try {
    const actual = new URL(event.senderFrame.url);
    const expected = new URL(origin);
    return actual.protocol === expected.protocol && actual.host === expected.host;
  } catch {
    return false;
  }
}

/** Run WeChat OAuth in an isolated, cookie-enabled session and return its one-time code. */
export async function requestDesktopSso(
  event: Electron.IpcMainInvokeEvent,
  kind: unknown,
  options: DevSsoOptions,
): Promise<string> {
  if (!trustedSender(event, options.dashboardOrigin()) || kind !== "wechat_open") {
    throw new Error("unavailable");
  }
  const base = options.backendBase();
  if (!base) throw new Error("unavailable");
  const api = new URL(base);
  if (
    (api.protocol !== "https:" && !(api.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname))) ||
    api.username || api.password || api.search || api.hash
  ) throw new Error("unavailable");
  const apiRoot = `${api.origin}${api.pathname.replace(/\/$/, "")}`;
  const callback = new URL(`${apiRoot}/api/auth/oauth/callback`);
  const completeURL = new URL(`${apiRoot}/login/oidc/complete`);
  if (activeSso) throw new Error("SSO already in progress");
  activeSso = true;
  const partition = `octop-sso-${randomUUID()}`;
  const authSession = session.fromPartition(partition, { cache: false });
  try {
    const response = await authSession.fetch(`${apiRoot}/api/auth/oauth/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "wechat_open", redirect_after: "/chat" }),
      credentials: "include",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error("SSO start failed");
    const started = await response.json() as { authorization_url?: unknown; state?: unknown };
    const expectedState = started.state;
    const qr = validateWeChatStart(started.authorization_url, expectedState, callback.toString());
    const stateCookie = (await authSession.cookies.get({ url: callback.toString() }))
      .find((cookie) => cookie.name === "octop_sso_state");
    if (
      !stateCookie || stateCookie.value !== expectedState || !stateCookie.httpOnly ||
      !stateCookie.secure || stateCookie.sameSite !== "lax"
    ) throw new Error("SSO cookie rejected");

    return await new Promise<string>((resolve, reject) => {
      const win = new BrowserWindow({
        width: 520,
        height: 720,
        show: true,
        webPreferences: {
          partition,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      });
      let settled = false;
      let timeout: ReturnType<typeof setTimeout>;
      const finish = (code?: string) => {
        if (settled) return;
        settled = true;
        activeSso = false;
        clearTimeout(timeout);
        if (!win.isDestroyed()) win.close();
        void authSession.clearStorageData();
        if (code) resolve(code);
        else reject(new Error("SSO cancelled"));
      };
      const loginPath = `${apiRoot.slice(api.origin.length)}/login`;
      const inspect = (raw: string) => {
        let url: URL;
        try { url = new URL(raw); } catch { return; }
        if (url.origin === callback.origin && url.pathname === callback.pathname) return;
        if (url.origin === completeURL.origin && url.pathname === loginPath) {
          if (url.searchParams.has("oidc_error")) finish();
          return;
        }
        if (url.origin !== completeURL.origin || url.pathname !== completeURL.pathname) return;
        const code = new URLSearchParams(url.hash.replace(/^#/, "")).get("code");
        if (code) finish(code);
      };
      const allowed = (raw: string) =>
        isExpectedSsoNavigation(raw, callback, completeURL, loginPath);
      win.webContents.on("will-redirect", (navigationEvent, url, _isInPlace, isMainFrame) => {
        if (!isMainFrame) return;
        if (!allowed(url)) navigationEvent.preventDefault();
        inspect(url);
      });
      win.webContents.on("will-navigate", (navigationEvent, url) => {
        if (!allowed(url)) navigationEvent.preventDefault();
        inspect(url);
      });
      win.webContents.on("did-navigate", (_event, url) => inspect(url));
      win.on("closed", () => finish());
      timeout = setTimeout(() => finish(), 5 * 60_000);
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      void win.loadURL(qr.toString()).catch(() => finish());
    });
  } catch (error) {
    activeSso = false;
    await authSession.clearStorageData();
    throw new Error(error instanceof Error && error.message === "SSO cancelled" ? "SSO cancelled" : "SSO unavailable");
  }
}
