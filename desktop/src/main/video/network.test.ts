import assert from "node:assert/strict";
import test from "node:test";
import { orderedComponentIPs } from "./network";

test("orderedComponentIPs puts healthy nodes first and keeps failures as fallback", () => {
  const ordered = orderedComponentIPs(["1.1.1.1", "2.2.2.2", "3.3.3.3"], new Map([
    ["1.1.1.1", { ip: "1.1.1.1", latencyMs: 80, error: "HTTP 301" }],
    ["2.2.2.2", { ip: "2.2.2.2", latencyMs: 40 }],
    ["3.3.3.3", { ip: "3.3.3.3", latencyMs: 10 }],
  ]));
  assert.deepEqual(ordered, ["3.3.3.3", "2.2.2.2", "1.1.1.1"]);
});
