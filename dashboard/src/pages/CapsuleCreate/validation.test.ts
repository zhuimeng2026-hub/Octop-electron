import { describe, expect, it } from "vitest";
import {
  isCreationDraft,
  isCreationSelection,
  isValidCreateCredits,
  isValidCreateText,
  parseBillingInfo,
  parseExportReply,
  parseListReply,
  parseProjectReply,
  parseQuoteReply,
  parseReadReply,
} from "./validation";

function makeDraft(shots: Array<{ id: string; seconds: number }>) {
  return {
    revision: 1,
    brief: "城市通勤短片",
    aspectRatio: "9:16",
    shots: shots.map((shot) => ({
      id: shot.id,
      seconds: shot.seconds,
      description: "镜头 " + shot.id,
    })),
  };
}

const billing = {
  taskId: "task-1",
  callId: "call-1",
  status: "payment_required",
  quote: {
    control: "budget",
    status: "ok",
    quoteId: "quote-1",
    model: "model-a",
    effectiveMaxTokens: 4096,
    pricingVersion: 1,
    quotaPerCredit: 100,
    estimatedQuota: 10,
    estimatedCredits: "0.1",
    availableQuota: 1000,
    availableCredits: "10",
    walletCredits: "10",
    appLimitRemainingCredits: "10",
    heldCredits: "0",
    shortfallQuota: null,
    shortfallCredits: null,
    shortfallScope: null,
    sufficient: true,
    asOf: null,
    submittable: true,
  },
};

const project = {
  id: "0c5f9a1e-2a7e-4f5e-9d3f-1d2e3f4a5b6c",
  turns: [
    {
      text: "城市通勤短片",
      draft: makeDraft([
        { id: "s1", seconds: 5 },
        { id: "s2", seconds: 5 },
      ]),
      billing,
    },
  ],
  selection: { productId: "p1", assetIds: ["a1", "a2"], mainImageId: "a1" },
  jobs: [{ id: "job-1", revision: 1, status: "completed" }],
};

