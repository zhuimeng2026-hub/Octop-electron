import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { isCapsuleWorkspace, listCapsuleWorkspaces } from "./capsule-workspaces";

test("storyboard workspaces and Octop remake projects are offered", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-capsule-workspaces-"));
  try {
    const output = join(await realpath(temp), "capsule-cinema", "output");
    // A real workspace: storyboard.json is what reassemble_workspace reads.
    const workspace = join(output, "run_01");
    await mkdir(join(workspace, "release"), { recursive: true });
    await writeFile(join(workspace, "storyboard.json"), "{}");

    // A leftover from the older run layout: videos but no storyboard.
    const legacy = join(output, "legacy_run");
    await mkdir(join(legacy, "release"), { recursive: true });
    await writeFile(join(legacy, "release", "video.mp4"), "video");

    // A workspace nested one level deeper still counts.
    const nested = join(output, "20260101", "run_02");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "storyboard.json"), "{}");

    const remake = join(output, "remake-0123456789abcdef0123");
    await mkdir(join(remake, "inputs"), { recursive: true });
    await writeFile(join(remake, "remake_brief.json"), "{}");
    await writeFile(join(remake, "inputs", "reference_sheet.json"), "{}");

    const found = await listCapsuleWorkspaces(output);
    const paths = found.map((item) => item.path);

    assert.ok(paths.includes(workspace));
    assert.ok(paths.includes(nested));
    assert.equal(found.find((item) => item.path === remake)?.hasVideo, false);
    assert.ok(!paths.includes(legacy), "a directory without a storyboard is not a workspace");
    assert.equal(found.find((item) => item.path === workspace)?.hasVideo, true);
    assert.equal(found.find((item) => item.path === nested)?.hasVideo, false);
    assert.equal(found.find((item) => item.path === workspace)?.name, "run_01");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("a missing output directory yields no workspaces instead of throwing", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-capsule-workspaces-"));
  try {
    assert.deepEqual(await listCapsuleWorkspaces(join(temp, "missing")), []);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("only a directory with a storyboard counts as a workspace", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-capsule-workspace-check-"));
  try {
    const workspace = join(temp, "run_01");
    const bare = join(temp, "bare");
    await mkdir(workspace, { recursive: true });
    await mkdir(bare, { recursive: true });
    await writeFile(join(workspace, "storyboard.json"), "{}");

    assert.equal(await isCapsuleWorkspace(workspace), true);
    assert.equal(await isCapsuleWorkspace(bare), false);
    assert.equal(await isCapsuleWorkspace(join(temp, "missing")), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
