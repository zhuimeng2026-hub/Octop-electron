import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readToolOutcome } from "./mcp-client";

/**
 * The studio wraps every tool result in its own envelope. An MCP call can
 * succeed at the transport level while the envelope says the work failed —
 * that gap is what made a failed re-render look like a finished video.
 * These cases pin down the verdict reader against the shapes the studio
 * actually returns.
 */
describe("readToolOutcome", () => {
  it("treats a result without an ok field as a success", () => {
    assert.deepEqual(readToolOutcome(null), { ok: true });
    assert.deepEqual(readToolOutcome({ output_path: "x.mp4" }), { ok: true });
  });

  it("reads the studio's failed envelope", () => {
    const outcome = readToolOutcome({
      ok: false,
      status: "failed",
      error: "Command exited with code 1.",
      stderr_tail: "workspace_dir must be under output",
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.message, "Command exited with code 1.");
  });

  it("reads a structured error object", () => {
    const outcome = readToolOutcome({
      ok: false,
      error: { code: "BAD_WORKSPACE", message: "outside output tree" },
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.message, "outside output tree");
    assert.equal(outcome.code, "BAD_WORKSPACE");
  });

  it("falls back to the first issue message when error is absent", () => {
    const outcome = readToolOutcome({
      ok: false,
      issues: [{ code: "GUARD", message: "directory refused" }],
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.message, "directory refused");
    assert.equal(outcome.code, "GUARD");
  });

  it("keeps a successful envelope successful", () => {
    assert.deepEqual(readToolOutcome({ ok: true, data: {} }), { ok: true });
  });
});
