import assert from "node:assert/strict";
import { isAbsolute, join, sep } from "node:path";
import test from "node:test";

import { safeAssetName } from "./store";

test("safeAssetName strips directories and keeps a usable name", () => {
  assert.equal(safeAssetName("/tmp/photo.png"), "photo.png");
  assert.equal(safeAssetName("C:\\Users\\me\\photo.png"), "photo.png");
  assert.equal(safeAssetName("sub/dir/photo.png"), "photo.png");
});

test("safeAssetName neutralises traversal, NUL and empty names", () => {
  assert.equal(safeAssetName("../secret.png"), "secret.png");
  assert.equal(safeAssetName("..\\..\\secret.png"), "secret.png");
  assert.equal(safeAssetName("bad\0name.png"), "bad_name.png");
  for (const name of ["", ".", "..", "/", "\\"]) {
    assert.equal(safeAssetName(name), "asset");
  }
});

test("safeAssetName output stays inside the assets directory", () => {
  const assets = join("root", "assets");
  for (const name of ["../secret.png", "/etc/passwd", "C:\\windows\\system32\\config", "..", ""]) {
    const candidate = join(assets, safeAssetName(name));
    assert.equal(candidate.startsWith(assets + sep), true);
    assert.equal(isAbsolute(candidate), false);
  }
});
