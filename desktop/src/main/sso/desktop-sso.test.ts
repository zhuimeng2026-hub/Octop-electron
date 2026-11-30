import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DESKTOP_SSO_KIND, isCodeCompleteUrl, SsoError } from "./sso-url";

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
