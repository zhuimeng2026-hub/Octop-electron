import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { renderSlot, acquireRenderSlot, releaseRenderSlot } from "../video/render-slot";
import { BillingLedger } from "./billing";
import { DramaScheduler } from "./scheduler";
import { DramaStore } from "./store";
import { approvedDualSample, sixtySecondSample, splitSecondSceneSample } from "./fixture";
import { DramaError } from "./contract";

function setup(dir: string) {
  const store = new DramaStore({ root: dir });
  const billing = new BillingLedger(dir);
  return { store, billing };
}

test("single slot: a foreign holder blocks the drama queue until released", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-slot-"));
  try {
    const { store, billing } = setup(dir);
    const job = store.newJob({
      account: "alice",
      project: approvedDualSample(),
      provider: "minimax",
      dedupKey: "k",
    });
    await store.saveJob(job);

    assert.equal(acquireRenderSlot({ source: "video", jobId: "foreign" }), true);
    const scheduler = new DramaScheduler({ store, billing, account: "alice" });
    void scheduler.enqueue(job);
    await new Promise((r) => setTimeout(r, 120));
    const mid = await store.loadJob("alice", job.job_id);
    assert.equal(mid?.status, "queued"); // still waiting, not dropped

    releaseRenderSlot({ source: "video", jobId: "foreign" });
    await scheduler.waitForIdle();
    const done = await store.loadJob("alice", job.job_id);
    assert.equal(done?.status, "rendered");
    assert.equal(done?.output_id, done?.checkpoint.composite.output_id);
    assert.equal(renderSlot(), null); // slot returned
  } finally {
    releaseRenderSlot({ source: "micro-drama", jobId: "any" });
    releaseRenderSlot({ source: "video", jobId: "foreign" });
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancel removes a queued job and records the cancelled event", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-cancel-"));
  try {
    const { store, billing } = setup(dir);
    const job = store.newJob({
      account: "alice",
      project: sixtySecondSample(),
      provider: "minimax",
      dedupKey: "k2",
    });
    await store.saveJob(job);
    const scheduler = new DramaScheduler({ store, billing, account: "alice" });
    acquireRenderSlot({ source: "video", jobId: "hold" });
    void scheduler.enqueue(job);
    await new Promise((r) => setTimeout(r, 30));
    const cancelled = await scheduler.cancel(job.job_id);
    assert.equal(cancelled.status, "cancelled");
    assert.ok(cancelled.events.some((e) => e.status === "cancelled"));
    releaseRenderSlot({ source: "video", jobId: "hold" });
    await scheduler.waitForIdle();
  } finally {
    releaseRenderSlot({ source: "video", jobId: "hold" });
    await rm(dir, { recursive: true, force: true });
  }
});

test("B4: pause persists a checkpoint, keeps the queue item, and resumes without re-rendering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-pause-"));
  try {
    const { store, billing } = setup(dir);
    const job = store.newJob({
      account: "alice",
      project: splitSecondSceneSample(),
      provider: "minimax",
      dedupKey: "k3",
    });
    const scheduler = new DramaScheduler({ store, billing, account: "alice" });
    // Hold the slot so the job stays queued, then pause while queued.
    acquireRenderSlot({ source: "video", jobId: "hold" });
    void scheduler.enqueue(job);
    await new Promise((r) => setTimeout(r, 30));
    const paused = await scheduler.pause(job.job_id);
    assert.equal(paused.status, "paused");
    assert.ok(paused.events.some((e) => e.status === "paused"));
    releaseRenderSlot({ source: "video", jobId: "hold" });
    await scheduler.waitForIdle();
    const stillPaused = await store.loadJob("alice", job.job_id);
    assert.equal(stillPaused?.status, "paused"); // never dropped
    assert.equal(renderSlot(), null);

    const resumed = await scheduler.resume(job.job_id);
    assert.equal(resumed.status, "queued");
    await scheduler.waitForIdle();
    const done = await store.loadJob("alice", job.job_id);
    assert.equal(done?.status, "rendered");
    assert.deepEqual(done?.checkpoint.completed_scene_ids, ["s1", "s2"]);
    const sceneCalls = (await billing.unresolved("alice")).length;
    assert.equal(sceneCalls, 0); // all scene charges confirmed
  } finally {
    releaseRenderSlot({ source: "video", jobId: "hold" });
    releaseRenderSlot({ source: "micro-drama", jobId: "any" });
    await rm(dir, { recursive: true, force: true });
  }
});

test("B4: second scene failure fails the whole episode while keeping s1 fragment", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-scene-fail-"));
  try {
    const { store, billing } = setup(dir);
    const project = splitSecondSceneSample();
    project.scenes[1]!.location = "__fail__";
    const job = store.newJob({ account: "alice", project, provider: "minimax", dedupKey: "k4" });
    const scheduler = new DramaScheduler({ store, billing, account: "alice" });
    await scheduler.enqueue(job);
    await scheduler.waitForIdle();
    const failed = await store.loadJob("alice", job.job_id);
    assert.equal(failed?.status, "failed");
    assert.deepEqual(failed?.failed_scene_ids, ["s2"]);
    assert.deepEqual(failed?.checkpoint.completed_scene_ids, ["s1"]);
    assert.ok(failed?.checkpoint.assets["s1"]?.output_id); // successful fragment preserved
    assert.equal(failed?.output_id, null); // never treated as rendered
    assert.equal(failed?.checkpoint.composite.status, "pending");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("B5: resume on a failed required scene with unreconciled billing is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-resume-"));
  try {
    const { store, billing } = setup(dir);
    const project = splitSecondSceneSample();
    project.scenes[1]!.location = "__fail__";
    const job = store.newJob({ account: "alice", project, provider: "minimax", dedupKey: "k5" });
    const scheduler = new DramaScheduler({ store, billing, account: "alice" });
    await scheduler.enqueue(job);
    await scheduler.waitForIdle();
    await assert.rejects(
      () => scheduler.resume(job.job_id),
      (e) => e instanceof DramaError && e.code === "DUPLICATE_CHARGE_GUARD",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
