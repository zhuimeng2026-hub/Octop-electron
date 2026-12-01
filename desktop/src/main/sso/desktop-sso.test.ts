import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DESKTOP_SSO_KIND,
  isCodeCompleteUrl,
  isWeChatLocalProbe,
  isWeChatSsoOrigin,
  resolveSsoRequestingPage,
  shouldGrantSsoPermission,
  standardBrowserUserAgent,
  wechatEmbedArgs,
  SsoError,
} from "./sso-url";

/**
 * Focused checks for the desktop WeChat SSO bridge. The bridge's shell-side
 * window flow is exercised through its pure helpers so the security boundary
 * (origin + path + code extraction) is verified without booting Electron.
 */

describe("desktop SSO code extraction (S7)", () => {
  const base = "https://ocbot.aixifs.com/videogen";

  it("accepts a one-time code from the backend oidc-complete redirect", () => {
    assert.equal(
      isCodeCompleteUrl(`${base}/login/oidc/complete#code=one-time-code&redirect=%2Fchat`, base),
      "one-time-code",
    );
  });

  it("accepts the code from a query-string callback variant", () => {
    assert.equal(
      isCodeCompleteUrl(`${base}/login/oidc/complete?code=abc123`, base),
      "abc123",
    );
  });

  it("rejects a foreign origin (no cross-origin code injection)", () => {
    assert.equal(
      isCodeCompleteUrl("https://evil.example/login/oidc/complete#code=stolen", base),
      null,
    );
  });

  it("rejects an unrelated path on the backend origin", () => {
    assert.equal(isCodeCompleteUrl(`${base}/chat#code=not-a-callback`, base), null);
  });

  it("rejects a missing code", () => {
    assert.equal(isCodeCompleteUrl(`${base}/login/oidc/complete#redirect=%2Fchat`, base), null);
  });

  it("only allows the WeChat Open Platform provider kind", () => {
    assert.equal(DESKTOP_SSO_KIND, "wechat_open");
  });

  it("SsoError carries a renderer-understandable code", () => {
    assert.equal(new SsoError("cancelled").code, "cancelled");
    assert.equal(new SsoError("timeout").message, "timeout");
  });
});

describe("WeChat Quick Login local-network access (Electron 45 / Chromium 142+)", () => {
  it("recognizes WeChat authorization origins only over https", () => {
    assert.equal(isWeChatSsoOrigin("https://open.weixin.qq.com"), true);
    assert.equal(
      isWeChatSsoOrigin("https://open.weixin.qq.com/connect/qrconnect?appid=wx"),
      true,
    );
    assert.equal(isWeChatSsoOrigin("http://open.weixin.qq.com"), false);
    assert.equal(isWeChatSsoOrigin("https://evil.example"), false);
    assert.equal(isWeChatSsoOrigin("not a url"), false);
  });

  it("grants local-network-access to the WeChat authorization page", () => {
    assert.equal(
      shouldGrantSsoPermission(
        "local-network-access",
        "https://open.weixin.qq.com/connect/qrconnect?appid=wx123",
      ),
      true,
    );
    assert.equal(
      shouldGrantSsoPermission("local-network-access", "https://res.wx.qq.com/"),
      true,
    );
  });

  it("denies local-network-access to every other origin", () => {
    assert.equal(
      shouldGrantSsoPermission("local-network-access", "https://ocbot.aixifs.com/videogen"),
      false,
    );
    // A loopback target is never a requesting page we trust.
    assert.equal(shouldGrantSsoPermission("local-network-access", "http://127.0.0.1:12345"), false);
  });

  it("denies every permission other than local-network-access", () => {
    assert.equal(
      shouldGrantSsoPermission("notifications", "https://open.weixin.qq.com"),
      false,
    );
    assert.equal(
      shouldGrantSsoPermission("geolocation", "https://open.weixin.qq.com"),
      false,
    );
  });

  it("uses the requesting iframe URL, not the top-level backend page", () => {
    const topLevel = "https://ocbot.aixifs.com/videogen/login";
    const iframe = "https://open.weixin.qq.com/connect/login?appid=wx123";
    const page = resolveSsoRequestingPage(topLevel, iframe);
    assert.equal(page, iframe);
    assert.equal(shouldGrantSsoPermission("local-network-access", page), true);
    // The old webContents.getURL()-first order denied the grant.
    assert.equal(shouldGrantSsoPermission("local-network-access", topLevel), false);
  });

  it("falls back to the top-level URL only when no frame URL is supplied", () => {
    assert.equal(resolveSsoRequestingPage("https://top.example/", undefined), "https://top.example/");
    assert.equal(resolveSsoRequestingPage(undefined, undefined), "");
  });
});

describe("WeChat Quick Login (wxLogin.js embed)", () => {
  it("recognizes only the local WeChat client probe endpoint", () => {
    assert.equal(isWeChatLocalProbe("https://localhost.weixin.qq.com:13014/api/check-login"), true);
    assert.equal(isWeChatLocalProbe("http://localhost.weixin.qq.com:13014/"), false);
    assert.equal(isWeChatLocalProbe("https://127.0.0.1:13014/"), false);
    assert.equal(isWeChatLocalProbe("https://open.weixin.qq.com/connect/qrconnect"), false);
  });

  it("strips Electron and app markers but keeps the Chrome version", () => {
    const electronUa =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
      "Octop/1.5.3 Chrome/132.0.0.0 Electron/45.0.0 Safari/537.36";
    const ua = standardBrowserUserAgent(electronUa);
    assert.match(ua, /Chrome\/132\.0\.0\.0/);
    assert.doesNotMatch(ua, /Electron\//);
    assert.doesNotMatch(ua, /Octop\//);
    assert.doesNotMatch(ua, /\s{2,}/);
  });

  it("converts the backend qrconnect URL into encoded wxLogin.js args", () => {
    const url =
      "https://open.weixin.qq.com/connect/qrconnect?appid=wx123&" +
      "redirect_uri=https%3A%2F%2Focbot.aixifs.com%2Fvideogen%2Fapi%2Fauth%2Foauth%2Fcallback&" +
      "response_type=code&scope=snsapi_login&state=abc123#wechat_redirect";
    const args = wechatEmbedArgs(url);
    assert.ok(args);
    assert.equal(args.appid, "wx123");
    assert.equal(args.scope, "snsapi_login");
    assert.equal(args.state, "abc123");
    assert.equal(
      args.redirectUri,
      "https%3A%2F%2Focbot.aixifs.com%2Fvideogen%2Fapi%2Fauth%2Foauth%2Fcallback",
    );
  });

  it("refuses to embed a non-WeChat or incomplete authorize URL", () => {
    assert.equal(wechatEmbedArgs("https://evil.example/connect/qrconnect?appid=x"), null);
    assert.equal(wechatEmbedArgs("https://open.weixin.qq.com/connect/qrconnect?appid=wx1"), null);
    assert.equal(wechatEmbedArgs("not-a-url"), null);
  });
});
