import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hasAudio } from "./local-remake";

/**
 * A picture is not a video.
 *
 * A product photo can stand in for a shot's picture, and a shot whose
 * picture is a photo has no audio track to take. The probe answers that
 * question by failing, and a failure that ends the render would throw the
 * whole remake away over a picture that was meant to be there.
 */

test("a picture has no audio track", async () => {
  const dir = await mkdtemp(join(tmpdir(), "has-audio-"));
  try {
    const photo = join(dir, "product.jpg");
    await writeFile(photo, Buffer.from("not a jpeg either, just bytes"));
    const probe = "C:/tools/ffmpeg/ffprobe.exe";
    const answer = await hasAudio(probe, photo);
    assert.equal(answer, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a file that is not there has no audio track", async () => {
  const probe = "C:/tools/ffmpeg/ffprobe.exe";
  const answer = await hasAudio(probe, join(tmpdir(), "no-such-file.mp4"));
  assert.equal(answer, false);
});

test("a probe that cannot be run at all has no audio track", async () => {
  const answer = await hasAudio("C:/no/such/probe.exe", "C:/any/file.mp4");
  assert.equal(answer, false);
});
