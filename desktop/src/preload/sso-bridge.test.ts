import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * Regression guard for the S7 renderer bridge.
 *
 * Electron's contextBridge throws on a duplicate key and KEEPS THE FIRST
 * binding ("Cannot bind an API on top of an existing property"). A second
 * exposeInMainWorld("octopDevSso", ...) therefore looks like an upgrade but
 * silently leaves the old QR-only bridge in place — which is exactly why the
 * packaged app kept asking for a QR code after wxLogin.js was added.
 */
const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

describe("preload WeChat SSO bridge (S7)", () => {
  it("exposes octopDevSso exactly once", () => {
    const exposes = source.match(/contextBridge\.exposeInMainWorld\(\s*["']octopDevSso["']/g) ?? [];
    assert.equal(
      exposes.length,
      1,
      "Electron keeps the first binding; a second exposeInMainWorld is ignored",
    );
  });

  it("routes octopDevSso.request to the S7 ssoRequest IPC channel", () => {
    const start = source.indexOf("octopDevSso: {");
    const end = source.indexOf("} as const;", start);
    assert.ok(start >= 0 && end > start, "bridge.octopDevSso definition not found");
    const block = source.slice(start, end);
    assert.match(block, /IPC_CHANNELS\.ssoRequest/);
    assert.doesNotMatch(block, /IPC_CHANNELS\.devSsoRequest/);
  });

  it("exposes the single bridge object on window.octopDevSso", () => {
    assert.match(
      source,
      /exposeInMainWorld\(\s*["']octopDevSso["']\s*,\s*bridge\.octopDevSso\s*\)/,
    );
  });
});
