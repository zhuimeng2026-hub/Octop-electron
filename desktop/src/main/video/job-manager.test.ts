import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  readTargets,
  safeVideoName,
  streamVideoFile,
  validProjectId,
  validVideoTargets,
} from "./job-manager";
import type { VideoTargetRequest } from "./job-types";
import { VideoJobStore, publicJob, randomToken } from "./job-store";

const target = (over: Partial<VideoTargetRequest> = {}): VideoTargetRequest => ({
  id: "t1",
  width: 1080,
  height: 1920,
  fps: 30,
  filename: "clip.mp4",
  ...over,
});

test("streamVideoFile clamps open-ended ranges and handles HEAD and invalid ranges", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-video-stream-"));
  const path = join(temp, "clip.mp4");
  try {
    await writeFile(path, Buffer.from("0123456789"));
    const response = await streamVideoFile(path, "clip.mp4", new Request("http://octop/video", { headers: { range: "bytes=4-" } }), { start: 4, end: Number.MAX_SAFE_INTEGER });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("Content-Range"), "bytes 4-9/10");
    assert.equal(response.headers.get("Content-Length"), "6");
    assert.equal(await response.text(), "456789");
    const head = await streamVideoFile(path, "clip.mp4", new Request("http://octop/video", { method: "HEAD" }), null);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("Content-Length"), "10");
    assert.equal(await head.text(), "");
    const invalid = await streamVideoFile(path, "clip.mp4", new Request("http://octop/video"), { start: 10, end: 20 });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("Content-Range"), "bytes */10");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("validProjectId allows only boring identifiers", () => {
  assert.equal(validProjectId("abc_123-XYZ"), true);
  assert.equal(validProjectId(""), false);
  assert.equal(validProjectId("has space"), false);
  assert.equal(validProjectId("a/b"), false);
  assert.equal(validProjectId("x".repeat(129)), false);
});

test("validVideoTargets rejects unsafe or impossible target lists", () => {
  assert.equal(validVideoTargets([target()]), true);
  assert.equal(validVideoTargets([]), false);
  assert.equal(validVideoTargets([target(), target({ id: "t2", filename: "b.mp4" })]), true);

  assert.equal(validVideoTargets([target({ id: "bad id" })]), false);
  assert.equal(validVideoTargets([target({ id: "t1" }), target({ id: "t1", filename: "b.mp4" })]), false);
  assert.equal(validVideoTargets([target({ width: 1081 })]), false, "odd width");
  assert.equal(validVideoTargets([target({ height: 0 })]), false);
  assert.equal(validVideoTargets([target({ fps: 0 })]), false);
  assert.equal(validVideoTargets([target({ profile: "weird" as never })]), false);
  assert.equal(validVideoTargets([target({ filename: "../clip.mp4" })]), false);
  assert.equal(validVideoTargets([target({ filename: "CLIP.mov" })]), false);
  assert.equal(validVideoTargets([target(), target({ id: "t2", filename: "CLIP.MP4" })]), false, "case-insensitive duplicate");
  assert.equal(validVideoTargets([target({ filename: " clip.mp4" })]), false);
});

test("safeVideoName strips forbidden characters and falls back", () => {
  assert.equal(safeVideoName('a<b:c>d/e\\f|g?h*i.mp4'), "abcdefghi.mp4");
  assert.equal(safeVideoName("  nice name..  "), "nice name");
  assert.equal(safeVideoName('<>:/\\|?* '), "octop-video");
});

test("readTargets is defensive about non-arrays", () => {
  assert.deepEqual(readTargets([target()]), [target()]);
  assert.deepEqual(readTargets(undefined), []);
  assert.deepEqual(readTargets({ id: "t1" }), []);
});

test("randomToken is an unguessable hex string", () => {
  const a = randomToken();
  const b = randomToken();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

test("job store scopes jobs per server and per owner", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-video-store-"));
  try {
    const store = new VideoJobStore(temp, "https://server-a");
    const record = {
      job: {
        id: "job1",
        projectId: "p",
        ownerId: "owner1",
        name: "视频",
        state: "completed" as const,
        progress: 1,
        updatedAt: 1,
      },
      dataDir: "",
      output: "",
      capability: "cap",
      scriptHash: "hash",
    };
    await store.persist(record);

    const loaded = await store.load("owner1");
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.job.id, "job1");

    // A different owner or a different server sees nothing.
    assert.deepEqual(await store.load("owner2"), []);
    const otherStore = new VideoJobStore(temp, "https://server-b");
    assert.deepEqual(await otherStore.load("owner1"), []);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("job store marks interrupted renders as retryable on load", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-video-store-"));
  try {
    const store = new VideoJobStore(temp, "local");
    await store.persist({
      job: {
        id: "job2",
        projectId: "p",
        ownerId: "owner1",
        name: "视频",
        state: "rendering",
        progress: 0.5,
        updatedAt: 1,
      },
      dataDir: "",
      output: "",
      capability: "",
      scriptHash: "hash",
    });
    const loaded = await store.load("owner1");
    assert.equal(loaded[0]?.job.state, "interrupted");
    assert.equal(loaded[0]?.job.progress, null);
    // The interruption is persisted, so a second load stays consistent.
    assert.equal((await store.load("owner1"))[0]?.job.state, "interrupted");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("publicJob excludes shell-internal fields", () => {
  const record = {
    job: {
      id: "j",
      projectId: "p",
      ownerId: "o",
      name: "n",
      state: "completed" as const,
      progress: 1,
      updatedAt: 1,
      targets: [{ id: "t", filename: "f.mp4", width: 1, height: 2, fps: 3, status: "completed" as const }],
    },
    dataDir: "/secret/data",
    output: "/secret/out.mp4",
    capability: "secret-token",
    scriptHash: "hash",
  };
  const publicShape = publicJob(record);
  assert.ok(!("dataDir" in publicShape));
  assert.ok(!("capability" in publicShape));
  assert.equal(publicShape.targets?.[0]?.filename, "f.mp4");
});
