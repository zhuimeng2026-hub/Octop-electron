import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  OutputDirectoryStore,
  checkPayloadOutputDir,
  defaultOutputDirectoryPath,
  validateOutputDirectory,
} from "./output-directory";

/**
 * The output directory of the video tools.
 *
 * The point of these tests is the failure mode that motivated the setting:
 * a directory that is missing, is a file, or cannot be written to has to be
 * refused *before* a job writes into it, and the reason has to say which of
 * those it was.
 */

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "octop-output-dir-"));
  tempDirs.push(dir);
  return dir;
}

test.afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

test("an empty path is refused", () => {
  const result = validateOutputDirectory("   ");
  assert.equal(result.ok, false);
  assert.equal(result.code, "EMPTY");
});

test("a relative path is refused", () => {
  const result = validateOutputDirectory("output/videos");
  assert.equal(result.ok, false);
  assert.equal(result.code, "NOT_ABSOLUTE");
});

test("a missing directory is reported when it may not be created", async () => {
  const dir = await tempDir();
  const result = validateOutputDirectory(join(dir, "does-not-exist"));
  assert.equal(result.ok, false);
  assert.equal(result.code, "NOT_FOUND");
  assert.match(result.message, /目录不存在/);
});

test("a missing directory is created when the user named it", async () => {
  const dir = await tempDir();
  const target = join(dir, "results");
  const result = validateOutputDirectory(target, { create: true });
  assert.equal(result.ok, true);
  assert.equal(result.code, "OK");
  assert.equal(result.path, target);
});

test("a file where a directory is expected is reported", async () => {
  const dir = await tempDir();
  const file = join(dir, "a-file.txt");
  await writeFile(file, "x", "utf8");
  const result = validateOutputDirectory(file);
  assert.equal(result.ok, false);
  assert.equal(result.code, "NOT_A_DIRECTORY");
});

test("a writable directory passes", async () => {
  const dir = await tempDir();
  const result = validateOutputDirectory(dir);
  assert.equal(result.ok, true);
  assert.equal(result.code, "OK");
});

test("the write probe leaves nothing behind", async () => {
  const dir = await tempDir();
  validateOutputDirectory(dir);
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual(await readdir(dir), []);
});

test("the settings are stored next to the application and read back", async () => {
  const appDataDir = await tempDir();
  const store = new OutputDirectoryStore(
    defaultOutputDirectoryPath(appDataDir),
  );
  assert.deepEqual(store.load(), { outputRoot: "" });

  store.save({ outputRoot: "D:\\OctopOutput" });
  assert.deepEqual(store.load(), { outputRoot: "D:\\OctopOutput" });
});

test("an empty path clears the setting", async () => {
  const appDataDir = await tempDir();
  const store = new OutputDirectoryStore(
    defaultOutputDirectoryPath(appDataDir),
  );
  store.save({ outputRoot: "D:\\OctopOutput" });
  store.save({ outputRoot: "" });
  assert.deepEqual(store.load(), { outputRoot: "" });
});

test("a broken file falls back to the default", async () => {
  const appDataDir = await tempDir();
  const path = defaultOutputDirectoryPath(appDataDir);
  await writeFile(path, "{not json", "utf8");
  const store = new OutputDirectoryStore(path);
  assert.deepEqual(store.load(), { outputRoot: "" });
});

test("a payload without an output directory is left to the tool", () => {
  assert.equal(checkPayloadOutputDir(undefined), null);
  assert.equal(checkPayloadOutputDir({}), null);
  assert.equal(checkPayloadOutputDir({ out_dir: "" }), null);
  assert.equal(checkPayloadOutputDir({ out_dir: "   " }), null);
});

test("a payload naming a usable directory passes", async () => {
  const dir = await tempDir();
  assert.equal(checkPayloadOutputDir({ out_dir: dir }), null);
});

test("a payload naming a missing directory is refused", async () => {
  const dir = await tempDir();
  const problem = checkPayloadOutputDir({
    out_dir: join(dir, "does-not-exist"),
  });
  assert.ok(problem);
  assert.equal(problem.code, "NOT_FOUND");
});
