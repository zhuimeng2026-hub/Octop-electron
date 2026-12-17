import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer, type Server } from "node:http";
import { create as createArchive } from "tar";
import { RuntimeInstallError } from "./types";
import { installRuntime, runtimeManifestURLs, runtimePlatform, runtimeReady } from "./download";
import { RuntimeManager } from "./manager";
import { ComponentNetwork } from "../video/network";

test("runtimePlatform uses shard platform keys", () => {
  assert.equal(runtimePlatform("win32", "x64"), "windows-amd64");
  assert.equal(runtimePlatform("win32", "arm64"), "windows-arm64");
  assert.equal(runtimePlatform("darwin", "arm64"), "darwin-arm64");
  assert.equal(runtimePlatform("linux", "x64"), "linux-amd64");
});

test("runtimeManifestURLs accepts a full URL and expands a base URL", () => {
  assert.deepEqual(runtimeManifestURLs("https://cdn.test/runtime-shards/1.4.0/windows-amd64/manifest.json"), [
    "https://cdn.test/runtime-shards/1.4.0/windows-amd64/manifest.json",
  ]);
  assert.deepEqual(runtimeManifestURLs("https://cdn.test/runtime-shards/1.4.0/,http://cdn.test/runtime-shards/1.4.0", "windows-amd64"), [
    "https://cdn.test/runtime-shards/1.4.0/windows-amd64/manifest.json",
    "http://cdn.test/runtime-shards/1.4.0/windows-amd64/manifest.json",
  ]);
  assert.deepEqual(runtimeManifestURLs(""), []);
});

test("runtimeReady requires an executable interpreter", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-runtime-ready-"));
  try {
    assert.equal(await runtimeReady(root, "win32"), false);
    await mkdir(join(root, "runtime"), { recursive: true });
    await writeFile(join(root, "runtime", "python.exe"), "");
    assert.equal(await runtimeReady(root, "win32"), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function withManifestServer(manifest: unknown, run: (url: string) => Promise<void>): Promise<void> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(manifest));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}/manifest.json`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("RuntimeManager rejects an unknown part after loading the manifest", async () => {
  await withManifestServer(
    {
      schema: "octop-desktop-runtime-parts/1",
      version: "test",
      platform: runtimePlatform(),
      parts: [{ id: "root", target: "", required: true, urls: ["http://127.0.0.1/never.tar.gz"] }],
    },
    async (url) => {
      const manager = new RuntimeManager({
        root: join(tmpdir(), "octop-runtime-root"),
        cacheDir: join(tmpdir(), "octop-runtime-cache"),
        manifestURL: url,
        logger: () => undefined,
      });
      await assert.rejects(() => manager.installPart("does-not-exist"), (error) => {
        assert.ok(error instanceof RuntimeInstallError);
        assert.equal(error.code, "NOT_FOUND");
        return true;
      });
    },
  );
});

test("RuntimeManager refuses to install the root part on demand", async () => {
  await withManifestServer(
    {
      schema: "octop-desktop-runtime-parts/1",
      version: "test",
      platform: runtimePlatform(),
      parts: [{ id: "root", target: "", required: true, urls: ["http://127.0.0.1/never.tar.gz"] }],
    },
    async (url) => {
      const manager = new RuntimeManager({
        root: join(tmpdir(), "octop-runtime-root-2"),
        cacheDir: join(tmpdir(), "octop-runtime-cache-2"),
        manifestURL: url,
        logger: () => undefined,
      });
      await assert.rejects(() => manager.installPart("root"), (error) => {
        assert.ok(error instanceof RuntimeInstallError);
        assert.equal(error.code, "PACKAGE_INVALID");
        return true;
      });
    },
  );
});

test("installRuntime downloads, verifies and extracts a tar.gz shard", async () => {
  const staging = await mkdtemp(join(tmpdir(), "octop-runtime-shard-src-"));
  const payloadPath = join(staging, "payload.txt");
  await writeFile(payloadPath, "runtime shard payload");
  const archivePath = join(staging, "shard.tar.gz");
  await createArchive({ file: archivePath, cwd: staging, gzip: true }, ["payload.txt"]);
  const archive = await readFile(archivePath);
  const digest = createHash("sha256").update(archive).digest("hex");

  const server: Server = createServer((req, res) => {
    if (req.url === "/shard.tar.gz") {
      res.writeHead(200, { "content-type": "application/gzip", "content-length": String(archive.length) });
      res.end(archive);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const temp = await mkdtemp(join(tmpdir(), "octop-runtime-install-"));
  try {
    const url = `http://127.0.0.1:${address.port}/shard.tar.gz`;
    const network = new ComponentNetwork([url]);
    await network.initialize();
    await installRuntime({
      root: join(temp, "portable"),
      cacheDir: join(temp, "cache"),
      manifest: {
        version: "test",
        parts: [
          {
            id: "app",
            urls: [url],
            size: archive.length,
            sha256: digest,
            format: "tar.gz",
            target: "packages",
            append: true,
            required: true,
            connections: 1,
          },
        ],
      },
      network,
      logger: () => undefined,
    });
    const extracted = await readFile(join(temp, "portable", "packages", "payload.txt"), "utf8");
    assert.equal(extracted, "runtime shard payload");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await rm(staging, { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  }
});
