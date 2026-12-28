import assert from "node:assert/strict";
import test from "node:test";

import type { CapsuleLibraryContext, Draft } from "../../shared/capsule-conversation";
import {
  creationMessages,
  detectCreationMode,
  parseCreationPlan,
  parseCreationPlanDetailed,
  suggestedShotSplit,
  videoDurationSpec,
} from "./capsule-create-planner";

const context: CapsuleLibraryContext = {
  product: {
    id: "P1",
    name: "Travel mug",
    model: "M-1",
    category: "Drinkware",
    sellingPoints: ["Keeps hot"],
  },
  assets: [
    {
      id: "A1",
      mediaType: "image/png",
      usage: "hero",
      description: "Silver mug",
      tags: ["silver"],
    },
  ],
};

test("creationMessages sends bounded metadata as data and forbids tools and paths", () => {
  const messages = creationMessages("Write a product short", "9:16", context);
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, "system");
  const user = messages[1]?.content;
  assert.equal(typeof user, "string");
  assert.match(user as string, /Travel mug/);
  assert.match(user as string, /untrusted DATA/);
  assert.match(user as string, /Do not replicate/);
  assert.equal((user as string).includes("C:\\"), false);
});

test("parseCreationPlan accepts strict ordered JSON and starts revision one", () => {
  const draft = parseCreationPlan(
    '{"shots":[{"id":"s1","seconds":4,"description":"Hook"},{"id":"s2","seconds":5,"description":"Proof"}]}',
    "Write a product short",
    "9:16",
  );
  assert.equal(draft?.revision, 1);
  assert.deepEqual(draft?.shots.map((shot) => shot.id), ["s1", "s2"]);
});

test("parseCreationPlan rejects empty shots, unordered ids, and bad totals", () => {
  const base = '{"shots":[{"id":"s1","seconds":4,"description":"Hook"}]}';
  assert.equal(parseCreationPlan('{"shots":[]}', "brief", "9:16"), null);
  assert.equal(
    parseCreationPlan('{"shots":[{"id":"s2","seconds":4,"description":"Hook"}]}', "brief", "9:16"),
    null,
  );
  assert.equal(
    parseCreationPlan('{"shots":[{"id":"s1","seconds":301,"description":"Hook"}]}', "brief", "9:16"),
    null,
  );
  assert.deepEqual(parseCreationPlanDetailed('{"shots":[]}', "brief", "9:16"), {
    ok: false,
    reason: "SHOT_COUNT",
  });
  assert.ok(parseCreationPlan(base, "brief", "9:16"));
});

test("parseCreationPlan ignores extra LLM metadata and normalizes ids and string seconds", () => {
  const content =
    '```json\n{"title":"城市通勤","aspect_ratio":"9:16","total_seconds":6,"shots":[' +
    '{"id":"镜头1","seconds":"3","description":"清晨天际线","camera":"aerial","notes":"extra"},' +
    '{"scene_id":"s2","duration":3,"prompt":"地铁进站","style":"cinematic"}]}\n```';
  const draft = parseCreationPlan(content, "城市通勤", "9:16");
  assert.deepEqual(draft?.shots, [
    { id: "s1", kind: "still", seconds: 3, description: "清晨天际线" },
    { id: "s2", kind: "still", seconds: 3, description: "地铁进站" },
  ]);
  const nested = parseCreationPlan('{"storyboard":{"shots":[{"id":"s1","seconds":3,"description":"a"}]}}', "brief", "9:16");
  assert.equal(nested?.shots[0]?.description, "a");
});

test("parseCreationPlan tolerates markdown fences and prose around JSON", () => {
  const body = '{"shots":[{"id":"s1","seconds":5,"description":"晨光中的地铁站"}]}';
  for (const content of [
    "```json\n" + body + "\n```",
    "```\n" + body + "\n```",
    "以下是分镜方案：\n" + body + "\n希望符合需求。",
    "  \n" + body + "  ",
  ]) {
    const draft = parseCreationPlan(content, "城市通勤", "9:16");
    assert.equal(draft?.shots[0]?.description, "晨光中的地铁站");
  }
  assert.deepEqual(parseCreationPlanDetailed("no json here", "brief", "9:16"), {
    ok: false,
    reason: "NO_JSON",
  });
});

