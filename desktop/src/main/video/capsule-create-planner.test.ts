import assert from "node:assert/strict";
import test from "node:test";

import type { CapsuleLibraryContext, Draft } from "../../shared/capsule-conversation";
import { creationMessages, parseCreationPlan, parseCreationPlanDetailed } from "./capsule-create-planner";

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
    { id: "s1", seconds: 3, description: "清晨天际线" },
    { id: "s2", seconds: 3, description: "地铁进站" },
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
    { id: "s1", seconds: 3, description: "one" },
    { id: "s2", seconds: 6, description: "edited" },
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
