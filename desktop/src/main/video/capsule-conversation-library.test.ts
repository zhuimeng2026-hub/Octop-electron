import assert from "node:assert/strict";
import test from "node:test";

import { runCapsuleConversationLibrary } from "./capsule-conversation-library";
import type { LocalLibraryStore } from "../library/store";

function storeFixture() {
  const product = {
    id: "P1",
    name: "雨伞",
    model: "U-1",
    category: "户外",
    sellingPoints: ["防风"],
    assetCount: 1,
    createdAt: 1,
  };
  const asset = {
    id: "L1",
    filename: "umbrella.png",
    mediaType: "image/png",
    bytes: 10,
    sha256: "hash",
    storedName: "private-secret.png",
    productId: "P1",
    usage: "主图",
    description: "黑色雨伞",
    tags: ["黑色"],
    createdAt: 1,
  };
  const store = {
    listProducts: async () => [product],
    productAssets: async (id: string) => (id === "P1" ? [asset] : []),
    pathFor: async (id: string) => {
      if (id !== "L1") throw new Error("missing");
      return { path: "C:/private/umbrella.png", asset };
    },
  } as unknown as LocalLibraryStore;
  return store;
}

test("uses real product metadata while keeping the response path-free", async () => {
  const reply = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "draft", brief: "通勤短片", aspectRatio: "9:16" },
    productId: "P1",
    assetIds: ["L1"],
  });
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  assert.equal(reply.simulation, true);
  assert.equal(reply.context.product.name, "雨伞");
  assert.match(reply.draft.shots[0]?.description ?? "", /防风/);
  assert.match(reply.draft.shots[0]?.description ?? "", /黑色雨伞/);
  assert.equal(JSON.stringify(reply).includes("private-secret"), false);
  assert.equal(JSON.stringify(reply).includes("C:/private"), false);
});

test("rejects missing or unrelated assets before planning", async () => {
  const missing = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "draft", brief: "短片", aspectRatio: "16:9" },
    productId: "P1",
    assetIds: ["L9"],
  });
  assert.deepEqual(missing, { ok: false, code: "ASSET_NOT_OWNED" });

  const unrelated = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "draft", brief: "短片", aspectRatio: "16:9" },
    productId: "P9",
    assetIds: ["L1"],
  });
  assert.deepEqual(unrelated, { ok: false, code: "PRODUCT_NOT_FOUND" });
});

test("preserves context and edits one shot without changing other shots", async () => {
  const first = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "draft", brief: "短片", aspectRatio: "9:16" },
    productId: "P1",
    assetIds: ["L1"],
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const second = await runCapsuleConversationLibrary(storeFixture(), {
    request: {
      op: "edit",
      draft: first.draft,
      expectedRevision: 1,
      sceneId: "s2",
      text: "雨天镜头",
    },
    productId: "P1",
    assetIds: ["L1"],
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.draft.revision, 2);
  assert.equal(second.draft.shots[1]?.description, "雨天镜头");
  assert.equal(second.draft.shots[0]?.description, first.draft.shots[0]?.description);
  assert.deepEqual(second.context, first.context);
});

test("rejects duplicate or over-limit asset ids", async () => {
  const duplicate = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "draft", brief: "短片", aspectRatio: "9:16" },
    productId: "P1",
    assetIds: ["L1", "L1"],
  });
  assert.deepEqual(duplicate, { ok: false, code: "INVALID_INPUT" });

  const tooMany = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "draft", brief: "短片", aspectRatio: "9:16" },
    productId: "P1",
    assetIds: Array.from({ length: 201 }, (_, index) => `L${index}`),
  });
  assert.deepEqual(tooMany, { ok: false, code: "ASSET_LIMIT_EXCEEDED" });
});


test("validates the nested request before touching library metadata", async () => {
  const invalid = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "edit", draft: { nope: true }, expectedRevision: 1, sceneId: "s1", text: "改" },
    productId: "P1",
    assetIds: ["L1"],
  });
  assert.deepEqual(invalid, { ok: false, code: "INVALID_INPUT" });
});

test("keeps a long brief intact while bounding the visible summary", async () => {
  const brief = "长简报".repeat(650);
  const reply = await runCapsuleConversationLibrary(storeFixture(), {
    request: { op: "draft", brief, aspectRatio: "9:16" },
    productId: "P1",
    assetIds: ["L1"],
  });
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  assert.equal(reply.draft.brief, brief);
  const firstShot = reply.draft.shots[0];
  assert.ok(firstShot);
  assert.equal(firstShot.description.length <= 2_000, true);
  assert.match(reply.draft.shots[0]?.description ?? "", /雨伞/);
});
