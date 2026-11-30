import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  clearDrops,
  expandDroppedPaths,
  mediaTypeFor,
  publishDrop,
  resolveDropEntry,
  MAX_DROP_FILES,
} from "./files";

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "octop-drop-"));
}

test("expandDroppedPaths keeps regular files and drops relative paths", () => {
  const root = scratch();
  try {
    const file = join(root, "clip.mp4");
    writeFileSync(file, "x");
    const { files, truncated } = expandDroppedPaths([file, "relative.txt", "", join(root, "gone.png")]);
    assert.equal(truncated, false);
    assert.equal(files.length, 1);
    const [clip] = files;
    assert.ok(clip);
    assert.equal(clip.name, "clip.mp4");
    assert.equal(clip.type, "video/mp4");
    assert.equal(clip.size, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("expandDroppedPaths walks a directory in sorted order", () => {
  const root = scratch();
  try {
    mkdirSync(join(root, "pack"));
    writeFileSync(join(root, "pack", "b.png"), "bb");
    writeFileSync(join(root, "pack", "a.png"), "a");
    const { files } = expandDroppedPaths([join(root, "pack")]);
    assert.deepEqual(files.map((file) => file.name), ["a.png", "b.png"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("expandDroppedPaths stops at the per-drop cap", () => {
  const root = scratch();
  try {
    for (let i = 0; i < MAX_DROP_FILES + 3; i += 1) {
      writeFileSync(join(root, `f${String(i).padStart(4, "0")}.txt`), "x");
    }
    const { files, truncated } = expandDroppedPaths([root]);
    assert.equal(truncated, true);
    assert.equal(files.length, MAX_DROP_FILES);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mediaTypeFor falls back to binary for unknown extensions", () => {
  assert.equal(mediaTypeFor("a.PNG"), "image/png");
  assert.equal(mediaTypeFor("a.unknown"), "application/octet-stream");
  assert.equal(mediaTypeFor("no-extension"), "application/octet-stream");
});

test("a published drop resolves by token and index only", () => {
  clearDrops();
  const root = scratch();
  try {
    const file = join(root, "note.txt");
    writeFileSync(file, "hello");
    const { files } = expandDroppedPaths([file]);
    const published = publishDrop(
      files,
      (key) => `octop://app/drop/${key}`,
      () => "token",
    );
    assert.deepEqual(published.urls, ["octop://app/drop/token/0"]);
    assert.equal(resolveDropEntry("token/0")?.name, "note.txt");
    assert.equal(resolveDropEntry("token/1"), null);
    assert.equal(resolveDropEntry("other/0"), null);
    assert.equal(resolveDropEntry("token"), null);
  } finally {
    clearDrops();
    rmSync(root, { recursive: true, force: true });
  }
});
