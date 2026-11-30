import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DESKTOP_SSO_KIND,
  isCodeCompleteUrl,
  isWeChatSsoOrigin,
  shouldGrantSsoPermission,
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
});