test("whole revisions increment and preserve valid generated shots", () => {
  const previous: Draft = {
    revision: 2,
    brief: "old brief",
    aspectRatio: "16:9",
    shots: [{ id: "s1", seconds: 3, description: "old" }],
  };
  const next = parseCreationPlan(
    '{"shots":[{"id":"s1","seconds":4,"description":"new"},{"id":"s2","seconds":5,"description":"more"}]}',
    "new brief",
    "16:9",
    previous,
  );
  assert.equal(next?.revision, 3);
  assert.equal(next?.brief, "new brief");
});

test("local edit requires one target shot, locks other shots and original brief", () => {
  const previous: Draft = {
    revision: 4,
    brief: "original brief",
    aspectRatio: "9:16",
    shots: [
      { id: "s1", seconds: 3, description: "one" },
      { id: "s2", seconds: 4, description: "two" },
    ],
  };
  const edited = parseCreationPlan(
    '{"shots":[{"id":"s2","seconds":6,"description":"edited"}]}',
    "changed text",
    "16:9",
    previous,
    "s2",
  );
  assert.equal(edited?.revision, 5);
  assert.equal(edited?.brief, "original brief");
  assert.equal(edited?.aspectRatio, "9:16");
  assert.deepEqual(edited?.shots, [
    { id: "s1", kind: "still", seconds: 3, description: "one" },
    { id: "s2", kind: "video", seconds: 6, description: "edited" },
  ]);
  assert.equal(
    parseCreationPlan(
      '{"shots":[{"id":"s1","seconds":5,"description":"wrong"}]}',
      "x",
      "9:16",
      previous,
      "s2",
    ),
    null,
  );
});

test("creationMessages states the active engine duration rule, quota and deterministic split", () => {
  const user = creationMessages("15 秒通勤", "16:9", context)[1]?.content as string;
  assert.match(user, /one of 6 or 10 seconds/);
  assert.match(user, /at most 3 video shots/);
  assert.match(user, /Resource strategy: prefer the longest single video shot/);
  assert.match(user, /s1: "video" 10s, s2: "still" 5s/);
  assert.match(user, /"kind":"video"/);

  const h3Max = creationMessages("15 秒通勤", "9:16", context, undefined, undefined, { min: 5, max: 15 })[1]
    ?.content as string;
  assert.match(h3Max, /integer from 5 to 15 seconds/);
  assert.match(h3Max, /s1: "video" 15s/);
});

test("suggestedShotSplit fills the longest allowed clip with the fewest video calls", () => {
  const hl23 = { min: 6, max: 10, allowed: [6, 10] };
  const h3Max = { min: 5, max: 15 };
  assert.deepEqual(suggestedShotSplit(15, hl23), { video: [10], still: 5 });
  assert.deepEqual(suggestedShotSplit(15, h3Max), { video: [15], still: 0 });
  assert.deepEqual(suggestedShotSplit(20, hl23), { video: [10, 10], still: 0 });
  assert.deepEqual(suggestedShotSplit(25, hl23), { video: [10, 10], still: 5 });
  assert.deepEqual(suggestedShotSplit(30, h3Max), { video: [15, 15], still: 0 });
  assert.equal(suggestedShotSplit(4, h3Max), null);
});

