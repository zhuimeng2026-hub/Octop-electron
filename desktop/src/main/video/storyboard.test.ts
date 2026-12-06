import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  capsuleSceneId,
  readCapsuleStoryboard,
} from "./storyboard";

async function makeWorkspace(
  storyboard: unknown,
): Promise<{ root: string; output: string; workspace: string }> {
  const temp = await mkdtemp(join(tmpdir(), "octop-storyboard-"));
  const root = await realpath(temp);
  const output = join(root, "capsule-cinema", "output");
  const workspace = join(output, "run_01");
  await mkdir(workspace, { recursive: true });
  if (storyboard !== null) {
    await writeFile(
      join(workspace, "storyboard.json"),
      JSON.stringify(storyboard),
      "utf8",
    );
  }
  return { root, output, workspace };
}

test("the shot list is read in the order the studio will render it", async () => {
  const { root, output, workspace } = await makeWorkspace({
    storyboard: [
      {
        scene_id: 0,
        description: "开场：城市清晨",
        duration: 4.5,
        image_prompt_chinese: "清晨的城市街道",
        video_prompt_english: "A city street at dawn",
      },
      {
        scene_id: 1,
        description: "主角出场",
        duration: 6,
        image_prompt: "a woman walks in",
        video_prompt: "she walks slowly",
      },
    ],
  });
  try {
    const result = await readCapsuleStoryboard(output, workspace, root);
    assert.ok(result);
    assert.equal(result.total, 2);
    assert.equal(result.scenes.length, 2);
    assert.equal(result.scenes[0]?.description, "开场：城市清晨");
    assert.equal(result.scenes[0]?.duration, 4.5);
    assert.equal(result.scenes[0]?.imagePrompt, "清晨的城市街道");
    assert.equal(result.scenes[0]?.videoPrompt, "A city street at dawn");
    assert.equal(result.scenes[1]?.imagePrompt, "a woman walks in");
    assert.equal(result.scenes[1]?.videoPrompt, "she walks slowly");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a scene is addressed by its index when it has one", async () => {
  // The studio matches a scene by `index` when present, and by its 1-based
  // position otherwise. The id shown in the UI has to be the one that
  // `repair_scene` accepts, so both cases are covered.
  const { root, output, workspace } = await makeWorkspace({
    storyboard: [{ index: 7, description: "第七镜" }],
  });
  try {
    const result = await readCapsuleStoryboard(output, workspace, root);
    assert.equal(result?.scenes[0]?.sceneId, 7);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a scene without an index is addressed by its position", async () => {
  const { root, output, workspace } = await makeWorkspace({
    storyboard: [{ description: "第一镜" }, { description: "第二镜" }],
  });
  try {
    const result = await readCapsuleStoryboard(output, workspace, root);
    assert.equal(result?.scenes[0]?.sceneId, 1);
    assert.equal(result?.scenes[1]?.sceneId, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the id rule ignores a zero or broken index", async () => {
  assert.equal(capsuleSceneId({ index: 0 }, 3), 3);
  assert.equal(capsuleSceneId({ index: "abc" }, 4), 4);
  assert.equal(capsuleSceneId({}, 5), 5);
  assert.equal(capsuleSceneId({ index: "9" }, 5), 9);
});

test("generated media is reported as present only when the file exists", async () => {
  const { root, output, workspace } = await makeWorkspace({
    storyboard: [
      { description: "有画面", image_path: "work/images/scene_01_v1.png" },
      { description: "只有分镜", image_path: "work/images/scene_02_v1.png" },
    ],
  });
  try {
    await mkdir(join(workspace, "work", "images"), { recursive: true });
    await writeFile(
      join(workspace, "work", "images", "scene_01_v1.png"),
      "png",
      "utf8",
    );
    const result = await readCapsuleStoryboard(output, workspace, root);
    assert.equal(result?.scenes[0]?.hasImage, true);
    assert.equal(result?.scenes[1]?.hasImage, false);
    assert.equal(result?.scenes[0]?.hasVideo, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a workspace without a storyboard yields null instead of an empty list", async () => {
  const { root, output, workspace } = await makeWorkspace(null);
  try {
    assert.equal(await readCapsuleStoryboard(output, workspace, root), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a broken storyboard yields null instead of throwing", async () => {
  const { root, output, workspace } = await makeWorkspace({});
  try {
    // No `storyboard` key: the file exists but holds no shot list.
    assert.equal(await readCapsuleStoryboard(output, workspace, root), null);
    await writeFile(join(workspace, "storyboard.json"), "{not json", "utf8");
    assert.equal(await readCapsuleStoryboard(output, workspace, root), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a directory outside the studio output tree is refused", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-storyboard-"));
  try {
    const root = await realpath(temp);
    const output = join(root, "capsule-cinema", "output");
    const outside = join(root, "elsewhere");
    await mkdir(outside, { recursive: true });
    await writeFile(
      join(outside, "storyboard.json"),
      JSON.stringify({ storyboard: [{ description: "x" }] }),
      "utf8",
    );
    await mkdir(output, { recursive: true });
    assert.equal(await readCapsuleStoryboard(output, outside, root), null);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
