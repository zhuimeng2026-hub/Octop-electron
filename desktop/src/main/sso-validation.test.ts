import assert from "node:assert/strict";
import test from "node:test";
import { isExpectedSsoNavigation, validateWeChatStart } from "./sso-validation";

const callback = "https://service.example/videogen/api/auth/oauth/callback";
const complete = new URL("https://service.example/videogen/login/oidc/complete");
const qr = (extra = "") => `https://open.weixin.qq.com/connect/qrconnect?state=state-1&redirect_uri=${encodeURIComponent(callback)}${extra}`;

test("WeChat start accepts only its exact QR endpoint, state, and configured callback", () => {
  assert.equal(validateWeChatStart(qr(), "state-1", callback).hostname, "open.weixin.qq.com");
  for (const value of [
    "http://open.weixin.qq.com/connect/qrconnect",
    "https://evil.example/connect/qrconnect",
    "https://open.weixin.qq.com.evil.example/connect/qrconnect",
    "https://open.weixin.qq.com:444/connect/qrconnect",
    "https://open.weixin.qq.com/connect/qrconnect/extra",
  ]) assert.throws(() => validateWeChatStart(value, "state-1", callback));
  assert.throws(() => validateWeChatStart(qr(), "other-state", callback), /state/);
  assert.throws(() => validateWeChatStart(qr(), "state-1", "https://evil.example/callback"), /callback/);
});

test("OAuth popup navigation admits only WeChat, exact backend callback, and configured completion routes", () => {
  const callbackURL = new URL(callback);
  const allowed = (value: string) => isExpectedSsoNavigation(value, callbackURL, complete, "/videogen/login");
  assert.equal(allowed(qr()), true);
  assert.equal(allowed(callback), true);
  assert.equal(allowed("https://service.example/videogen/login/oidc/complete#code=one-time"), true);
  assert.equal(allowed("https://service.example/videogen/login?oidc_error=state"), true);
  assert.equal(allowed("https://evil.example/videogen/login/oidc/complete#code=stolen"), false);
  assert.equal(allowed("https://service.example/other/callback?code=x"), false);
});