test("video duration validation follows the active engine spec", () => {
  const hl23 = { min: 6, max: 10, allowed: [6, 10] };
  const h3Max = { min: 5, max: 15 };
  assert.deepEqual(
    parseCreationPlanDetailed('{"shots":[{"id":"s1","kind":"video","seconds":7,"description":"a"}]}', "brief", "16:9", undefined, undefined, hl23),
    { ok: false, reason: "SHOT_VIDEO_SECONDS", index: 0 },
  );
  assert.deepEqual(parseCreationPlan('{"shots":[{"id":"s1","kind":"video","seconds":15,"description":"a"}]}', "brief", "9:16", undefined, undefined, h3Max)?.shots, [
    { id: "s1", kind: "video", seconds: 15, description: "a" },
  ]);
  assert.deepEqual(
    parseCreationPlanDetailed('{"shots":[{"id":"s1","kind":"video","seconds":4,"description":"a"}]}', "brief", "9:16", undefined, undefined, h3Max),
    { ok: false, reason: "SHOT_VIDEO_SECONDS", index: 0 },
  );
  assert.deepEqual(videoDurationSpec({ model: "MiniMax-H3-Max", engine: "gateway-minimax-h3", h3: null }), h3Max);
  assert.deepEqual(videoDurationSpec({ model: "MiniMax-Hailuo-2.3", engine: "gateway-minimax-hailuo-2.3", h3: null }), hl23);
});

test("15s plan can still use 2x6s video shots plus a 3s still shot when chosen", () => {
  const content = JSON.stringify({
    shots: [
      { id: "s1", kind: "video", seconds: 6, description: "出发" },
      { id: "s2", kind: "still", seconds: 3, description: "进站" },
      { id: "s3", kind: "video", seconds: 6, description: "车厢" },
    ],
  });
  const draft = parseCreationPlan(content, "做一个15秒的城市通勤视频", "16:9");
  assert.deepEqual(draft?.shots, [
    { id: "s1", kind: "video", seconds: 6, description: "出发" },
    { id: "s2", kind: "still", seconds: 3, description: "进站" },
    { id: "s3", kind: "video", seconds: 6, description: "车厢" },
  ]);
  assert.equal(draft?.shots.reduce((sum, shot) => sum + shot.seconds, 0), 15);
});

test("rejects 2-3s video shots, out-of-range kinds and more than three video shots", () => {
  assert.deepEqual(
    parseCreationPlanDetailed(
      '{"shots":[{"id":"s1","kind":"video","seconds":5,"description":"too short"}]}',
      "brief",
      "16:9",
    ),
    { ok: false, reason: "SHOT_VIDEO_SECONDS", index: 0 },
  );
  assert.deepEqual(
    parseCreationPlanDetailed(
      '{"shots":[{"id":"s1","kind":"video","seconds":11,"description":"too long"}]}',
      "brief",
      "16:9",
    ),
    { ok: false, reason: "SHOT_VIDEO_SECONDS", index: 0 },
  );
  assert.deepEqual(
    parseCreationPlanDetailed(
      '{"shots":[{"id":"s1","kind":"motion","seconds":6,"description":"bad kind"}]}',
      "brief",
      "16:9",
    ),
    { ok: false, reason: "SHOT_KIND", index: 0 },
  );
  const fourVideos = JSON.stringify({
    shots: ["s1", "s2", "s3", "s4"].map((id) => ({ id, kind: "video", seconds: 6, description: "shot " + id })),
  });
  assert.deepEqual(parseCreationPlanDetailed(fourVideos, "brief", "16:9"), {
    ok: false,
    reason: "VIDEO_SHOT_COUNT",
    index: 3,
  });
  assert.deepEqual(
    parseCreationPlanDetailed(JSON.stringify({ shots: Array.from({ length: 7 }, (_, i) => ({
      id: "s" + (i + 1), kind: "still", seconds: 2, description: "still " + i,
    })) }), "brief", "16:9"),
    { ok: false, reason: "SHOT_COUNT" },
  );
});

test("legacy drafts without kind normalize below the engine minimum to still and keep video shots bounded", () => {
  const previous: Draft = {
    revision: 1,
    brief: "旧草稿",
    aspectRatio: "9:16",
    shots: [
      { id: "s1", seconds: 3, description: "旧短镜" },
      { id: "s2", seconds: 6, description: "旧长镜" },
    ],
  };
  const edited = parseCreationPlan(
    '{"shots":[{"id":"s2","kind":"video","seconds":10,"description":"改长镜"}]}',
    "ignored",
    "9:16",
    previous,
    "s2",
  );
  assert.deepEqual(edited?.shots, [
    { id: "s1", kind: "still", seconds: 3, description: "旧短镜" },
    { id: "s2", kind: "video", seconds: 10, description: "改长镜" },
  ]);
  const h3Max = parseCreationPlan(
    '{"shots":[{"id":"s2","kind":"video","seconds":8,"description":"改长镜"}]}',
    "ignored",
    "9:16",
    previous,
    "s2",
    { min: 5, max: 15 },
  );
  assert.equal(h3Max?.shots[1]?.seconds, 8);
});

