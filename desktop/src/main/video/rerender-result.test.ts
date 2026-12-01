import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveRerenderResult } from "./rerender-result";

test("rerender result accepts only a fresh non-empty MP4 inside the selected output workspace", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-rerender-result-"));
  const output = join(temp, "capsule-cinema", "output");
  const workspace = join(output, "run_01");
  const video = join(workspace, "release", "final_video.mp4");
  const outside = join(temp, "outside.mp4");
  try {
    await mkdir(join(workspace, "release"), { recursive: true });
    await mkdir(join(temp, "other"), { recursive: true });
    await writeFile(video, Buffer.from("new-video"));
    await writeFile(outside, Buffer.from("outside"));
    const valid = await resolveRerenderResult(output, workspace, "", {
      startedAt: Date.now(),
    });
    assert.ok(valid);
    assert.equal(valid.filename, "final_video.mp4");

    assert.equal(
      await resolveRerenderResult(output, workspace, "", {
        baselineFingerprint: valid.fingerprint,
      }),
      null,
    );
    assert.equal(
      await resolveRerenderResult(output, workspace, "", {
        expectedFingerprint: "different",
      }),
      null,
    );
    assert.equal(
      await resolveRerenderResult(output, workspace, "../../outside.mp4"),
      null,
    );
    assert.equal(
      await resolveRerenderResult(join(temp, "other"), workspace, ""),
      null,
    );
    assert.equal(await resolveRerenderResult(output, workspace, outside), null);
    assert.equal(
      await resolveRerenderResult(output, workspace, "", {
        startedAt: Date.now() + 10_000,
      }),
      null,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
