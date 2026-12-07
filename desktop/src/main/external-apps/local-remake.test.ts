import assert from "node:assert/strict";
import { test } from "node:test";

import { needsCommandInterpreter } from "./spawn";

/**
 * `ffmpeg` is frequently a `.bat` / `.cmd` shim on PATH — a wrapper that
 * forwards to the real binary. Windows refuses to spawn those directly, so
 * the local render has to route them through the command interpreter.
 *
 * These tests pin that decision, because the failure it prevents is a bare
 * `spawn EINVAL` with no hint about what went wrong.
 */

test("a batch shim needs the command interpreter on Windows", () => {
  // The check is Windows-only by design; on other platforms a `.bat` file
  // is not a thing.
  if (process.platform !== "win32") {
    assert.equal(needsCommandInterpreter("C:/tools/ffmpeg.bat"), false);
    return;
  }
  assert.equal(needsCommandInterpreter("C:/Users/me/bin/ffmpeg.BAT"), true);
  assert.equal(needsCommandInterpreter("C:/Users/me/bin/ffmpeg.cmd"), true);
});

test("a real executable is spawned directly", () => {
  if (process.platform !== "win32") {
    assert.equal(needsCommandInterpreter("/usr/bin/ffmpeg"), false);
    return;
  }
  assert.equal(needsCommandInterpreter("C:/tools/ffmpeg/ffmpeg.exe"), false);
  assert.equal(needsCommandInterpreter("C:/tools/ffmpeg/ffprobe.exe"), false);
});

test("a file without an extension is spawned directly", () => {
  if (process.platform !== "win32") {
    assert.equal(needsCommandInterpreter("/usr/local/bin/ffmpeg"), false);
    return;
  }
  assert.equal(needsCommandInterpreter("C:/tools/ffmpeg"), false);
});
