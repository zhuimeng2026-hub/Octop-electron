import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import AdmZip from "adm-zip";
import * as tar from "tar";
import {
  loadComponentManifest,
  manifestURLs,
  planChunks,
  rangeStart,
  runComponentInstall,
  safeEntryPath,
} from "./download";
import { ComponentNetwork } from "./network";

test("manifestURLs keeps valid mirrors in order and drops bad entries", () => {
  const urls = manifestURLs(
    " https://a.example/m.json , http://b.example/m.json , ftp://bad/m.json , https://a.example/m.json ",
  );
  assert.deepEqual(urls, ["https://a.example/m.json", "http://b.example/m.json"]);
  assert.deepEqual(manifestURLs("http://a.example/m.json,https://b.example/m.json", true), ["https://b.example/m.json"]);
});

test("loadComponentManifest fails over to the next mirror", async () => {
  const manifest = { version: "1", parts: [{ id: "core", urls: ["https://a/core.zip"], sha256: "a".repeat(64), required: true }] };
  const fetched: string[] = [];
  const result = await loadComponentManifest(
    ["https://bad.example/manifest.json", "https://good.example/manifest.json"],
    async (url) => {
      fetched.push(url);
      if (url.includes("bad")) return { status: 503, body: "" };
      return { status: 200, body: JSON.stringify(manifest) };
    },
    () => undefined,
  );
  assert.equal(result.version, "1");
  assert.deepEqual(fetched, ["https://bad.example/manifest.json", "https://good.example/manifest.json"]);
});

test("loadComponentManifest rejects missing and malformed part SHA256", async () => {
  for (const sha256 of [undefined, "xyz", "a".repeat(63)]) {
    const body = JSON.stringify({ version: "1", parts: [{ id: "core", urls: ["https://a/core.zip"], sha256 }] });
    await assert.rejects(
      loadComponentManifest(["https://a/manifest.json"], async () => ({ status: 200, body }), () => undefined),
      /manifest unavailable/,
    );
  }
});

test("planChunks splits evenly and gives the remainder to the last range", () => {
  const chunks = planChunks(10 * 1024 * 1024, 4);
  assert.equal(chunks.length, 4);
  assert.equal(chunks[0]?.start, 0);
  assert.equal(chunks[0]?.end, Math.floor((10 * 1024 * 1024) / 4) - 1);
  assert.equal(chunks.at(-1)?.end, 10 * 1024 * 1024 - 1);
  assert.equal(planChunks(1024, 4).length, 1);
});

test("rangeStart reads the first byte of Content-Range", () => {
  assert.equal(rangeStart("bytes 4096-8191/10000"), 4096);
});

test("safeEntryPath rejects traversal and optional stripRoot entries", () => {
  assert.equal(safeEntryPath("/root", "../evil.txt", false), null);
  assert.equal(safeEntryPath("/root", "/absolute.txt", false), null);
  assert.equal(safeEntryPath("/root", "bundle/", true), null);
  assert.ok(safeEntryPath("/root", "bundle/node.exe", true)?.endsWith(join("root", "node.exe")));
});

async function serve(buffer: Buffer): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      res.writeHead(206, {
        "Content-Type": "application/zip",
        "Content-Range": `bytes ${start}-${end}/${buffer.length}`,
        "Content-Length": String(end - start + 1),
      });
      res.end(buffer.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": String(buffer.length) });
    res.end(buffer);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no test server port");
  return {
    url: `http://127.0.0.1:${address.port}/core.zip`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

test("runComponentInstall downloads parallel ranges, verifies SHA256 and extracts safely", async () => {
  const zip = new AdmZip();
  zip.addFile("payload.txt", Buffer.from("hello from parallel ranges"));
  zip.addFile("nested/second.txt", Buffer.from("second file"));
  // Force four real Range requests (the planner needs ~1 MiB per connection).
  zip.addFile("large.bin", Buffer.alloc(4 * 1024 * 1024, 0x5a));
  const buffer = zip.toBuffer();
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const server = await serve(buffer);
  const temp = await mkdtemp(join(tmpdir(), "octop-video-download-"));
  try {
    const network = new ComponentNetwork([server.url]);
    await network.initialize();
    await runComponentInstall({
      root: join(temp, "runtime"),
      cacheDir: join(temp, "cache"),
      manifest: {
        version: "test-1",
        parts: [
          {
            id: "core",
            urls: [server.url],
            size: buffer.length,
            sha256,
            format: "zip",
            required: true,
            connections: 4,
          },
        ],
      },
      network,
      logger: () => undefined,
    });
    assert.equal(await readFile(join(temp, "runtime", "payload.txt"), "utf8"), "hello from parallel ranges");
    assert.equal(await readFile(join(temp, "runtime", "nested", "second.txt"), "utf8"), "second file");
  } finally {
    await server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

/** Build a tar.gz in memory from a list of [path, content] pairs. */
async function makeTarGz(entries: Array<[string, string]>): Promise<Buffer> {
  const temp = await mkdtemp(join(tmpdir(), "octop-targz-"));
  try {
    const stage = join(temp, "stage");
    await mkdir(stage, { recursive: true });
    for (const [name, content] of entries) {
      const target = join(stage, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    const archive = join(temp, "bundle.tar.gz");
    await tar.create({ gzip: true, file: archive, cwd: stage }, entries.map(([name]) => name));
    return await readFile(archive);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

test("runComponentInstall unpacks a tar.gz shard", async () => {
  const buffer = await makeTarGz([
    ["runtime/hello.txt", "hello from a tarball"],
    ["runtime/nested/second.txt", "second file"],
  ]);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const server = await serve(buffer);
  const temp = await mkdtemp(join(tmpdir(), "octop-runtime-targz-"));
  try {
    const network = new ComponentNetwork([server.url]);
    await network.initialize();
    await runComponentInstall({
      root: join(temp, "runtime"),
      cacheDir: join(temp, "cache"),
      manifest: {
        version: "rt-1",
        parts: [
          {
            id: "runtime",
            urls: [server.url],
            size: buffer.length,
            sha256,
            format: "tar.gz",
            required: true,
          },
        ],
      },
      network,
      logger: () => undefined,
    });
    // The archive's top level is "runtime/", and the part has no target, so
    // the files land directly under the install root.
    assert.equal(await readFile(join(temp, "runtime", "runtime", "hello.txt"), "utf8"), "hello from a tarball");
    assert.equal(
      await readFile(join(temp, "runtime", "runtime", "nested", "second.txt"), "utf8"),
      "second file",
    );
  } finally {
    await server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("runComponentInstall rejects an unknown archive format", async () => {
  const buffer = await makeTarGz([["runtime/hello.txt", "x"]]);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const server = await serve(buffer);
  const temp = await mkdtemp(join(tmpdir(), "octop-runtime-badfmt-"));
  try {
    const network = new ComponentNetwork([server.url]);
    await network.initialize();
    await assert.rejects(
      runComponentInstall({
        root: join(temp, "runtime"),
        cacheDir: join(temp, "cache"),
        manifest: {
          version: "rt-2",
          parts: [
            {
              id: "runtime",
              urls: [server.url],
              size: buffer.length,
              sha256,
              format: "rar",
              required: true,
            },
          ],
        },
        network,
        logger: () => undefined,
      }),
      /unsupported archive format/,
    );
  } finally {
    await server.close();
    await rm(temp, { recursive: true, force: true });
  }
});
