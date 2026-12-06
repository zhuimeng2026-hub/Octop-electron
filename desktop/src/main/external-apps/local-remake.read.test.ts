import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readLocalRemake } from "./local-remake";

/**
 * A breakdown package has shot timings but no per-shot MP4s. The editor must
 * therefore open with the matching reference clips already selected; a bare
 * `video: "none"` is an uninitialized placeholder, not a deliberate choice.
 */

async function fixture(withSource: boolean) {
  const root = await mkdtemp(join(tmpdir(), "local-remake-read-"));
  const project = join(root, "project");
  await mkdir(join(project, "inputs"), { recursive: true });
  await writeFile(
    join(project, "inputs", "reference_sheet.json"),
    JSON.stringify({
      shots: [
        { shot: 1, start: 0, end: 2 },
        { shot: 2, start: 2, end: 4 },
      ],
      captions: [],
      transcript: [],
      aspect: "9:16",
    }),
  );
  const source = join(root, "source.mp4");
  if (withSource) await writeFile(source, "video");
  return { root, project, source };
}

const draft = (video: "none" | "source" | "local") => ({
  aspect: "9:16" as const,
  resolution: 720 as const,
  fit: "pad" as const,
  musicVolume: 0.2,
  musicSource: "none" as const,
  shots: [1, 2].map((id) => ({
    id,
    duration: 2,
    caption: "",
    video,
    dialogue: "",
    dialogueSource: "none" as const,
  })),
});

test("a fresh draft uses the reference video when it is available", async () => {
  const { root, project, source } = await fixture(true);
  try {
    const { state } = await readLocalRemake(project, source);
    assert.equal(state.sourceAvailable, true);
    assert.deepEqual(
      state.draft.shots.map((shot) => shot.video),
      ["source", "source"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a saved draft with uninitialized shots is upgraded in place", async () => {
  const { root, project, source } = await fixture(true);
  try {
    await writeFile(
      join(project, "local-draft.json"),
      JSON.stringify(draft("none")),
    );
    const { state } = await readLocalRemake(project, source);
    assert.deepEqual(
      state.draft.shots.map((shot) => shot.video),
      ["source", "source"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dialogue and background settings are loaded independently", async () => {
  const { root, project, source } = await fixture(true);
  try {
    const { state } = await readLocalRemake(project, source, {
      ...draft("source"),
      dialogueVolume: 0.4,
      musicSource: "original",
      musicVolume: 0.3,
    });
    assert.equal(state.draft.dialogueVolume, 0.4);
    assert.equal(state.draft.musicSource, "original");
    assert.equal(state.draft.musicVolume, 0.3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("old drafts without a dialogue volume default to full loudness", async () => {
  const { root, project, source } = await fixture(true);
  try {
    await writeFile(
      join(project, "local-draft.json"),
      JSON.stringify(draft("source")),
    );
    const { state } = await readLocalRemake(project, source);
    assert.equal(state.draft.dialogueVolume, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("every shot carries usable sound and music defaults", async () => {
  const { root, project, source } = await fixture(true);
  try {
    const { state } = await readLocalRemake(project, source);
    assert.deepEqual(
      state.draft.shots.map((shot) => [
        shot.dialogueVolume,
        shot.musicSource,
        shot.musicVolume,
      ]),
      [
        [1, "none", 0.2],
        [1, "none", 0.2],
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("old drafts inherit whole-video audio settings per shot", async () => {
  const { root, project, source } = await fixture(true);
  try {
    await writeFile(
      join(project, "local-draft.json"),
      JSON.stringify({
        ...draft("source"),
        dialogueVolume: 0.4,
        musicSource: "original",
        musicVolume: 0.3,
      }),
    );
    const { state } = await readLocalRemake(project, source);
    assert.deepEqual(
      state.draft.shots.map((shot) => [
        shot.dialogueVolume,
        shot.musicSource,
        shot.musicVolume,
      ]),
      [
        [0.4, "original", 0.3],
        [0.4, "original", 0.3],
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("shots stay uninitialized when the reference video is gone", async () => {
  const { root, project, source } = await fixture(false);
  try {
    const { state } = await readLocalRemake(project, source);
    assert.equal(state.sourceAvailable, false);
    assert.deepEqual(
      state.draft.shots.map((shot) => shot.video),
      ["none", "none"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
