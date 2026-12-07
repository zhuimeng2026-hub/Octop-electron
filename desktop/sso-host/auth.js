function runSso(origin, base, kind, nonce) {
  if (window.top !== window) return;

  const send = (message) => {
    window.chrome.webview.postMessage(JSON.stringify({ nonce, ...message }));
  };

  // Report every top-level document this script is injected into. Host and
  // path only - the query and the fragment carry OAuth state and the code.
  const reportNavigation = () => {
    const host = location.host;
    if (host === "open.weixin.qq.com" || host === new URL(origin).host) {
      send({ type: "nav" });
    }
  };
  reportNavigation();

  if (location.origin === "https://open.weixin.qq.com" && location.pathname === "/connect/qrconnect") {
    observeWeChat(send);
    return;
  }
  if (location.origin !== new URL(origin).origin) return;

  const query = new URLSearchParams(location.search);
  if (query.has("oidc_error")) {
    send({ type: "error", error: "exchange", stateError: query.get("oidc_error") === "state" });
    return;
  }
  if (location.pathname === base + "/login/oidc/complete") {
    const params = new URLSearchParams(location.hash.slice(1));
    const code = params.get("code");
    // Clear the fragment before the dashboard can attempt its own exchange.
    history.replaceState(null, "", location.pathname);
    send(code && params.get("bind") !== "1"
      ? { type: "code", code }
      : { type: "error", error: "exchange" });
    return;
  }
  if (location.pathname !== base + "/login") return;
  if (query.get("desktop") === "preload") {
    send({ type: "stage", stage: "preload-ready" });
    return;
  }
  if (query.get("desktop") !== "1") return;

  send({ type: "stage", stage: "oauth-start" });
  fetch(base + "/api/auth/oauth/start", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, redirect_after: "/chat" }),
  }).then(async (response) => {
    if (!response.ok) throw new Error("OAuth start failed");
    const { authorization_url } = await response.json();
    const target = new URL(authorization_url);
    const loopback = target.hostname === "localhost" || target.hostname === "[::1]"
      || /^127\.(\d{1,3}\.){2}\d{1,3}$/.test(target.hostname);
    if (target.protocol !== "https:" && !(target.protocol === "http:" && loopback)) {
      throw new Error("Invalid authorization URL");
    }
    const wechat = target.origin === "https://open.weixin.qq.com" && target.pathname === "/connect/qrconnect";
    send({ type: "stage", stage: wechat ? "navigate-wechat" : "navigate-authorize" });
    location.replace(target.href);
  }).catch(() => send({ type: "error", error: "start" }));
}

// Observe requests made by the authorization page and report only numeric evidence.
function observeWeChat(send) {
  // The WeChat page probes the local bridge and, after the user clicks the
  // quick-login button, asks the bridge to authorize. Both endpoints are
  // observed so a timeout can be attributed to a precise step. Only the HTTP
  // status and the numeric errcode are reported - never a credential.
  const report = (endpoint, status, errcode) => {
    if (endpoint === "/api/check-login") {
      send({ type: "check-login", httpStatus: status, errcode });
    } else if (endpoint === "/api/authorize") {
      send({ type: "authorize", httpStatus: status, errcode });
    }
  };

  const readErrcode = (raw) => {
    try {
      let body = raw;
      while (typeof body === "string") body = JSON.parse(body);
      return Number.isInteger(body?.errcode) ? body.errcode : null;
    } catch {
      // Preserve the HTTP observation when the bridge body is unreadable.
      return null;
    }
  };

  const bridgeEndpoint = (raw) => {
    try {
      const url = new URL(raw, location.href);
      if (url.protocol !== "https:" || url.hostname !== "localhost.weixin.qq.com") return null;
      if (url.pathname !== "/api/check-login" && url.pathname !== "/api/authorize") return null;
      return url.pathname;
    } catch {
      return null;
    }
  };

  // XMLHttpRequest path.
  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    const opened = originalOpen.call(this, method, url, ...args);
    const endpoint = bridgeEndpoint(url);
    if (endpoint && String(method).toUpperCase() === "POST") {
      this.addEventListener("load", () => {
        report(endpoint, this.status, readErrcode(this.response));
      }, { once: true });
      this.addEventListener("error", () => {
        report(endpoint, 0, null);
      }, { once: true });
      this.addEventListener("timeout", () => {
        report(endpoint, 0, null);
      }, { once: true });
    }
    return opened;
  };

  // fetch path - the page may use either transport.
  if (typeof window.fetch === "function") {
    const originalFetch = window.fetch;
    window.fetch = function (input, init) {
      const raw = typeof input === "string" ? input : (input && input.url) || "";
      const endpoint = bridgeEndpoint(raw);
      const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      if (!endpoint || method !== "POST") return originalFetch.apply(this, arguments);
      return originalFetch.apply(this, arguments).then(
        (response) => {
          response.clone().text().then(
            (text) => report(endpoint, response.status, readErrcode(text)),
            () => report(endpoint, response.status, null),
          );
          return response;
        },
        (error) => {
          report(endpoint, 0, null);
          throw error;
        },
      );
    };
  }

  // The quick-login button is the visible proof that the bridge answered with
  // errcode 0. The nickname element is the second, independent signal: a real
  // account name instead of the default "微信用户" placeholder.
  const DEFAULT_NICKNAME = "微信用户";
  let announced = false;
  const inspect = () => {
    if (announced) return;
    const nickname = document.querySelector(".js_quick_login_nickname");
    const text = nickname ? (nickname.textContent || "").trim() : "";
    const controls = document.querySelectorAll("button, a, [role=button], input[type=button]");
    for (const control of controls) {
      const label = (control.textContent || control.value || "").trim();
      if (label !== "微信快捷登录") continue;
      let visible = true;
      try {
        visible = control.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      } catch {
        visible = true;
      }
      if (!visible) continue;
      announced = true;
      send({
        type: "quick-login-visible",
        nickname: text && text !== DEFAULT_NICKNAME ? "real" : "placeholder",
      });
      return;
    }
  };
  const observer = new MutationObserver(inspect);
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  inspect();
}
