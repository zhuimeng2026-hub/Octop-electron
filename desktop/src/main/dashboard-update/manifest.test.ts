import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isAllowedZipUrl,
  manifestPlatform,
  manifestQuery,
  manifestUrl,
  parseManifest,
} from "./manifest";

const SHA = "a".repeat(64);

function body(overrides: Record<string, unknown> = {}) {
  return {
    channel: "stable",
    version: "0.4.3",
    minContract: 3,
    maxContract: 3,
    publishedAt: "2026-12-02T04:00:00Z",
    notes: "拆解结论面板支持取消任务",
    zip: { url: "https://ocbot.example.test/api/desktop/dashboard/0.4.3.zip", sha256: SHA, bytes: 4123456 },
    ...overrides,
  };
}

const opts = (current: string | null, shellContract = 3) => ({ shellContract, current, channel: "stable" });

describe("isAllowedZipUrl", () => {
  it("accepts https", () => {
    assert.equal(isAllowedZipUrl("https://example.test/a.zip"), true);
  });

  it("accepts loopback http for local development", () => {
    assert.equal(isAllowedZipUrl("http://127.0.0.1:8080/a.zip"), true);
    assert.equal(isAllowedZipUrl("http://localhost:8080/a.zip"), true);
  });

  it("rejects plain http on a real host", () => {
    assert.equal(isAllowedZipUrl("http://example.test/a.zip"), false);
  });

  it("rejects non-http schemes and garbage", () => {
    assert.equal(isAllowedZipUrl("file:///etc/passwd"), false);
    assert.equal(isAllowedZipUrl("ftp://example.test/a.zip"), false);
    assert.equal(isAllowedZipUrl("not a url"), false);
  });
});

describe("parseManifest", () => {
  it("accepts a well-formed manifest for a newer version", () => {
    const parsed = parseManifest(body(), opts("0.4.2"));
    assert.ok(parsed.ok);
    assert.equal(parsed.manifest.version, "0.4.3");
    assert.equal(parsed.manifest.zip.sha256, SHA);
    assert.equal(parsed.outdated, false);
  });

  it("flags an equal version as up-to-date instead of an error", () => {
    const parsed = parseManifest(body(), opts("0.4.3"));
    assert.ok(parsed.ok);
    assert.equal(parsed.outdated, true);
  });

  it("flags an older version as up-to-date", () => {
    const parsed = parseManifest(body({ version: "0.4.1" }), opts("0.4.2"));
    assert.ok(parsed.ok);
    assert.equal(parsed.outdated, true);
  });

  it("treats a fresh install as never up-to-date", () => {
    const parsed = parseManifest(body(), opts(null));
    assert.ok(parsed.ok);
    assert.equal(parsed.outdated, false);
  });

  it("rejects a manifest without sha256", () => {
    const parsed = parseManifest(body({ zip: { url: "https://example.test/a.zip" } }), opts("0.4.2"));
    assert.ok(!parsed.ok);
    assert.equal(parsed.reason, "missing-sha256");
  });

  it("rejects a malformed sha256", () => {
    const parsed = parseManifest(
      body({ zip: { url: "https://example.test/a.zip", sha256: "deadbeef" } }),
      opts("0.4.2"),
    );
    assert.ok(!parsed.ok);
    assert.equal(parsed.reason, "missing-sha256");
  });

  it("rejects a plain http download url", () => {
    const parsed = parseManifest(
      body({ zip: { url: "http://example.test/a.zip", sha256: SHA } }),
      opts("0.4.2"),
    );
    assert.ok(!parsed.ok);
    assert.equal(parsed.reason, "unsafe-url");
  });

  it("rejects a version that cannot be ordered", () => {
    const parsed = parseManifest(body({ version: "latest" }), opts("0.4.2"));
    assert.ok(!parsed.ok);
    assert.equal(parsed.reason, "bad-version");
  });

  it("reports a contract range this shell cannot satisfy", () => {
    const parsed = parseManifest(body({ minContract: 4, maxContract: 4 }), opts("0.4.2", 3));
    assert.ok(!parsed.ok);
    assert.equal(parsed.reason, "contract-mismatch");
    assert.match(parsed.detail, /need 4\.\.4, shell 3/);
  });

  it("accepts a shell inside a wider range", () => {
    const parsed = parseManifest(body({ minContract: 2, maxContract: 4 }), opts("0.4.2", 3));
    assert.ok(parsed.ok);
  });

  it("rejects an inverted contract range", () => {
    const parsed = parseManifest(body({ minContract: 5, maxContract: 2 }), opts("0.4.2", 3));
    assert.ok(!parsed.ok);
    assert.equal(parsed.reason, "bad-contract");
  });

  it("rejects a response with no zip block", () => {
    const parsed = parseManifest({ version: "0.4.3" }, opts("0.4.2"));
    assert.ok(!parsed.ok);
    assert.equal(parsed.reason, "invalid-shape");
  });

  it("unwraps a data envelope", () => {
    const parsed = parseManifest({ success: true, data: body() }, opts("0.4.2"));
    assert.ok(parsed.ok);
    assert.equal(parsed.manifest.version, "0.4.3");
  });
});

describe("manifestUrl / manifestQuery", () => {
  it("puts the manifest under the backend the shell already talks to (Q1)", () => {
    const url = manifestUrl("https://ocbot.aixifs.com/videogen/", {
      channel: "stable",
      platform: "win32-x64",
      contract: 3,
      current: "0.4.2",
    });
    assert.ok(
      url.startsWith("https://ocbot.aixifs.com/videogen/api/desktop/dashboard-manifest?"),
      url,
    );
    const query = new URL(url).searchParams;
    assert.equal(query.get("channel"), "stable");
    assert.equal(query.get("platform"), "win32-x64");
    assert.equal(query.get("contract"), "3");
    assert.equal(query.get("current"), "0.4.2");
  });

  it("omits current on a fresh install", () => {
    assert.equal(
      manifestQuery({ channel: "stable", platform: "win32-x64", contract: 3, current: null }),
      "channel=stable&platform=win32-x64&contract=3",
    );
  });

  it("builds the platform token passed in the query", () => {
    assert.equal(manifestPlatform("win32", "x64"), "win32-x64");
    assert.equal(manifestPlatform("darwin", "arm64"), "darwin-arm64");
  });
});
