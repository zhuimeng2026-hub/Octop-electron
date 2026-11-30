import { BrowserWindow, session } from "electron";

import { desktopLog } from "../log/desktop-log";
import {
  DESKTOP_SSO_KIND,
  isCodeCompleteUrl,
  shouldGrantSsoPermission,
  SsoError,
} from "./sso-url";

export { DESKTOP_SSO_KIND, SsoError } from "./sso-url";

/**
 * Desktop WeChat SSO bridge (S7 / PRD §4.1.1.2).
 *
 * The packaged Dashboard runs on `octop://app` while the OAuth callback lands
 * on the external backend. A renderer `window.open` popup therefore cannot
 * postMessage the token back: targetOrigin and opener origin differ. Instead
 * the shell owns the authorization window, waits for the backend's
 * `/login/oidc/complete#code=<one-time code>` redirect, and hands only that
 * one-time code back over IPC. The Dashboard exchanges it through the normal
 * `/auth/oidc/exchange` path — the shell never sees or stores a JWT.
 *
 * Security: the window gets no preload and no node integration; navigation is
 * confined to the backend origin plus the identity provider's authorization
 * URL. The renderer can only trigger a login for the single allowed kind and
 * only receives the short-lived exchange code.
 */

const SSO_WINDOW_TITLE = "Octop 微信登录";
const SSO_TIMEOUT_MS = 5 * 60 * 1000;
// In-memory partition: the authorization window never shares cookies or
// permissions with the app's main session.
const SSO_SESSION_PARTITION = "octop-wechat-sso";

/** Log only origin + pathname — never the `#code=` fragment or OAuth state. */
function logUrl(label: string, url: string): void {
  try {
    const parsed = new URL(url);
    desktopLog().info(`[sso] ${label} ${parsed.origin}${parsed.pathname}`);
  } catch {
    desktopLog().info(`[sso] ${label} <unparseable-url>`);
  }
}

export type SsoResult = {
  code: string;
};

/**
 * Get the isolated SSO session, granting ONLY the WeChat authorization
 * origins access to the local network. This is what makes 微信快速登录 work:
 * the auth page can reach the signed-in desktop WeChat client via loopback
 * instead of falling back to a QR code. Every other permission stays denied.
 */
function ssoSession(): ReturnType<typeof session.fromPartition> {
  const ses = session.fromPartition(SSO_SESSION_PARTITION);
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) =>
    shouldGrantSsoPermission(String(permission), requestingOrigin),
  );
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // Judge by the requesting page, not the request target: a loopback fetch
    // targets 127.0.0.1 but must be granted to the WeChat page that issued it.
    const requestingPage = webContents?.getURL?.() || details.requestingUrl || "";
    callback(shouldGrantSsoPermission(String(permission), requestingPage));
  });
  return ses;
}

/**
 * Run the authorization-code flow in an isolated window and resolve with the
 * one-time exchange code. Rejects with `SsoError` codes understood by the
 * Dashboard (`cancelled`, `timeout`, `start`).
 */
