import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BillingLedger } from "./billing";
import { DramaBridge, type DramaBridgeDeps } from "./bridge";
import { isDramaError, type DramaResponse } from "./contract";
import { deliver, reworkScene, runQa, simulatedProbe, defaultLicenseRegistry } from "./delivery";
import {
  approvedDualSample,
  DUAL_12S_SAMPLE,
  releaseSignOff,
  sampleChecklist,
} from "./fixture";
import { DramaStore } from "./store";

async function makeBridge(account = "alice"): Promise<{ bridge: DramaBridge; deps: DramaBridgeDeps; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "drama-b-"));
  const store = new DramaStore({ root: dir });
  const billing = new BillingLedger(dir);
  const deps: DramaBridgeDeps = {
    store,
    billing,
    // Shell-resolved account: no token parameter (A's bridge carries none).
    account: async () => account,
    outputDir: () => dir,
    deliverySpec: () => ({ width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000, duration_sec: 12 }),
    licenseRegistry: defaultLicenseRegistry,
    runtimeVersion: () => "0.1.0",
  };
  return { bridge: new DramaBridge(deps), deps, dir };
}

function ok<T>(res: DramaResponse<T>): T {
  assert.equal(isDramaError(res), false, "expected a success payload");
  return res as T;
}

function err<T>(res: DramaResponse<T>) {
  assert.equal(isDramaError(res), true, "expected an error envelope");
  if (isDramaError(res)) return res.error;
  throw new Error("unreachable");
}

test("draft submission returns a REVIEW_REQUIRED envelope (never rejects)", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    ok(await bridge.methods.save(structuredClone(DUAL_12S_SAMPLE)));
    const res = await bridge.methods.submit(structuredClone(DUAL_12S_SAMPLE));
    const e = err(res);
    assert.equal(e.code, "REVIEW_REQUIRED");
    assert.equal(e.retryable, false);
    assert.ok(e.trace_id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("approved submit → rendered; same-version duplicate returns the existing job", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const result = ok(await bridge.methods.submit(approved));
    assert.equal(result.status, "queued");
    assert.equal(result.revision, 1);
    assert.equal(result.mode, "mock");
    assert.deepEqual(result.failed_scene_ids, []);

    const dup = ok(await bridge.methods.submit(approved));
    assert.equal(dup.job_id, result.job_id); // R2 B5: idempotent, no duplicate job

    await bridge.waitForIdle();
    const job = ok(await bridge.methods.getJob({ job_id: result.job_id }));
    assert.equal(job.status, "rendered");
    assert.ok(job.progress > 0 && job.progress <= 1);
    assert.ok(job.output_id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("account isolation: a second bridge instance cannot see the first's job", async () => {
  const { bridge, dir } = await makeBridge("alice");
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const r = ok(await bridge.methods.submit(approved));
    await bridge.waitForIdle();

    const other = new DramaBridge({
      store: new DramaStore({ root: dir }),
      billing: new BillingLedger(dir),
      account: async () => "bob",
      outputDir: () => dir,
      deliverySpec: () => ({ width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000, duration_sec: 12 }),
      licenseRegistry: defaultLicenseRegistry,
    });
    assert.equal(isDramaError(await other.methods.load({ project_id: approved.project_id, episode_id: approved.episode_id })), true);
    const missing = err(await other.methods.getJob({ job_id: r.job_id }));
    assert.equal(missing.code, "INVALID_CONTRACT");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("B4: a rendered job cannot be cancelled back into another state", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const r = ok(await bridge.methods.submit(approved));
    await bridge.waitForIdle();
    const cancelled = ok(await bridge.methods.cancel({ job_id: r.job_id }));
    assert.equal(cancelled.status, "rendered"); // idempotent terminal state
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("local rework bumps revision, returns to script_pending, touches only named scene", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const p = approvedDualSample();
    p.scenes.push({ id: "s2", duration_sec: 0, location: "窗口", dialogue: [] });
    p.duration_sec = 12;
    ok(await bridge.methods.save(p));
    const next = await bridge.reworkFor(p, "s1", [{ character_id: "c2", text: "请补充材料。" }]);
    assert.equal(next.revision, 2);
    assert.equal(next.status, "script_pending");
    assert.equal(next.scenes[0]!.dialogue[0]!.text, "请补充材料。");
    assert.equal(next.scenes[1]!.id, "s2");
    assert.ok(next.reviews?.every((r) => r.stale === true)); // old approvals invalidated
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("QA blocks delivery when a used asset is unlicensed", () => {
  const p = approvedDualSample();
  const probe = simulatedProbe(p);
  probe.usedAssets = ["bgm_1"];
  const qa = runQa(probe, { width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000, duration_sec: 12 }, defaultLicenseRegistry());
  assert.equal(qa.ok, false);
  assert.deepEqual(qa.licenseRequired, ["bgm_1"]);
  assert.throws(
    () => reworkScene({ project: p, sceneId: "missing", dialogue: [] }),
    (e) => (e as { code?: string }).code === "INVALID_CONTRACT",
  );
});

test("delivery produces manifest/subtitle/cover/trailer/video descriptors after QA passes", async () => {
  const { bridge, deps, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const r = ok(await bridge.methods.submit(approved));
    await bridge.waitForIdle();
    const job = await deps.store.loadJob("alice", r.job_id);
    assert.ok(job);
    assert.equal(job?.status, "rendered");
    const pkg = await deliver({
      job,
      outputDir: dir,
      spec: { width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000, duration_sec: 12 },
      licenses: defaultLicenseRegistry(),
      checklist: sampleChecklist(approved),
    });
    assert.equal(pkg.qa.ok, true);
    const kinds = pkg.files.map((f) => f.kind).sort();
    assert.deepEqual(kinds, ["cover", "manifest", "subtitle", "trailer", "video"]);
    assert.ok(pkg.receipt.files.every((f) => f.sha256 && f.bytes > 0));
    assert.ok(pkg.receipt.job_event);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("all eleven bridge methods resolve (never reject) even on invalid input", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const results = await Promise.all([
      bridge.methods.capabilities(),
      bridge.methods.generateStory({ project: null as never, question: "" }),
      bridge.methods.save(null as never),
      bridge.methods.load({ project_id: "", episode_id: "" }),
      bridge.methods.submit(null as never),
      bridge.methods.getJob({ job_id: "missing" }),
      bridge.methods.cancel({ job_id: "missing" }),
      bridge.methods.pause({ job_id: "missing" }),
      bridge.methods.resume({ job_id: "missing" }),
      bridge.methods.preview({ job_id: "missing", revision: 1 }),
      bridge.methods.deliver({ job_id: "missing", revision: 1 }),
    ]);
    assert.equal(isDramaError(results[0]), false); // capabilities always succeeds
    for (const r of results.slice(1)) assert.equal(isDramaError(r), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("R2 preview returns a read-only authorized URL, never a raw path", async () => {
  const { bridge, deps, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    approved.reviews = [
      ...(approved.reviews ?? []),
      releaseSignOff(approved.revision, "sample_unused", "out_unused"),
    ];
    ok(await bridge.methods.save(approved));
    const r = ok(await bridge.methods.submit(approved));
    await bridge.waitForIdle();
    const preview = ok(await bridge.methods.preview({ job_id: r.job_id, revision: 1 }));
    assert.ok(preview.playback_url.startsWith("octop-desktop://drama/preview/"));
    const stored = await deps.store.loadJob("alice", r.job_id);
    assert.equal(preview.output_id, stored?.output_id);
    assert.equal(err(await bridge.methods.preview({ job_id: r.job_id, revision: 99 })).code, "INVALID_CONTRACT");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
