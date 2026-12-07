import assert from "node:assert/strict";
import test from "node:test";

import { fetchComponentDownloadConfig } from "./component-download";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("the server's coordinates reach the shell with the auth header", async () => {
  const seen: Array<{ url: string; auth: string | null }> = [];
  const config = await fetchComponentDownloadConfig("https://octop.example/", "tok-1", {
    fetchImpl: async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        auth: new Headers(init?.headers).get("Authorization"),
      });
      return jsonResponse({
        manifest_url: "https://api.cnb.cool/org/repo/-/git/raw/main/release-manifest.json",
        remotion_manifest_url: "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json",
        runtime_manifest_url: "https://api.cnb.cool/org/repo/-/releases/download/runtime-shards-1.4.0/manifest.json",
        token: "cnb-secret",
      });
    },
  });
  assert.deepEqual(config, {
    manifestURL: "https://api.cnb.cool/org/repo/-/git/raw/main/release-manifest.json",
    remotionManifestURL: "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json",
    runtimeManifestURL:
      "https://api.cnb.cool/org/repo/-/releases/download/runtime-shards-1.4.0/manifest.json",
    token: "cnb-secret",
  });
  assert.equal(seen.at(0)?.url, "https://octop.example/api/providers/component-download");
  assert.equal(seen.at(0)?.auth, "Bearer tok-1");
});

test("an empty server token stays empty so the shell keeps its own fallback", async () => {
  const config = await fetchComponentDownloadConfig("https://octop.example", "tok", {
    fetchImpl: async () => jsonResponse({ manifest_url: "https://cnb.cool/m.json", token: "" }),
  });
  assert.deepEqual(config, {
    manifestURL: "https://cnb.cool/m.json",
    remotionManifestURL: "",
    runtimeManifestURL: "",
    token: "",
  });
});

test("a runtime-only answer is enough for the shard installer", async () => {
  const config = await fetchComponentDownloadConfig("https://octop.example", "tok", {
    fetchImpl: async () =>
      jsonResponse({
        runtime_manifest_url: "https://cnb.cool/rt/manifest.json",
        token: "cnb-secret",
      }),
  });
  assert.deepEqual(config, {
    manifestURL: "",
    remotionManifestURL: "",
    runtimeManifestURL: "https://cnb.cool/rt/manifest.json",
    token: "cnb-secret",
  });
});

test("a missing URL yields null and does not overwrite the installer", async () => {
  const config = await fetchComponentDownloadConfig("https://octop.example", "tok", {
    fetchImpl: async () => jsonResponse({ token: "cnb-secret" }),
  });
  assert.equal(config, null);
});

test("a non-OK response yields null", async () => {
  const config = await fetchComponentDownloadConfig("https://octop.example", "tok", {
    fetchImpl: async () => jsonResponse({ detail: "forbidden" }, 403),
  });
  assert.equal(config, null);
});

test("a network failure yields null", async () => {
  const config = await fetchComponentDownloadConfig("https://octop.example", "tok", {
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(config, null);
});

test("no base URL or no token skips the request entirely", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return jsonResponse({ manifest_url: "https://cnb.cool/m.json" });
  };
  assert.equal(await fetchComponentDownloadConfig(null, "tok", { fetchImpl }), null);
  assert.equal(await fetchComponentDownloadConfig("https://octop.example", "", { fetchImpl }), null);
  assert.equal(called, false);
});
