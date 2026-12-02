import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeRenderGoneReason, RENDER_GONE_REASONS } from "./crash-watch";

describe("render-process-gone reasons", () => {
  it("describes every reason Electron can report", () => {
    for (const reason of Object.keys(RENDER_GONE_REASONS)) {
      const described = describeRenderGoneReason(reason);
      assert.notEqual(described, "", `reason ${reason} has no description`);
      assert.ok(!described.includes("unknown"), `reason ${reason} fell through to unknown`);
    }
  });

  it("keeps the raw reason visible for an unknown one", () => {
    const described = describeRenderGoneReason("something-new");
    assert.match(described, /something-new/);
  });

  it("names the common Windows failures", () => {
    assert.match(describeRenderGoneReason("crashed"), /crash/i);
    assert.match(describeRenderGoneReason("oom"), /memory/i);
    assert.match(describeRenderGoneReason("killed"), /kill/i);
  });
});
