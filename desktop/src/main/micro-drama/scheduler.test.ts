import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { renderSlot, acquireRenderSlot, releaseRenderSlot } from "../video/render-slot";
import { BillingLedger } from "./billing";
import { DramaScheduler } from "./scheduler";
import { DramaStore } from "./store";
import { approvedDualSample, sixtySecondSample } from "./fixture";

function setup(dir: string) {
  const store = new DramaStore({ root: dir });
  const billing = new BillingLedger(dir);
  return { store, billing };
}

test("single slot: a foreign holder blocks the drama queue until released", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-slot-"));
  try {
    const { store, billing } = setup(dir);
    // Seed a fresh job directly without starting the scheduler drain.
    const job = store.newJob({
      account: "alice",
      project: approvedDualSample(),
      provider: "minimax",
      dedupKey: "k",
    });
    await store.saveJob(job);

    // A foreign bridge holds the shared slot.
    assert.equal(acquireRenderSlot({ source: "video", jobId: "foreign" }), true);
    const scheduler = new DramaScheduler({ store, billing, account: "alice" });
    scheduler.enqueue(job); // enqueue loads the persisted job and drains
    await new Promise((r) => setTimeout(r, 120));
    const mid = await store.loadJob("alice", job.job_id);
    assert.equal(mid?.status, "queued"); // still waiting, not dropped

    releaseRenderSlot({ source: "video", jobId: "foreign" });
    await new Promise((r) => setTimeout(r, 200));
    const done = await store.loadJob("alice", job.job_id);
    assert.equal(done?.status, "rendered");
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
    // Hold the slot so the job stays queued while we cancel it.
    acquireRenderSlot({ source: "video", jobId: "hold" });
    scheduler.enqueue(job);
    await new Promise((r) => setTimeout(r, 30));
    const cancelled = await scheduler.cancel(job.job_id);
    assert.equal(cancelled.status, "cancelled");
    assert.ok(cancelled.events.some((e) => e.status === "cancelled"));
    releaseRenderSlot({ source: "video", jobId: "hold" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
