import assert from "node:assert/strict";
import test from "node:test";

import type { CapsuleLibraryContext, Draft } from "../../shared/capsule-conversation";
import { creationMessages, parseCreationPlan } from "./capsule-create-planner";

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

test("parseCreationPlan rejects unknown fields, duplicate or unordered ids, and bad totals", () => {
  const base = '{"shots":[{"id":"s1","seconds":4,"description":"Hook"}]}';
  assert.equal(parseCreationPlan('{"shots":[]}', "brief", "9:16"), null);
  assert.equal(
    parseCreationPlan('{"shots":[{"id":"s1","seconds":4,"description":"Hook","extra":1}]}', "brief", "9:16"),
    null,
  );
  assert.equal(
    parseCreationPlan('{"shots":[{"id":"s2","seconds":4,"description":"Hook"}]}', "brief", "9:16"),
    null,
  );
  assert.equal(
    parseCreationPlan('{"shots":[{"id":"s1","seconds":301,"description":"Hook"}]}', "brief", "9:16"),
    null,
  );
  assert.ok(parseCreationPlan(base, "brief", "9:16"));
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
