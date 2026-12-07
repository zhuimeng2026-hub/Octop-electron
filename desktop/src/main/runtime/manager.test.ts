import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import * as tar from "tar";

import { RuntimeManager, runtimePlatform } from "./manager";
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

/**
 * A private distribution repository rejects anonymous requests before it
 * looks at the path, so the token has to travel with the manifest fetch and
 * with every shard download.
 */
describe("RuntimeManager authorization", () => {
  it("sends the bearer token with the manifest and the shard download", async () => {
    const home = tempHome();
    const stage = join(home, "stage");
    mkdirSync(stage, { recursive: true });
    writeFileSync(join(stage, "hello.txt"), "shard payload", "utf8");
    const archive = join(home, "shard.tar.gz");
    await tar.create({ gzip: true, file: archive, cwd: stage }, ["hello.txt"]);
    const payload = readFileSync(archive);
    const sha256 = createHash("sha256").update(payload).digest("hex");

    const authHeaders: Array<string | undefined> = [];
    const server: Server = createServer((req, res) => {
      authHeaders.push(req.headers.authorization);
      if (req.url?.includes("manifest.json")) {
        const body = JSON.stringify({
          schema: "octop-desktop-runtime-parts/1",
          version: "1.4.0",
          platform: runtimePlatform(),
          parts: [
            {
              id: "runtime",
              urls: [`http://127.0.0.1:${(server.address() as { port: number }).port}/shard.tar.gz`],
              size: payload.length,
              sha256,
              format: "tar.gz",
              required: true,
            },
          ],
        });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": String(body.length) });
        res.end(body);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": String(payload.length) });
      res.end(payload);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const manager = new RuntimeManager({
        root: join(home, "runtime"),
        cacheDir: runtimeCacheDir(home),
        manifestURL: `http://127.0.0.1:${port}/manifest.json`,
        token: "cnb-secret",
      });
      await manager.installPart("runtime");
      // Both the catalog request and the shard request carry the token.
      assert.ok(authHeaders.length >= 2, `expected several requests, saw ${authHeaders.length}`);
      for (const header of authHeaders) {
        assert.equal(header, "Bearer cnb-secret");
      }
      assert.equal(
        readFileSync(join(home, "runtime", "hello.txt"), "utf8"),
        "shard payload",
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("keeps the build-time coordinates when no token is configured", async () => {
    const home = tempHome();
    const manager = new RuntimeManager({
      root: join(home, "runtime"),
      cacheDir: runtimeCacheDir(home),
      manifestURL: "https://example.invalid/manifest.json",
    });
    // No token: the snapshot still works, it just cannot reach a private repo.
    const snapshot = await manager.snapshot();
    assert.equal(snapshot.ready, false);
  });
});
