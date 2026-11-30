import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { runtimePlatform } from "./manager";
import { runtimeReady, runtimeCacheDir } from "./download";
import { RuntimeInstallError, type RuntimeManifest } from "./types";

const dirs: string[] = [];
function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "octop-runtime-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  // Temp dirs are left for the OS to reap; unlinking here would risk the
  // Windows file-lock EPERM that already affects other tests.
  dirs.length = 0;
});

const manifest: RuntimeManifest = {
  version: "1.4.0",
  platform: "windows-amd64",
  parts: [
    { id: "runtime", urls: ["https://example.invalid/runtime.tar.gz"], required: true },
    { id: "deps-tencent", urls: ["https://example.invalid/tencent.tar.gz"], feature: "tencent" },
  ],
};

describe("runtimePlatform", () => {
  it("builds the shard URL token from platform + arch", () => {
    assert.equal(runtimePlatform("win32", "x64"), "windows-amd64");
    assert.equal(runtimePlatform("win32", "arm64"), "windows-arm64");
    assert.equal(runtimePlatform("darwin", "arm64"), "darwin-arm64");
    assert.equal(runtimePlatform("linux", "x64"), "linux-amd64");
  });
});

describe("runtimeReady", () => {
  it("is false when no state file exists", () => {
    assert.equal(runtimeReady(tempHome(), manifest), false);
  });

  it("is false when a required part is missing from state", () => {
    const home = tempHome();
    const cache = runtimeCacheDir(home);
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "state.json"), JSON.stringify({
      version: "1.4.0",
      parts: { "deps-tencent": { expected: "x", sha256: "x", size: 1, at: "now" } },
    }));
    assert.equal(runtimeReady(home, manifest), false);
  });

  it("is true when every required part is installed", () => {
    const home = tempHome();
    const cache = runtimeCacheDir(home);
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "state.json"), JSON.stringify({
      version: "1.4.0",
      parts: {
        runtime: { expected: "x", sha256: "x", size: 1, at: "now" },
        "deps-tencent": { expected: "x", sha256: "x", size: 1, at: "now" },
      },
    }));
    assert.equal(runtimeReady(home, manifest), true);
  });

  it("returns false (never throws) on a corrupt state file", () => {
    const home = tempHome();
    const cache = runtimeCacheDir(home);
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "state.json"), "{not json");
    assert.equal(runtimeReady(home, manifest), false);
  });
});

describe("RuntimeInstallError", () => {
  it("carries a renderer-facing code", () => {
    const err = new RuntimeInstallError("RUNTIME_UNAVAILABLE");
    assert.equal(err.code, "RUNTIME_UNAVAILABLE");
    assert.ok(err instanceof Error);
  });
});
