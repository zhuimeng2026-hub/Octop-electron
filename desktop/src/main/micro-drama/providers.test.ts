import assert from "node:assert/strict";
import { test } from "node:test";

import { DramaError } from "./contract";
import { adapterFor, checkAspectRatio, hashScene } from "./providers";
import type { SceneRenderInput } from "./providers";
import { DUAL_12S_SAMPLE } from "./fixture";

const scene = DUAL_12S_SAMPLE.scenes[0]!;
const input: SceneRenderInput = {
  projectId: "prj_demo_001",
  episodeId: "ep_001",
  scene,
  revision: 1,
  voices: { c1: "voice_a", c2: "voice_b" },
  width: 1080,
  height: 1920,
};

test("aspect ratio check accepts 1080x1920 for 9:16", () => {
  assert.doesNotThrow(() => checkAspectRatio({ width: 1080, height: 1920, aspectRatio: "9:16" }));
});

test("aspect ratio check rejects a mismatched first frame", () => {
  assert.throws(
    () => checkAspectRatio({ width: 1920, height: 1080, aspectRatio: "9:16" }),
    (e) => e instanceof DramaError && e.code === "INVALID_CONTRACT",
  );
});

test("unknown provider resolves to ADAPTER_UNAVAILABLE (no live billing)", () => {
  assert.throws(
    () => adapterFor("minimax-live"),
    (e) => e instanceof DramaError && e.code === "ADAPTER_UNAVAILABLE",
  );
});

test("fake adapters produce deterministic output ids and hash identically", () => {
  const mm = adapterFor("minimax");
  const caps = adapterFor("capsule");
  assert.equal(hashScene(input), hashScene(input));
  // Same inputs -> same output id for the same provider.
  return mm.imageToVideo(input).then((a) =>
    mm.imageToVideo(input).then((b) => {
      assert.equal(a.output_id, b.output_id);
      return caps.handoff(input).then((h) => {
        assert.equal(h.composite, true);
        assert.ok(h.storyboardRef.startsWith("sb_"));
      });
    }),
  );
});

test("multi-voice dubbing emits one ordered track with supplier task id per character", async () => {
  const dub = await adapterFor("minimax").dub(input);
  assert.equal(dub.tracks.length, 2);
  assert.deepEqual(dub.tracks.map((t) => [t.character_id, t.voice_id]), [
    ["c1", "voice_a"],
    ["c2", "voice_b"],
  ]);
  assert.ok(dub.tracks.every((t) => t.supplier_task_id?.startsWith("tts_")));
});

test("live mode without an authorized relay returns ADAPTER_UNAVAILABLE (no live billing)", () => {
  assert.throws(
    () => adapterFor("minimax", { mode: "live" }),
    (e) => e instanceof DramaError && e.code === "ADAPTER_UNAVAILABLE",
  );
});