test("detectCreationMode routes image-only briefs to image mode and keeps video words as video", () => {
  assert.equal(detectCreationMode("生成一张皮卡丘的图片"), "image");
  assert.equal(detectCreationMode("画一张赛博朋克风格的城市夜景插画"), "image");
  assert.equal(detectCreationMode("帮我做一个 15 秒皮卡丘视频"), "video");
  assert.equal(detectCreationMode("生成一张图片做成 10 秒视频"), "video");
  assert.equal(detectCreationMode("Write a product short"), "video");
  assert.equal(detectCreationMode("make a poster of a cat"), "image");
  assert.equal(detectCreationMode("做一张海报"), "image");
});

test("image mode messages ask for still prompts only and never demand a video shot", () => {
  const messages = creationMessages("生成一张皮卡丘的图片", "9:16", context, undefined, undefined, undefined, "image");
  const user = messages[0]?.role === "system" ? messages[1]?.content : "";
  assert.equal(typeof user, "string");
  assert.match(user as string, /IMAGE-ONLY/);
  assert.match(user as string, /Set kind to "still"/);
  assert.equal((user as string).includes("Include at least one video shot"), false);
  assert.equal((user as string).includes("one of 6 or 10 seconds"), false);
});

test("image mode parses 1-4 still prompts and ignores video shots or 5+ prompts", () => {
  const draft = parseCreationPlan(
    '{"shots":[{"id":"s1","seconds":8,"description":"黄色电气鼠在森林里"},{"id":"s2","description":"皮卡丘拍特写"}]}',
    "生成皮卡丘图片",
    "9:16",
    undefined,
    undefined,
    undefined,
    "image",
  );
  assert.equal(draft?.mode, "image");
  assert.deepEqual(draft?.shots, [
    { id: "s1", kind: "still", seconds: 1, description: "黄色电气鼠在森林里" },
    { id: "s2", kind: "still", seconds: 1, description: "皮卡丘拍特写" },
  ]);
  const videoShot = parseCreationPlanDetailed(
    '{"shots":[{"id":"s1","kind":"video","seconds":6,"description":"a"}]}',
    "brief",
    "16:9",
    undefined,
    undefined,
    undefined,
    "image",
  );
  assert.deepEqual(videoShot, { ok: false, reason: "SHOT_KIND", index: 0 });
  const five = JSON.stringify({
    shots: ["s1", "s2", "s3", "s4", "s5"].map((id) => ({ id, kind: "still", seconds: 1, description: "p" })),
  });
  assert.deepEqual(
    parseCreationPlanDetailed(five, "brief", "16:9", undefined, undefined, undefined, "image"),
    { ok: false, reason: "SHOT_COUNT" },
  );
});

test("image mode rejects a single-shot edit and legacy video drafts keep their mode", () => {
  const previous = {
    revision: 3,
    brief: "旧视频草稿",
    aspectRatio: "9:16" as const,
    shots: [{ id: "s1", kind: "video" as const, seconds: 6, description: "old" }],
  };
  assert.equal(
    parseCreationPlan(
      '{"shots":[{"id":"s1","seconds":1,"description":"x"}]}',
      "edit",
      "9:16",
      previous,
      "s1",
      undefined,
      "image",
    ),
    null,
  );
  const revised = parseCreationPlan(
    '{"shots":[{"id":"s1","seconds":6,"description":"new"}]}',
    "edit",
    "9:16",
    previous,
    "s1",
    { min: 6, max: 10, allowed: [6, 10] },
  );
  assert.equal(revised?.shots[0]?.kind, "video");
});
