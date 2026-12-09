import { describe, it, expect } from "vitest";

import { buildVideoEdit } from "./CapsuleEditDialog";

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
