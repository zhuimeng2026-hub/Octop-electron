import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  DASHBOARD_STATE_SCHEMA,
  MAX_CONSECUTIVE_FAILURES,
  activate,
  autoCheckSuspended,
  emptyState,
  invalidateActive,
  parseState,
  readState,
  recordFailure,
  statePath,
  writeState,
} from "./state";

const dirs: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "octop-dashboard-state-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const record = (version: string, contractVersion = 3) => ({
  version,
  contractVersion,
  activatedAt: "2026-12-02T05:10:00Z",
});

describe("parseState", () => {
  it("accepts a well-formed document", () => {
    const parsed = parseState({
      schema: DASHBOARD_STATE_SCHEMA,
      channel: "stable",
      active: record("0.4.3"),
      previous: record("0.4.2"),
      consecutiveFailures: 1,
      lastCheckAt: "2026-12-02T05:09:40Z",
    });
    assert.ok(parsed);
    assert.equal(parsed.channel, "stable");
    assert.equal(parsed.active?.version, "0.4.3");
    assert.equal(parsed.previous?.version, "0.4.2");
    assert.equal(parsed.consecutiveFailures, 1);
    assert.equal(parsed.lastCheckAt, "2026-12-02T05:09:40Z");
  });

  it("rejects an unknown schema so a future file is never half-read", () => {
    assert.equal(parseState({ schema: 99, channel: "stable", active: record("1.0.0") }), null);
  });

  it("rejects a non-object", () => {
    assert.equal(parseState(null), null);
    assert.equal(parseState("nope"), null);
    assert.equal(parseState([]), null);
  });

  it("drops a malformed active record instead of guessing at it", () => {
    const parsed = parseState({ schema: 1, channel: "stable", active: { version: "" } });
    assert.ok(parsed);
    assert.equal(parsed.active, null);
  });

  it("fills defaults for missing optional fields", () => {
    const parsed = parseState({ schema: 1 });
    assert.ok(parsed);
    assert.equal(parsed.channel, "stable");
    assert.equal(parsed.active, null);
    assert.equal(parsed.previous, null);
    assert.equal(parsed.consecutiveFailures, 0);
    assert.equal(parsed.lastCheckAt, null);
  });

  it("clamps a negative failure counter to zero", () => {
    const parsed = parseState({ schema: 1, consecutiveFailures: -4 });
    assert.equal(parsed?.consecutiveFailures, 0);
  });
});

describe("readState / writeState", () => {
  it("round-trips through disk", () => {
    const root = tempRoot();
    const state = activate(null, "stable", record("0.4.3"), new Date("2026-12-02T05:10:00Z"));
    writeState(root, state);
    const back = readState(root);
    assert.deepEqual(back, state);
    assert.match(readFileSync(statePath(root), "utf8"), /"version": "0.4.3"/);
  });

  it("reads a corrupt file as no state instead of throwing", () => {
    const root = tempRoot();
    writeFileSync(statePath(root), "{not json");
    assert.equal(readState(root), null);
  });

  it("reads a missing file as no state", () => {
    assert.equal(readState(tempRoot()), null);
  });
});

describe("activate", () => {
  it("promotes the new version and keeps the old one as previous", () => {
    const first = activate(null, "stable", record("0.4.2"), new Date("2026-12-01T00:00:00Z"));
    const second = activate(first, "stable", record("0.4.3"), new Date("2026-12-02T00:00:00Z"));
    assert.equal(second.active?.version, "0.4.3");
    assert.equal(second.previous?.version, "0.4.2");
    assert.equal(second.consecutiveFailures, 0);
  });

  it("is a no-op when the same version is activated again", () => {
    const first = activate(null, "stable", record("0.4.3"), new Date("2026-12-01T00:00:00Z"));
    const again = activate(first, "stable", record("0.4.3"), new Date("2026-12-02T00:00:00Z"));
    assert.deepEqual(again.active, first.active);
    assert.equal(again.previous, null);
    assert.equal(again.lastCheckAt, "2026-12-02T00:00:00.000Z");
  });

  it("resets the failure counter on success", () => {
    const failed = recordFailure(recordFailure(null, "stable"), "stable");
    assert.equal(failed.consecutiveFailures, 2);
    const activated = activate(failed, "stable", record("0.4.3"));
    assert.equal(activated.consecutiveFailures, 0);
  });

  it("keeps the earlier previous when there was no active version", () => {
    const base = { ...emptyState("stable"), previous: record("0.4.1") };
    const activated = activate(base, "stable", record("0.4.3"));
    assert.equal(activated.previous?.version, "0.4.1");
  });
});

describe("recordFailure / autoCheckSuspended", () => {
  it("starts from an empty state when nothing was ever written", () => {
    const state = recordFailure(null, "stable");
    assert.equal(state.consecutiveFailures, 1);
    assert.equal(state.active, null);
  });

  it(`suspends the automatic check at ${MAX_CONSECUTIVE_FAILURES} consecutive failures`, () => {
    let state = recordFailure(null, "stable");
    assert.equal(autoCheckSuspended(state), false);
    state = recordFailure(state, "stable");
    assert.equal(state.consecutiveFailures, 2);
    assert.equal(autoCheckSuspended(state), true);
  });
});

describe("invalidateActive", () => {
  it("clears active, counts the failure and keeps previous for the next boot", () => {
    const activated = activate(null, "stable", record("0.4.3"));
    const withPrevious = { ...activated, previous: record("0.4.2") };
    const invalid = invalidateActive(withPrevious, "stable");
    assert.equal(invalid.active, null);
    assert.equal(invalid.previous?.version, "0.4.2");
    assert.equal(invalid.consecutiveFailures, 1);
  });
});
