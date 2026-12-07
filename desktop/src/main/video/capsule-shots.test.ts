import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { listCapsuleShots } from "./capsule-shots";

async function makeWorkspace(storyboard: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "octop-capsule-shots-"));
  const workspace = join(root, "run_01");
  await mkdir(join(workspace, "work", "videos"), { recursive: true });
  await writeFile(
    join(workspace, "storyboard.json"),
    typeof storyboard === "string" ? storyboard : JSON.stringify(storyboard),
    "utf8",
  );
  return workspace;
}

test("shots are listed with the ids and prompts the studio would use", async () => {
  const workspace = await makeWorkspace({
    storyboard: [
      {
        index: 1,
        description: "opening shot",
        duration: 3,
        image_prompt: "a cat",
        video_prompt: "a cat walking",
        video_path: "work/videos/scene_01.mp4",
      },
      {
        index: 2,
        description: "closing shot",
        duration: 4,
        image_prompt_chinese: "一只狗",
        video_prompt_english: "a dog running",
      },
    ],
  });
  try {
    const shots = await listCapsuleShots(workspace);
    assert.equal(shots.length, 2);
    assert.equal(shots[0]?.id, 1);
    assert.equal(shots[0]?.label, "opening shot");
    assert.equal(shots[0]?.imagePrompt, "a cat");
    assert.equal(shots[0]?.videoPrompt, "a cat walking");
    // The second shot has no clip yet, and the studio reads its prompts from
    // the Chinese/English fields.
    assert.equal(shots[1]?.id, 2);
    assert.equal(shots[1]?.hasVideo, false);
    assert.equal(shots[1]?.imagePrompt, "一只狗");
    assert.equal(shots[1]?.videoPrompt, "a dog running");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("a shot without an index falls back to its position", async () => {
  // The studio addresses such a shot by its position in the list, so the
  // shell has to offer the same number.
  const workspace = await makeWorkspace({
    storyboard: [
      { description: "first", video_prompt: "a" },
      { description: "second", video_prompt: "b" },
    ],
  });
  try {
    const shots = await listCapsuleShots(workspace);
    assert.deepEqual(
      shots.map((shot) => shot.id),
      [1, 2],
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("an existing clip is reported as present", async () => {
  const workspace = await makeWorkspace({
    storyboard: [{ index: 1, video_path: "work/videos/scene_01.mp4" }],
  });
  try {
    await writeFile(
      join(workspace, "work", "videos", "scene_01.mp4"),
      "clip",
      "utf8",
    );
    const shots = await listCapsuleShots(workspace);
    assert.equal(shots[0]?.hasVideo, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("a workspace without a readable storyboard has no shots", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-capsule-shots-empty-"));
  try {
    assert.deepEqual(await listCapsuleShots(root), []);
    const broken = join(root, "broken");
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "storyboard.json"), "{not json", "utf8");
    assert.deepEqual(await listCapsuleShots(broken), []);
    const noList = join(root, "nolist");
    await mkdir(noList, { recursive: true });
    await writeFile(join(noList, "storyboard.json"), "{}", "utf8");
    assert.deepEqual(await listCapsuleShots(noList), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