export function runDesktopSso(backendBase: string, kind: string): Promise<SsoResult> {
  desktopLog().info(`[sso] request kind=${kind} backend=${backendBase}`);
  return new Promise<SsoResult>((resolve, reject) => {
    if (!backendBase) {
      desktopLog().warn("[sso] rejected: empty backend base");
      reject(new SsoError("start"));
      return;
    }
    if (kind !== DESKTOP_SSO_KIND) {
      desktopLog().warn(`[sso] rejected: unsupported kind=${kind}`);
      reject(new SsoError("start"));
      return;
    }

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const win = new BrowserWindow({
      title: SSO_WINDOW_TITLE,
      width: 480,
      height: 720,
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        session: ssoSession(),
        // No preload: the OAuth window never receives any octopDesktop bridge.
      },
    });
    desktopLog().info(`[sso] auth window created partition=${SSO_SESSION_PARTITION}`);

    // Register BEFORE loadURL: ready-to-show normally fires during the first
    // navigation. Registering it afterwards (in loadURL().then()) misses the
    // event and leaves the window forever hidden — the user only sees a
    // spinning login button and eventually closes the window (=> "cancelled").
    win.once("ready-to-show", () => {
      if (settled || win.isDestroyed() || win.isVisible()) return;
      desktopLog().info("[sso] auth window shown");
      win.show();
    });

    const timer = setTimeout(() => {
      finish(() => {
        desktopLog().warn(`[sso] timeout after ${SSO_TIMEOUT_MS}ms`);
        if (!win.isDestroyed()) win.destroy();
        reject(new SsoError("timeout"));
      });
    }, SSO_TIMEOUT_MS);

    win.once("closed", () => {
      finish(() => {
        desktopLog().warn("[sso] auth window closed before code capture → cancelled");
        reject(new SsoError("cancelled"));
      });
    });

    const onNavigate = (event: { preventDefault(): void }, url: string) => {
      logUrl("navigation", url);
      const code = isCodeCompleteUrl(url, backendBase);
      if (!code) return;
      event.preventDefault();
      desktopLog().info("[sso] oidc-complete code captured; resolving");
      finish(() => {
        if (!win.isDestroyed()) win.destroy();
        resolve({ code });
      });
    };
    // Code arrives on the backend's callback redirect (hash fragment).
    win.webContents.on("will-navigate", onNavigate);
    win.webContents.on("will-redirect", onNavigate);

    // The backend sets an HttpOnly+SameSite=Lax state cookie on /oauth/start.
    // It MUST be set in the authorization window's own session, otherwise the
    // IdP callback fails state validation. So load a same-origin backend page
    // first, then start the flow from inside that page (credentials:
    // same-origin) — a Node-side fetch would drop the Set-Cookie.
    const base = backendBase.replace(/\/+$/, "");
    const failStart = (reason: unknown = "unknown") =>
      finish(() => {
        desktopLog().warn(`[sso] start failed at ${String(reason)}`);
        if (!win.isDestroyed()) win.destroy();
        reject(new SsoError("start"));
      });

    desktopLog().info(`[sso] loading backend same-origin page ${base}/login`);
    void win.loadURL(`${base}/login`).then(
      () => {
        if (settled || win.isDestroyed()) return;
        desktopLog().info("[sso] backend page loaded; starting oauth in-page");
        // ready-to-show is registered at construction time above. If it ever
        // fires late (or never), force-show here so the window cannot stay
        // invisible behind a spinning login button.
        if (!win.isVisible()) {
          desktopLog().warn("[sso] ready-to-show missed; forcing window show");
          win.show();
        }
        // Run inside the backend origin: the state cookie lands in this
        // window's session, and the subsequent navigation carries it back.
        const startScript = `
          (async () => {
            const res = await fetch(${JSON.stringify(`${base}/api/auth/oauth/start`)}, {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind: ${JSON.stringify(kind)}, redirect_after: "/chat" }),
            });
            if (!res.ok) return "ERROR:oauth-start-status-" + res.status;
            const data = await res.json();
            if (typeof data.authorization_url !== "string") return "ERROR:no-authorization-url";
            return data.authorization_url;
          })()
        `;
        void win.webContents.executeJavaScript(startScript, true).then(
          (authorizationUrl: unknown) => {
            if (settled || win.isDestroyed()) return;
            if (typeof authorizationUrl !== "string" || !/^https:\/\//.test(authorizationUrl)) {
              failStart(`bad authorization_url: ${String(authorizationUrl).slice(0, 120)}`);
              return;
            }
            desktopLog().info("[sso] oauth/start returned authorization_url");
            logUrl("navigating to IdP", authorizationUrl);
            // Navigate inside the same window; the callback redirect is
            // captured by onNavigate above (the state cookie set by the
            // same-origin fetch travels with the IdP round trip).
            void win.loadURL(authorizationUrl).catch(failStart);
          },
          failStart,
        );
      },
      failStart,
    );
  });
}
