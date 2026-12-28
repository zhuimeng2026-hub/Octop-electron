import { describe, it, expect } from "vitest";

import {
  buildVideoEdit,
  durationWarnings,
  exclusiveSelection,
  renderRequestId,
} from "./CapsuleEditDialog";

describe("renderRequestId", () => {
  it("runs the same render under the same request, so a retry reuses the version", () => {
    const first = renderRequestId("rev-1", ["b", "a"]);
    expect(renderRequestId("rev-1", ["a", "b"])).toBe(first);
  });

  it("gives a different request to a different revision or a different selection", () => {
    expect(renderRequestId("rev-2", ["a"])).not.toBe(
      renderRequestId("rev-1", ["a"]),
    );
    expect(renderRequestId("rev-1", ["b"])).not.toBe(
      renderRequestId("rev-1", ["a"]),
    );
  });
});

describe("exclusiveSelection", () => {
  const candidates = [
    { id: "voice-1", shotId: "shot_001", kind: "voice", state: "ready" },
    {
      id: "captions-1",
      shotId: "shot_001",
      kind: "voice_captions",
      state: "ready",
    },
    { id: "image-1", shotId: "shot_002", kind: "image_region", state: "ready" },
  ];

  it("drops the other whole-video voice mode of the same shot", () => {
    expect(
      exclusiveSelection(["voice-1"], candidates, "voice_captions", "shot_001"),
    ).toEqual([]);
  });

  it("keeps candidates of other kinds and other shots", () => {
    expect(
      exclusiveSelection(
        ["image-1", "voice-1"],
        candidates,
        "voice_captions",
        "shot_001",
      ),
    ).toEqual(["image-1"]);
  });
});

describe("durationWarnings", () => {
  const lines = [
    { id: "line_1", start_ms: 0, end_ms: 2000, text: "今天也营业。" },
  ];

  it("names a line whose new wording no longer fits its slot", () => {
    const warnings = durationWarnings(lines, {
      line_1: "今天也照常营业，谢谢惠顾，欢迎下次再来。",
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.id).toBe("line_1");
    expect(warnings[0]?.neededMs).toBeGreaterThan(warnings[0]?.slotMs ?? 0);
  });

  it("says nothing when the wording still fits", () => {
    expect(durationWarnings(lines, { line_1: "今天也营业。" })).toEqual([]);
  });
});

describe("buildVideoEdit", () => {
  it("keeps the mode the Agent asked for", () => {
    expect(
      buildVideoEdit({
        shotId: "shot_001",
        prompt: "让橘猫跑起来",
        mode: "image",
      }),
    ).toEqual({
      kind: "video",
      shot_id: "shot_001",
      mode: "image",
      prompt: "让橘猫跑起来",
    });
  });

  it("starts from the confirmed still of that shot", () => {
    expect(
      buildVideoEdit({
        shotId: "shot_001",
        prompt: "让橘猫跑起来",
        mode: "image",
        imagePreviewId: "preview-1",
      }),
    ).toEqual({
      kind: "video",
      shot_id: "shot_001",
      mode: "image",
      prompt: "让橘猫跑起来",
      image_preview_id: "preview-1",
    });
  });

  it("leaves the still out of a text-to-video request", () => {
    const edit = buildVideoEdit({
      shotId: "shot_001",
      prompt: "让橘猫跑起来",
      mode: "text",
      imagePreviewId: "preview-1",
    });
    expect(edit).not.toHaveProperty("image_preview_id");
  });
});
