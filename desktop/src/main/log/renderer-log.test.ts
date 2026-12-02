import assert from "node:assert/strict";
import { test } from "node:test";

import { RENDERER_LOG_MAX_CHARS, sanitizeRendererLog } from "./renderer-log";

/**
 * The renderer is an untrusted writer: anything it sends over
 * `octop:log:write` must not be able to forge a level, split one entry into
 * two, or grow the file without bound.
 */

test("accepts only info and error as levels", () => {
  assert.deepEqual(sanitizeRendererLog("info", "hello"), {
    level: "info",
    message: "[renderer] hello",
  });
  assert.deepEqual(sanitizeRendererLog("error", "boom"), {
    level: "error",
    message: "[renderer] boom",
  });
  // Everything else degrades to info — a page cannot mint `warn` or `ERROR`.
  for (const forged of ["warn", "ERROR", "Error", "debug", "", null, undefined, 1, {}]) {
    assert.equal(sanitizeRendererLog(forged, "x")?.level, "info");
  }
});

test("collapses newlines so one entry cannot forge a second", () => {
  const injected = "guard.check.start\n2026-01-01T00:00:00.000Z INFO [shell] forged";
  const line = sanitizeRendererLog("info", injected);
  assert.ok(line);
  assert.equal(line.message.includes("\n"), false);
  assert.equal(line.message.includes("\r"), false);
  assert.equal(
    line.message,
    "[renderer] guard.check.start 2026-01-01T00:00:00.000Z INFO [shell] forged",
  );
  // CRLF, bare CR and repeated blank lines collapse the same way.
  assert.equal(sanitizeRendererLog("info", "a\r\nn\rb\n\n\nc")?.message, "[renderer] a n b c");
});

test("truncates to the cap so the file cannot be grown without bound", () => {
  const huge = "x".repeat(RENDERER_LOG_MAX_CHARS * 5);
  const line = sanitizeRendererLog("info", huge);
  assert.ok(line);
  assert.equal(line.message.length, "[renderer] ".length + RENDERER_LOG_MAX_CHARS);
});

test("drops empty, blank and non-string messages instead of writing a stub line", () => {
  assert.equal(sanitizeRendererLog("info", ""), null);
  assert.equal(sanitizeRendererLog("info", "   \n\r\n  "), null);
  assert.equal(sanitizeRendererLog("info", null), null);
  assert.equal(sanitizeRendererLog("info", undefined), null);
  // A primitive is stringified rather than silently dropped.
  assert.equal(sanitizeRendererLog("info", 42)?.message, "[renderer] 42");
});
