import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { Draft } from "../../shared/capsule-conversation";
import { lockedDocument, verifyProduction } from "./capsule-create-storyboard";

const draft: Draft = {
  revision: 1,
  brief: "商品短片",
  aspectRatio: "9:16",
  shots: [
    { id: "s1", kind: "video", seconds: 6, description: "展示商品" },
    { id: "s2", kind: "still", seconds: 4, description: "突出卖点" },
  ],
};

test("lockedDocument emits the expected planning shape without an anchor", () => {
  const document = lockedDocument(draft);
  assert.equal(document.video_title, "商品短片");
  assert.deepEqual(document.reference_design, { characters: [] });
  assert.equal("user_reference_images" in document, false);
  assert.equal(document.storyboard[0]?.scene_id, 1);
  assert.equal(document.storyboard[0]?.index, 1);
  assert.equal(document.storyboard[0]?.video_generation_type, "image_to_video");
  assert.equal(document.storyboard[1]?.video_generation_type, "still_image");
  assert.equal(document.storyboard[0]?.use_style_reference, false);
  assert.equal(document.storyboard[0]?.needs_reference, undefined);
  assert.equal(document.planning_results.reference_result, document.reference_design);
});

test("lockedDocument binds one user anchor to every scene", () => {
  const document = lockedDocument(draft, { path: "C:/asset.jpg", name: "商品图" });
  assert.deepEqual(document.user_reference_images, ["C:/asset.jpg"]);
  assert.deepEqual(document.reference_design.object_reference, {
    object_name: "商品图",
    use_user_provided: true,
    user_provided_image_index: 0,
  });
  assert.equal(
    document.storyboard.every((scene) => scene.needs_reference === true),
    true,
  );
  assert.equal(document.storyboard[0]?.reference_type, "object");
  assert.deepEqual(document.storyboard[0]?.reference_ids, ["object_reference"]);
});

async function productionFixture() {
  const root = await mkdtemp(join(tmpdir(), "capsule-storyboard-"));
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "reference_images"), { recursive: true });
  await writeFile(join(workspace, "storyboard.json"), JSON.stringify({ locked_input: { sha256: "hash" } }));
  await writeFile(join(workspace, "final.mp4"), Buffer.from("xxxxftypisom"));
  await writeFile(
    join(workspace, "reference_images", "object_reference_from_user_0.jpg"),
    Buffer.from("jpg"),
  );
  return { root, workspace, video: join(workspace, "final.mp4") };
}

test("verifyProduction accepts a verified nested MCP result and anchor evidence", async () => {
  const fixture = await productionFixture();
  const result = await verifyProduction(
    fixture.root,
    {
      ok: true,
      code: "",
      message: "",
      data: { ok: true, data: { workspace_dir: fixture.workspace, final_video: fixture.video } },
    },
    "hash",
    createHash("sha256").update("jpg").digest("hex"),
  );
  assert.deepEqual(result, { workspace: fixture.workspace, video: fixture.video });
});

test("verifyProduction rejects bad hash, missing anchor, traversal, and non-MP4", async () => {
  const fixture = await productionFixture();
  assert.equal(
    await verifyProduction(
      fixture.root,
      {
        ok: true,
        code: "",
        message: "",
        data: { workspace_dir: fixture.workspace, final_video: fixture.video },
      },
      "wrong",
      false,
    ),
    null,
  );
  await rm(join(fixture.workspace, "reference_images"), { recursive: true, force: true });
  assert.equal(
    await verifyProduction(
      fixture.root,
      {
        ok: true,
        code: "",
        message: "",
        data: { workspace_dir: fixture.workspace, final_video: fixture.video },
      },
      "hash",
      createHash("sha256").update("jpg").digest("hex"),
    ),
    null,
  );
  assert.equal(
    await verifyProduction(
      fixture.root,
      {
        ok: true,
        code: "",
        message: "",
        data: { workspace_dir: fixture.workspace, final_video: join(fixture.root, "no.mp4") },
      },
      "hash",
      false,
    ),
    null,
  );
});
