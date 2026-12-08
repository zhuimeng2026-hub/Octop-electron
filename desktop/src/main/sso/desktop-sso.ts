import { BrowserWindow, session } from "electron";

import { desktopLog } from "../log/desktop-log";
import {
  DESKTOP_SSO_KIND,
  isCodeCompleteUrl,
  isWeChatLocalProbe,
  isLnaPermission,
  weChatProbeVersion,
  webRequestErrorCategory,
  resolveSsoRequestingPage,
  shouldGrantSsoPermission,
  standardBrowserUserAgent,
  wechatEmbedArgs,
  LNA_IFRAME_ALLOW,
  withLnaResponsePolicy,
  isSsoPolicyDocument,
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

function safeOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return "<unparseable-url>";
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
function ssoSession(backendBase: string, qrOnly: boolean): {
  ses: ReturnType<typeof session.fromPartition>;
  proxyReady: Promise<void>;
} {
  const ses = session.fromPartition(SSO_SESSION_PARTITION);
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    const granted = shouldGrantSsoPermission(String(permission), requestingOrigin);
    if (isLnaPermission(String(permission))) {
      desktopLog().info(`[sso] permission check ${permission} origin=${safeOrigin(requestingOrigin)} granted=${granted}`);
    } else {
      // Log denials of everything LNA-ish too: a request that never reaches
      // the LNA branch (e.g. a renamed permission) would otherwise be silent.
      desktopLog().info(`[sso] permission check ${permission} origin=${safeOrigin(requestingOrigin)} granted=${granted}`);
    }
    return granted;
  });
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // Judge by the requesting FRAME, not the request target (loopback) and
    // not the top-level page (our backend /login). wxLogin.js puts the
    // Quick Login probe in an open.weixin.qq.com iframe; only its URL is in
    // details.requestingUrl. webContents.getURL() would deny the grant.
    const requestingPage = resolveSsoRequestingPage(
      webContents?.getURL?.(),
      details.requestingUrl,
    );
    const granted = shouldGrantSsoPermission(String(permission), requestingPage);
    desktopLog().info(`[sso] permission request ${permission} origin=${safeOrigin(requestingPage)} granted=${granted}`);
    callback(granted);
  });

  // Force a DIRECT network path for the isolated SSO session. WorkBuddy /
  // sandboxed shells inject http(s)_proxy env vars; an inherited proxy would
  // swallow the loopback probe (ERR_CONNECTION_ABORTED/CLOSED) even though the
  // WeChat client answers curl on 127.0.0.1. The session is dedicated to this
  // one authorization window, so forcing direct has no effect on the app.
  const proxyReady = ses.setProxy({ mode: "direct" }).then(
    () => desktopLog().info("[sso] session proxy = direct (local probes bypass any env proxy)"),
    () => {
      desktopLog().warn("[sso] setProxy(direct) failed: error=proxy-config");
    },
  );

  // Permissions-Policy is parsed when a document's navigation commits — not
  // when JS later mutates the DOM. The top-level backend page must own the LNA
  // capability before the wxLogin.js iframe can delegate it via `allow`.
  // Only amend the configured backend login document in this session.
  ses.webRequest.onHeadersReceived((details, callback) => {
    if (!isSsoPolicyDocument(details.resourceType, details.url, backendBase)) {
      callback({});
      return;
    }
    const responseHeaders = withLnaResponsePolicy(
      (details.responseHeaders ?? {}) as Record<string, string[]>,
    );
    desktopLog().info(`[sso] LNA permissions-policy injected resource=${details.resourceType} source=${safeOrigin(details.url)}`);
    callback({ responseHeaders });
  });

  // Observe the WeChat probe without changing request flow. Every path must
  // call Electron's callback exactly once.
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (isWeChatLocalProbe(details.url)) {
      const url = new URL(details.url);
      desktopLog().info(
        `[sso] wechat local probe SENT source=${url.origin}${url.pathname} wx=${weChatProbeVersion(details.url)} method=${details.method}`,
      );
    }
    callback({});
  });
  ses.webRequest.onCompleted((details) => {
    if (qrOnly && details.resourceType === "image" && details.statusCode === 200 &&
      details.url.startsWith("https://open.weixin.qq.com/connect/qrcode/")) {
      desktopLog().info("[sso] QR image loaded");
    }
    if (!isWeChatLocalProbe(details.url)) return;
    const url = new URL(details.url);
    desktopLog().info(
      `[sso] wechat local probe COMPLETED source=${url.origin}${url.pathname} wx=${weChatProbeVersion(details.url)} method=${details.method} status=${details.statusCode}`,
    );
  });
  ses.webRequest.onErrorOccurred((details) => {
    if (!isWeChatLocalProbe(details.url)) return;
    const url = new URL(details.url);
    desktopLog().warn(
      `[sso] wechat local probe FAILED source=${url.origin}${url.pathname} wx=${weChatProbeVersion(details.url)} method=${details.method} error=${webRequestErrorCategory(details.error)}`,
    );
  });
  return { ses, proxyReady };
}

