import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  parseComponentCatalog,
  readCnbToken,
  resolvePartURLs,
  type ComponentCatalog,
} from "./component-installer";

const LOCKED: Record<string, string> = {
  "rea-video": "6a907059fc69bf3f7c2e8c9394ed876d203510aa",
  "capsule-cinema": "eadc0e00f4db210298a6867ee6ed5834a3ca3cd6",
};

const SHA = "a".repeat(64);

function catalog(overrides: Partial<ComponentCatalog> = {}): string {
  return JSON.stringify({
    schema: "octop-video-components/1",
    components: [
      {
        id: "rea-video",
        version: LOCKED["rea-video"],
        parts: [{ id: "rea-code", urls: ["https://example.invalid/rea.zip"], sha256: SHA, required: true }],
      },
    ],
    ...overrides,
  });
}

test("the catalog accepts a component whose version matches the locked one", () => {
  const parsed = parseComponentCatalog(catalog(), LOCKED);
  assert.equal(parsed.components.length, 1);
  assert.equal(parsed.components[0]?.id, "rea-video");
});

test("the catalog accepts a UTF-8 BOM from a Windows-generated manifest", () => {
  // PowerShell 5.1 writes `Set-Content -Encoding utf8` with a BOM. JSON.parse
  // rejects U+FEFF, so the parser strips it before decoding.
  const parsed = parseComponentCatalog("\uFEFF" + catalog(), LOCKED);
  assert.equal(parsed.components.length, 1);
  assert.equal(parsed.components[0]?.id, "rea-video");
});

test("the catalog rejects a component the shell does not know", () => {
  const raw = JSON.stringify({
    components: [
      {
        id: "some-other-tool",
        version: "abc",
        parts: [{ id: "x", urls: ["https://example.invalid/x.zip"], sha256: SHA }],
      },
    ],
  });
  assert.throws(() => parseComponentCatalog(raw, LOCKED), /未知组件/);
});

test("the catalog rejects a version that differs from the locked one", () => {
  const raw = JSON.stringify({
    components: [
      {
        id: "rea-video",
        version: "0000000000000000000000000000000000000000",
        parts: [{ id: "x", urls: ["https://example.invalid/x.zip"], sha256: SHA }],
      },
    ],
  });
  // A component that does not match the registry's version would install
  // something the shell refuses to use, so it must not be accepted.
  assert.throws(() => parseComponentCatalog(raw, LOCKED), /与清单锁定/);
});

test("the catalog rejects a part without a checksum", () => {
  const raw = JSON.stringify({
    components: [
      {
        id: "rea-video",
        version: LOCKED["rea-video"],
        parts: [{ id: "x", urls: ["https://example.invalid/x.zip"], sha256: "not-a-digest" }],
      },
    ],
  });
  assert.throws(() => parseComponentCatalog(raw, LOCKED), /SHA256/);
});

test("the catalog rejects a component without parts", () => {
  const raw = JSON.stringify({
    components: [{ id: "rea-video", version: LOCKED["rea-video"], parts: [] }],
  });
  assert.throws(() => parseComponentCatalog(raw, LOCKED), /可下载的分片/);
});

test("the catalog rejects a document without components", () => {
  assert.throws(() => parseComponentCatalog(JSON.stringify({}), LOCKED), /components/);
});

test("a relative part URL resolves against every mirror directory", () => {
  const resolved = resolvePartURLs(
    ["rea-video-abc.zip"],
    [
      "https://cdn.example.invalid/dist/release-manifest.json",
      "https://mirror.example.invalid/other/release-manifest.json",
    ],
  );
  assert.deepEqual(resolved, [
    "https://cdn.example.invalid/dist/rea-video-abc.zip",
    "https://mirror.example.invalid/other/rea-video-abc.zip",
  ]);
});

test("an absolute part URL is kept as it is", () => {
  const resolved = resolvePartURLs(
    ["https://cdn.example.invalid/a/b.zip"],
    ["https://mirror.example.invalid/release-manifest.json"],
  );
  assert.deepEqual(resolved, ["https://cdn.example.invalid/a/b.zip"]);
});

test("duplicate part URLs are collapsed", () => {
  const resolved = resolvePartURLs(
    ["a.zip", "a.zip", "https://x.invalid/a.zip"],
    ["https://cdn.example.invalid/release-manifest.json"],
  );
  assert.equal(resolved.length, 2);
});

test("the CNB token file yields the password part", async () => {
  // The file holds "cnb:<token>"; the API wants the password part as a
  // bearer token, so reading the whole string would authenticate nothing.
  const home = await mkdtemp(join(tmpdir(), "octop-cnb-"));
  await writeFile(join(home, ".cnb_token"), "cnb:secret-token-value\n", "utf8");
  assert.equal(readCnbToken(home), "secret-token-value");
});

test("a bare token file is used as it is", async () => {
  const home = await mkdtemp(join(tmpdir(), "octop-cnb-"));
  await writeFile(join(home, ".cnb_token"), "bare-token", "utf8");
  assert.equal(readCnbToken(home), "bare-token");
});

test("a missing token file yields no token", async () => {
  const home = await mkdtemp(join(tmpdir(), "octop-cnb-"));
  assert.equal(readCnbToken(home), "");
});
