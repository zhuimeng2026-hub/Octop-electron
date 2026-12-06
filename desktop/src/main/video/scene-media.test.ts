import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveSceneMedia } from "./scene-media";

async function makeTree() {
  const temp = await mkdtemp(join(tmpdir(), "octop-scene-media-"));
  const root = await realpath(temp);
  const studio = join(root, "capsule-cinema");
  const output = join(studio, "output");
  const workspace = join(output, "run_01");
  await mkdir(join(workspace, "work", "images"), { recursive: true });
  await mkdir(join(workspace, "work", "videos"), { recursive: true });
  return { root, studio, output, workspace };
}

test("a still and a clip are told apart", async () => {
  const { root, studio, output, workspace } = await makeTree();
  try {
    await writeFile(
      join(workspace, "work", "images", "scene_01_v1.png"),
      "png",
      "utf8",
    );
    await writeFile(
      join(workspace, "work", "videos", "scene_01_v1.mp4"),
      "mp4",
      "utf8",
    );

    const image = await resolveSceneMedia(
      output,
      workspace,
      studio,
      "work/images/scene_01_v1.png",
    );
    assert.equal(image?.kind, "image");
    assert.equal(image?.filename, "scene_01_v1.png");

    const video = await resolveSceneMedia(
      output,
      workspace,
      studio,
      "work/videos/scene_01_v1.mp4",
    );
    assert.equal(video?.kind, "video");
    assert.equal(video?.filename, "scene_01_v1.mp4");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a path relative to the studio root is resolved too", async () => {
  // The studio records media paths against its own root, not the
  // workspace, so both spellings have to work.
  const { root, studio, output, workspace } = await makeTree();
  try {
    await writeFile(
      join(output, "run_01", "work", "images", "scene_02_v1.png"),
      "png",
      "utf8",
    );
    const result = await resolveSceneMedia(
      output,
      workspace,
      studio,
      "output/run_01/work/images/scene_02_v1.png",
    );
    assert.equal(result?.kind, "image");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a missing file yields null instead of a broken player", async () => {
  const { root, studio, output, workspace } = await makeTree();
  try {
    assert.equal(
      await resolveSceneMedia(output, workspace, studio, "work/images/none.png"),
      null,
    );
    assert.equal(await resolveSceneMedia(output, workspace, studio, ""), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a file outside the studio output tree is refused", async () => {
  const { root, studio, output, workspace } = await makeTree();
  try {
    const outside = join(root, "elsewhere.png");
    await writeFile(outside, "png", "utf8");
    assert.equal(
      await resolveSceneMedia(output, workspace, studio, outside),
      null,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a file of an unknown kind is refused", async () => {
  const { root, studio, output, workspace } = await makeTree();
  try {
    await writeFile(
      join(workspace, "work", "images", "notes.txt"),
      "text",
      "utf8",
    );
    assert.equal(
      await resolveSceneMedia(
        output,
        workspace,
        studio,
        "work/images/notes.txt",
      ),
      null,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
