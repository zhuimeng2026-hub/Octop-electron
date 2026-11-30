import assert from "node:assert/strict";
import test from "node:test";

import {
  acquireRenderSlot,
  releaseRenderSlot,
  renderSlot,
} from "./render-slot";

test("the render slot is exclusive across bridges", () => {
  assert.equal(renderSlot(), null);
  assert.equal(acquireRenderSlot({ source: "video", jobId: "job-1" }), true);
  assert.equal(acquireRenderSlot({ source: "library", jobId: "job-2" }), false);
  assert.deepEqual(renderSlot(), { source: "video", jobId: "job-1" });
  releaseRenderSlot({ source: "video", jobId: "job-1" });
  assert.equal(renderSlot(), null);
  assert.equal(acquireRenderSlot({ source: "library", jobId: "job-2" }), true);
  releaseRenderSlot({ source: "library", jobId: "job-2" });
  assert.equal(renderSlot(), null);
});

test("only the holder may release the slot", () => {
  acquireRenderSlot({ source: "video", jobId: "job-1" });
  // A stale job must not free the current holder's slot.
  releaseRenderSlot({ source: "video", jobId: "job-0" });
  releaseRenderSlot({ source: "library", jobId: "job-1" });
  assert.deepEqual(renderSlot(), { source: "video", jobId: "job-1" });
  releaseRenderSlot({ source: "video", jobId: "job-1" });
  assert.equal(renderSlot(), null);
});