describe("capsule create validation", () => {
  it("accepts 1..30 shots up to 300 seconds and rejects malformed drafts", () => {
    expect(isCreationDraft(makeDraft([{ id: "s1", seconds: 5 }]))).toBe(true);
    expect(isCreationDraft(makeDraft([{ id: "s1", seconds: 300 }]))).toBe(true);
    expect(isCreationDraft(makeDraft([]))).toBe(false);
    expect(
      isCreationDraft(
        makeDraft(
          Array.from({ length: 31 }, (_, i) => ({
            id: "s" + (i + 1),
            seconds: 1,
          })),
        ),
      ),
    ).toBe(false);
    expect(
      isCreationDraft(
        makeDraft([
          { id: "s1", seconds: 200 },
          { id: "s2", seconds: 101 },
        ]),
      ),
    ).toBe(false);
    expect(
      isCreationDraft(
        makeDraft([
          { id: "s1", seconds: 5 },
          { id: "s1", seconds: 5 },
        ]),
      ),
    ).toBe(false);
    expect(
      isCreationDraft({
        ...makeDraft([{ id: "s1", seconds: 5 }]),
        aspectRatio: "1:1",
      }),
    ).toBe(false);
  });

  it("accepts image-mode drafts and rejects malformed image mode replies", () => {
    const imageDraft = {
      revision: 1,
      brief: "生成一张皮卡丘的图片",
      aspectRatio: "9:16",
      mode: "image",
      shots: [
        { id: "s1", kind: "still", seconds: 1, description: "黄色电气鼠" },
        { id: "s2", kind: "still", seconds: 1, description: "特写" },
      ],
    };
    expect(isCreationDraft(imageDraft)).toBe(true);
    expect(isCreationDraft({ ...imageDraft, mode: "photo" })).toBe(false);
    expect(
      isCreationDraft({
        ...imageDraft,
        shots: [{ id: "s1", kind: "video", seconds: 1, description: "x" }],
      }),
    ).toBe(false);
    expect(
      isCreationDraft({
        ...imageDraft,
        shots: [{ id: "s1", kind: "still", seconds: 6, description: "x" }],
      }),
    ).toBe(false);
    expect(
      isCreationDraft({
        ...imageDraft,
        shots: ["s1", "s2", "s3", "s4", "s5"].map((id) => ({
          id,
          kind: "still",
          seconds: 1,
          description: "x",
        })),
      }),
    ).toBe(false);
  });

  it("keeps only well-formed image preview URLs on completed jobs", () => {
    const token = "a".repeat(64);
    const good = parseProjectReply({
      ok: true,
      project: {
        id: "p1",
        turns: [
          {
            text: "生成一张皮卡丘的图片",
            draft: {
              revision: 1,
              brief: "生成一张皮卡丘的图片",
              aspectRatio: "9:16",
              mode: "image",
              shots: [
                { id: "s1", kind: "still", seconds: 1, description: "皮卡丘" },
              ],
            },
          },
        ],
        jobs: [
          {
            id: "j1",
            revision: 1,
            status: "completed",
            imageUrls: [`octop://app/video/creation-image/${token}`],
          },
        ],
      },
    });
    expect(good?.ok && good.project.jobs[0]?.imageUrls).toEqual([
      `octop://app/video/creation-image/${token}`,
    ]);
    const bad = parseProjectReply({
      ok: true,
      project: {
        id: "p1",
        turns: [],
        jobs: [
          {
            id: "j2",
            revision: 1,
            status: "completed",
            imageUrls: ["file:///C:/secret.png"],
          },
        ],
      },
    });
    expect(bad?.ok && bad.project.jobs[0]?.imageUrls).toBeUndefined();
  });

  it("validates optional shot kind on real storyboards", () => {
    const withKind = (kind: unknown) => ({
      ...makeDraft([{ id: "s1", seconds: 10 }]),
      shots: [{ id: "s1", seconds: 10, description: "镜头 s1", kind }],
    });
    expect(isCreationDraft(withKind("video"))).toBe(true);
    expect(isCreationDraft(withKind("still"))).toBe(true);
    expect(isCreationDraft(withKind(undefined))).toBe(true);
    expect(isCreationDraft(withKind("image_to_video"))).toBe(false);
    expect(isCreationDraft(withKind("static"))).toBe(false);
  });

  it("validates product selection bounds and main image membership", () => {
    expect(
      isCreationSelection({
        productId: "p1",
        assetIds: ["a1", "a2"],
        mainImageId: "a1",
      }),
    ).toBe(true);
    expect(
      isCreationSelection({
        productId: "p1",
        assetIds: ["a1"],
        mainImageId: "a2",
      }),
    ).toBe(false);
    expect(
      isCreationSelection({
        productId: "p1",
        assetIds: ["a1", "a1"],
        mainImageId: "a1",
      }),
    ).toBe(false);
    expect(
      isCreationSelection({ productId: "p1", assetIds: [], mainImageId: "a1" }),
    ).toBe(false);
    expect(
      isCreationSelection({
        productId: "p1",
        assetIds: Array.from({ length: 201 }, (_, i) => "a" + i),
        mainImageId: "a0",
      }),
    ).toBe(false);
    expect(
      isCreationSelection({
        productId: "p1",
        assetIds: ["a1"],
        mainImageId: "a1",
        extra: true,
      }),
    ).toBe(false);
  });

  it("validates briefs and positive decimal credit ceilings", () => {
    expect(isValidCreateText(" 城市通勤短片 ")).toBe(true);
    expect(isValidCreateText("   ")).toBe(false);
    expect(isValidCreateText("a".repeat(4001))).toBe(false);
    for (const value of ["5", "5.5", "0.000001", "9999999999999999.123456"]) {
      expect(isValidCreateCredits(value)).toBe(true);
    }
    for (const value of ["", "0", "0.0", "-1", "01", "5.1234567", "1e3"]) {
      expect(isValidCreateCredits(value)).toBe(false);
    }
  });

  it("parses quote replies and keeps the billing quote submittable flag", () => {
    const ok = parseQuoteReply({
      ok: true,
      projectId: "p-uuid",
      billing,
      expiresAt: 123456,
    });
    expect(ok).toEqual({
      ok: true,
      projectId: "p-uuid",
      billing: expect.objectContaining({
        taskId: "task-1",
        callId: "call-1",
        status: "payment_required",
        quote: expect.objectContaining({
          quoteId: "quote-1",
          submittable: true,
        }),
      }),
      expiresAt: 123456,
    });
    expect(
      parseQuoteReply({ ok: true, projectId: "p-uuid", billing }),
    ).toBeNull();
    expect(parseQuoteReply({ ok: false, code: "QUOTE_UNAVAILABLE" })).toEqual({
      ok: false,
      code: "QUOTE_UNAVAILABLE",
    });
  });

  it("parses project snapshots for read/confirm/produce replies", () => {
    const read = parseReadReply({ ok: true, project });
    expect(read?.ok).toBe(true);
    if (read?.ok) expect(read.project.turns[0]?.draft.revision).toBe(1);
    expect(
      parseReadReply({
        ok: true,
        project: {
          ...project,
          jobs: [{ id: "j", revision: 1, status: "bogus" }],
        },
      }),
    ).toBeNull();
    const failed = parseProjectReply({
      ok: false,
      code: "RECONCILE_REQUIRED",
      project,
    });
    expect(failed).toEqual({
      ok: false,
      code: "RECONCILE_REQUIRED",
      project: expect.any(Object),
    });
    expect(parseProjectReply({ ok: true })).toBeNull();
  });

  it("parses list and export replies safely", () => {
    expect(parseListReply({ ok: true, projects: ["a", "b"] })).toEqual({
      ok: true,
      projects: ["a", "b"],
    });
    expect(parseListReply({ ok: true, projects: [1] })).toBeNull();
    expect(parseExportReply({ ok: true })).toEqual({ ok: true });
    expect(parseExportReply({ ok: false, code: "EXPORT_CANCELLED" })).toEqual({
      ok: false,
      code: "EXPORT_CANCELLED",
    });
    expect(parseExportReply("nope")).toBeNull();
    expect(parseBillingInfo({ status: "settled" })).toEqual({
      taskId: null,
      callId: null,
      status: "settled",
    });
    expect(parseBillingInfo({})).toBeNull();
  });
});
