import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { LibraryError } from "./library-types";
import {
  collectImagePaths,
  libraryPathsPayload,
  mimeTypeFor,
  normalizeMode,
  pathPayload,
  recognizeBytes,
} from "./recognize";

const API = () => "http://127.0.0.1:8088/api";

test("mimeTypeFor maps extensions, case-insensitive", () => {
  assert.equal(mimeTypeFor("a.PNG"), "image/png");
  assert.equal(mimeTypeFor("a.jpeg"), "image/jpeg");
  assert.equal(mimeTypeFor("a.webp"), "image/webp");
  assert.equal(mimeTypeFor("a.gif"), "image/gif");
  assert.equal(mimeTypeFor("v.MP4"), "video/mp4");
  assert.equal(mimeTypeFor("v.mov"), "video/quicktime");
  assert.equal(mimeTypeFor("doc.txt"), "application/octet-stream");
  assert.equal(mimeTypeFor("noext"), "application/octet-stream");
});

test("normalizeMode only accepts describe", () => {
  assert.equal(normalizeMode("describe"), "describe");
  assert.equal(normalizeMode("categorize"), "categorize");
  assert.equal(normalizeMode(undefined), "categorize");
  assert.equal(normalizeMode("bogus"), "categorize");
});

test("pathPayload skips missing files, describes regular files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-recog-"));
  try {
    const file = join(dir, "photo.png");
    await writeFile(file, Buffer.from("x"));
    const ok = await pathPayload(file);
    assert.ok(ok);
    assert.equal(ok.name, "photo.png");
    assert.equal(ok.bytes, 1);
    assert.equal(ok.mediaType, "image/png");
    assert.equal(await pathPayload(join(dir, "missing.png")), null);
    assert.equal(await pathPayload(dir), null); // a directory, not a file

    const payload = await libraryPathsPayload([file, join(dir, "missing.png")]);
    assert.equal(payload.items.length, 1);
  } finally {
    const { rm } = await import("node:fs/promises");
    await rm(dir, { recursive: true, force: true });
  }
});

test("collectImagePaths finds nested images, caps at 501, ignores non-images", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-recog-walk-"));
  try {
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "a.png"), Buffer.from("a"));
    await writeFile(join(dir, "sub", "b.JPG"), Buffer.from("b"));
    await writeFile(join(dir, "sub", "note.txt"), Buffer.from("c"));
    const found = await collectImagePaths(dir);
    assert.equal(found.length, 2);
    assert.ok(found.every((p) => mimeTypeFor(p).startsWith("image/")));

    // Cap: >500 images returns exactly 501 (Go returns when len > 500).
    const many = await mkdtemp(join(tmpdir(), "octop-recog-many-"));
    for (let i = 0; i < 505; i++) {
      await writeFile(join(many, `${i}.png`), Buffer.from("x"));
    }
    try {
      assert.equal((await collectImagePaths(many)).length, 501);
    } finally {
      const { rm } = await import("node:fs/promises");
      await rm(many, { recursive: true, force: true });
    }
  } finally {
    const { rm } = await import("node:fs/promises");
    await rm(dir, { recursive: true, force: true });
  }
});

test("recognizeBytes posts multipart with bearer token and returns first item", async () => {
  const original = globalThis.fetch;
  let seen: { url?: string; method?: string; auth?: string; contentType?: string } = {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen = {
      url: String(input),
      method: init?.method,
      auth: headers.get("Authorization") ?? undefined,
      contentType: headers.get("Content-Type") ?? undefined,
    };
    return new Response(JSON.stringify({ items: [{ category: "food", confidence: 0.9 }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const result = await recognizeBytes(
      "tok",
      Buffer.from("img"),
      "image/png",
      "/photos",
      "describe",
      API,
    );
    assert.deepEqual(result, { category: "food", confidence: 0.9 });
    assert.equal(seen.url, "http://127.0.0.1:8088/api/product-library/recognize");
    assert.equal(seen.method, "POST");
    assert.equal(seen.auth, "Bearer tok");
    assert.match(seen.contentType ?? "", /^multipart\/form-data; boundary=/);
  } finally {
    globalThis.fetch = original;
  }
});

test("recognizeBytes maps server error messages to known codes", async () => {
  const cases: Array<[string, string]> = [
    ["no enabled vision model configured", "VISION_MODEL_UNAVAILABLE"],
    ["image exceeds the vision size limit (20MB)", "IMAGE_TOO_LARGE"],
    ["unsupported image type: image/bmp", "IMAGE_UNSUPPORTED"],
    ["something else went wrong", "RECOGNITION_FAILED"],
  ];
  const original = globalThis.fetch;
  try {
    for (const [message, expected] of cases) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ items: [{ error: message }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      await assert.rejects(
        () => recognizeBytes("tok", Buffer.from("x"), "image/png", "", "categorize", API),
        (err: unknown) => err instanceof LibraryError && err.code === expected,
      );
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("recognizeBytes rejects on auth, non-200, empty items, and network failure", async () => {
  const original = globalThis.fetch;
  try {
    await assert.rejects(
      () => recognizeBytes("", Buffer.from("x"), "image/png", "", "categorize", API),
      (err: unknown) => err instanceof LibraryError && err.code === "AUTH_REQUIRED",
    );

    globalThis.fetch = (async () =>
      new Response("nope", { status: 500 })) as typeof fetch;
    await assert.rejects(
      () => recognizeBytes("tok", Buffer.from("x"), "image/png", "", "categorize", API),
      (err: unknown) => err instanceof LibraryError && err.code === "RECOGNITION_FAILED",
    );

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ items: [] }), { status: 200 })) as typeof fetch;
    await assert.rejects(
      () => recognizeBytes("tok", Buffer.from("x"), "image/png", "", "categorize", API),
      (err: unknown) => err instanceof LibraryError && err.code === "RECOGNITION_FAILED",
    );

    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    await assert.rejects(
      () => recognizeBytes("tok", Buffer.from("x"), "image/png", "", "categorize", API),
      (err: unknown) => err instanceof LibraryError && err.code === "RECOGNITION_FAILED",
    );
  } finally {
    globalThis.fetch = original;
  }
});
