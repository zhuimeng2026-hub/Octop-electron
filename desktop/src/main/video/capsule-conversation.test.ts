import assert from "node:assert/strict";
import test from "node:test";

import { runCapsuleConversation } from "./capsule-conversation";
import type { Draft } from "../../shared/capsule-conversation";

test("draft returns a three-shot simulation without mutating input", () => {
  const input = { op: "draft", brief: "城市通勤短片", aspectRatio: "9:16" as const };
  const reply = runCapsuleConversation(input);
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  assert.equal(reply.simulation, true);
  assert.equal(reply.draft.revision, 1);
  assert.deepEqual(reply.draft.shots.map((shot) => shot.id), ["s1", "s2", "s3"]);
  assert.equal(reply.draft.shots.every((shot) => shot.seconds === 5), true);
});

test("draft gives the three shots distinct storyboard beats", () => {
  const reply = runCapsuleConversation({
    op: "draft",
    brief: "做一个15秒的城市通勤视频。",
    aspectRatio: "9:16",
  });
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  assert.equal(reply.draft.brief, "做一个15秒的城市通勤视频。");
  assert.deepEqual(
    reply.draft.shots.map((shot) => shot.description),
    [
      "开场全景：交代「城市通勤」的时间、地点与氛围，镜头缓慢推近，主体进入画面",
      "中段跟拍：围绕「城市通勤」展开核心过程，用中近景捕捉动作与关键细节",
      "结尾定格：呈现「城市通勤」的结果与落点，镜头拉远收束，留出标题或行动引导",
    ],
  );
  assert.equal(new Set(reply.draft.shots.map((shot) => shot.description)).size, 3);
});

test("long briefs keep bounded distinct shots and still edit cleanly", () => {
  const reply = runCapsuleConversation({
    op: "draft",
    brief: "长".repeat(2000),
    aspectRatio: "16:9",
  });
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  assert.equal(reply.draft.brief.length, 2000);
  assert.equal(new Set(reply.draft.shots.map((shot) => shot.description)).size, 3);
  assert.equal(
    reply.draft.shots.every((shot) => shot.description.length <= 2016),
    true,
  );
  assert.equal(reply.draft.shots[0]?.description.includes("长".repeat(61)), false);
});

test("edit replaces one shot and keeps the previous draft immutable", () => {
  const draftReply = runCapsuleConversation({
    op: "draft",
    brief: "城市通勤短片",
    aspectRatio: "9:16",
  });
  assert.equal(draftReply.ok, true);
  if (!draftReply.ok) return;
  const draft: Draft = draftReply.draft;
  const edited = runCapsuleConversation({
    op: "edit",
    draft,
    expectedRevision: 1,
    sceneId: "s2",
    text: "雨天通勤",
  });
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.equal(edited.draft.revision, 2);
  assert.equal(edited.draft.shots[1]?.description, "雨天通勤");
  assert.equal(draft.revision, 1);
  assert.notEqual(draft.shots[1]?.description, "雨天通勤");
});

test("rejects stale, missing-scene, malformed, and extra-key requests", () => {
  const draftReply = runCapsuleConversation({
    op: "draft",
    brief: "短片",
    aspectRatio: "16:9",
  });
  assert.equal(draftReply.ok, true);
  if (!draftReply.ok) return;

  assert.deepEqual(
    runCapsuleConversation({
      op: "edit",
      draft: draftReply.draft,
      expectedRevision: 0,
      sceneId: "s1",
      text: "改",
    }),
    { ok: false, code: "STALE_REVISION" },
  );
  assert.deepEqual(
    runCapsuleConversation({
      op: "edit",
      draft: draftReply.draft,
      expectedRevision: 1,
      sceneId: "s9",
      text: "改",
    }),
    { ok: false, code: "SCENE_NOT_FOUND" },
  );
  assert.deepEqual(runCapsuleConversation({ op: "draft", brief: "x", aspectRatio: "9:16", extra: true }), {
    ok: false,
    code: "INVALID_INPUT",
  });
  assert.deepEqual(runCapsuleConversation(null), { ok: false, code: "INVALID_INPUT" });
});

test("a maximum-length brief still yields editable shots", () => {
  const reply = runCapsuleConversation({ op: "draft", brief: "x".repeat(2000), aspectRatio: "16:9" });
  assert.ok(reply.ok);
  const edited = runCapsuleConversation({
    op: "edit", draft: reply.draft, expectedRevision: 1, sceneId: "s2", text: "rain",
  });
  assert.ok(edited.ok);
  assert.deepEqual(edited.draft.shots[0], reply.draft.shots[0]);
  assert.deepEqual(edited.draft.shots[2], reply.draft.shots[2]);
});