/**
 * Run the authorization-code flow in an isolated window and resolve with the
 * one-time exchange code. Rejects with `SsoError` codes understood by the
 * Dashboard (`cancelled`, `timeout`, `start`).
 */
export function runDesktopSso(
  backendBase: string,
  kind: string,
  { qrOnly = false }: { qrOnly?: boolean } = {},
): Promise<SsoResult> {
  desktopLog().info(`[sso] request kind=${kind} backend=${safeOrigin(backendBase)}`);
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

    const sso = ssoSession(backendBase, qrOnly);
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
        session: sso.ses,
        // No preload: the OAuth window never receives any octopDesktop bridge.
      },
    });
    desktopLog().info(`[sso] auth window created partition=${SSO_SESSION_PARTITION}`);

    // WeChat Quick Login refuses Electron's default UA (community-pinned
    // issue: "非标准 User-Agent 可能导致微信客户端识别异常"). Present a plain
    // Chrome UA while keeping the real Chromium major version.
    const browserUa = standardBrowserUserAgent(win.webContents.getUserAgent());
    win.webContents.setUserAgent(browserUa);
    desktopLog().info(`[sso] user-agent ${browserUa}`);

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
    // wxLogin.js renders the QR / Quick Login UI inside an iframe. A callback
    // with self_redirect=true stays in that frame, which will-navigate does
    // not cover; watch frame navigations as well (destroying the window stops
    // the navigation even when the event itself is not cancellable).
    win.webContents.on("will-frame-navigate", (details: { url?: string }) => {
      const url = details?.url ?? "";
      if (!url) return;
      logUrl("frame navigation", url);
      const code = isCodeCompleteUrl(url, backendBase);
      if (!code) return;
      desktopLog().info("[sso] oidc-complete code captured from frame; resolving");
      finish(() => {
        if (!win.isDestroyed()) win.destroy();
        resolve({ code });
      });
    });

    // The backend sets an HttpOnly+SameSite=Lax state cookie on /oauth/start.
    // It MUST be set in the authorization window's own session, otherwise the
    // IdP callback fails state validation. So load a same-origin backend page
    // first, then start the flow from inside that page (credentials:
    // same-origin) — a Node-side fetch would drop the Set-Cookie.
    const base = backendBase.replace(/\/+$/, "");
    const failStart = () =>
      finish(() => {
        desktopLog().warn("[sso] start failed: error=start");
        if (!win.isDestroyed()) win.destroy();
        reject(new SsoError("start"));
      });

    void sso.proxyReady.then(() => {
      if (settled || win.isDestroyed()) return;
      logUrl("loading backend same-origin page", `${base}/login`);
      return win.loadURL(`${base}/login`);
    }).then(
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
              failStart();
              return;
            }
            desktopLog().info("[sso] oauth/start returned authorization_url");
            logUrl("IdP authorization url", authorizationUrl);
            if (qrOnly) {
              void win.loadURL(authorizationUrl).catch(failStart);
              return;
            }
            const embed = wechatEmbedArgs(authorizationUrl);
            if (!embed) {
              desktopLog().warn("[sso] unexpected authorize URL → direct navigation fallback");
              void win.loadURL(authorizationUrl).catch(failStart);
              return;
            }
            // WeChat Quick Login only renders in wxLogin.js's iframe mode:
            // the widget adds `login_type=jssdk`, `fast_login=1` and
            // `allow="local-network-access"` to the iframe. A top-level
            // qrconnect navigation always falls back to a QR code in Electron.
            // Keep the widget on the backend origin so Referer matches the
            // domain registered with the Open Platform.
            const embedScript = `
              (function () {
                // Permissions-Policy is frozen when the iframe's navigation
                // commits. Setting the allow attribute after WxLogin() returns is TOO LATE —
                // wxLogin.js has already created and navigated the iframe, so the
                // loopback probe is evaluated against the original policy and
                // rejected before setPermissionCheckHandler is ever called.
                // Hook only the widget container. This sets allow before an
                // iframe is appended, without changing unrelated page DOM.
                var box = document.createElement("div");
                box.id = "octop-wx-login";
                box.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#fff;display:flex;align-items:center;justify-content:center";
                (document.body || document.documentElement).appendChild(box);
                return new Promise(function (resolve) {
                  var s = document.createElement("script");
                  s.src = "https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxLogin.js";
                  s.onload = function () {
                    var hadOwnAppendChild = Object.prototype.hasOwnProperty.call(box, "appendChild");
                    var originalAppendChild = box.appendChild;
                    box.appendChild = function (child) {
                      if (child && String(child.tagName).toLowerCase() === "iframe") {
                        child.setAttribute("allow", ${JSON.stringify(LNA_IFRAME_ALLOW)});
                      }
                      if (child && child.querySelectorAll) {
                        child.querySelectorAll("iframe").forEach(function (iframe) {
                          iframe.setAttribute("allow", ${JSON.stringify(LNA_IFRAME_ALLOW)});
                        });
                      }
                      return originalAppendChild.call(box, child);
                    };
                    try {
                      new window.WxLogin({
                        self_redirect: false,
                        id: "octop-wx-login",
                        appid: ${JSON.stringify(embed.appid)},
                        scope: ${JSON.stringify(embed.scope)},
                        redirect_uri: ${JSON.stringify(embed.redirectUri)},
                        state: ${JSON.stringify(embed.state)},
                        fast_login: 1
                      });
                      resolve("ok");
                    } catch (e) { resolve("error"); }
                    finally {
                      if (hadOwnAppendChild) box.appendChild = originalAppendChild;
                      else delete box.appendChild;
                    }
                  };
                  s.onerror = function () { resolve("blocked"); };
                  setTimeout(function () { resolve("timeout"); }, 8000);
                  document.head.appendChild(s);
                });
              })()
            `;
            void win.webContents.executeJavaScript(embedScript, true).then(
              (result: unknown) => {
                if (settled || win.isDestroyed()) return;
                if (result === "ok") {
                  desktopLog().info("[sso] wxLogin.js embedded: jssdk + fast_login=1 + LNA iframe");
                } else {
                  desktopLog().warn("[sso] wxLogin.js embed failed: error=embed-result → direct qrconnect fallback");
                  void win.loadURL(authorizationUrl).catch(failStart);
                }
              },
              (err: unknown) => {
                desktopLog().warn("[sso] wxLogin.js injection failed: error=embed-execution → direct fallback");
                void win.loadURL(authorizationUrl).catch(failStart);
              },
            );
          },
          failStart,
        );
      },
      failStart,
    );
  });
}
