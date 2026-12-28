import { describe, expect, it } from "vitest";
import {
  isCapsuleConversationDraft,
  isCapsuleLibraryContext,
} from "./validation";

const context = {
  product: {
    id: "p1",
    name: "通勤双肩包",
    model: "C-01",
    sellingPoints: ["轻量"],
  },
  assets: [{ id: "a1", mediaType: "image/jpeg", usage: "正面" }],
};

describe("capsule library context validation", () => {
  it("accepts the context shape returned by capsuleDraft", () => {
    expect(isCapsuleLibraryContext(context)).toBe(true);
    expect(
      isCapsuleLibraryContext({
        product: { id: "p1", name: "商品" },
        assets: [{ id: "a1", mediaType: "image/png", tags: ["front"] }],
      }),
    ).toBe(true);
  });

  it("rejects unexpected keys, empty assets and more than 200 assets", () => {
    expect(isCapsuleLibraryContext({ ...context, extra: true })).toBe(false);
    expect(
      isCapsuleLibraryContext({
        product: { id: "p1", name: "商品", path: "/tmp/a.jpg" },
        assets: [{ id: "a1", mediaType: "image/png" }],
      }),
    ).toBe(false);
    expect(
      isCapsuleLibraryContext({
        product: { id: "p1", name: "商品" },
        assets: [{ id: "a1", mediaType: "image/png", localPath: "/tmp/a.jpg" }],
      }),
    ).toBe(false);
    expect(
      isCapsuleLibraryContext({
        product: { id: "p1", name: "商品" },
        assets: [],
      }),
    ).toBe(false);
    expect(
      isCapsuleLibraryContext({
        product: { id: "p1", name: "商品" },
        assets: Array.from({ length: 201 }, (_, index) => ({
          id: `a${index}`,
          mediaType: "image/png",
        })),
      }),
    ).toBe(false);
  });

  it("accepts a library draft whose first shot description reaches the 2000-char cap", () => {
    const shots = [
      { id: "s1", seconds: 5, description: "摘".repeat(2000) },
      { id: "s2", seconds: 5, description: "镜头 2" },
      { id: "s3", seconds: 5, description: "镜头 3" },
    ];
    expect(
      isCapsuleConversationDraft({
        revision: 1,
        brief: "brief",
        aspectRatio: "9:16",
        shots,
      }),
    ).toBe(true);
  });
});
