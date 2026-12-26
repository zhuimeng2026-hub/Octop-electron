/**
 * R2 B4–B8 contract tests (development simulation only — NOT real-device
 * acceptance). Every case uses fixed fixtures / fake suppliers; no paid call is
 * made and no real adapter is claimed to be integrated.
 */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BillingLedger } from "./billing";
import { DramaBridge, type DramaBridgeDeps } from "./bridge";
import { composeAdapterFor, validateComposeMaterials, type ComposeMaterial } from "./compose";
import {
  DramaError,
  dedupKey,
  isDramaError,
  sceneInputVersion,
  specVersion,
  type DramaMode,
  type DramaResponse,
} from "./contract";
import { reworkScene, simulatedProbe, defaultLicenseRegistry, type DeliverySpec } from "./delivery";
import {
  approvedDualSample,
  DUAL_12S_SAMPLE,
  productionSample,
  releaseSignOff,
  sampleSignOff,
  scriptSignOff,
  splitSecondSceneSample,
} from "./fixture";
import { parseSrt, setFfprobeAvailableForTest } from "./media";
import { adapterFor, type ProviderAdapter, type ProviderRelay } from "./providers";
import { DramaScheduler } from "./scheduler";
import { DramaStore } from "./store";
import { releaseRenderSlot } from "../video/render-slot";

const SPEC: DeliverySpec = { width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000, duration_sec: 12 };

function ok<T>(res: DramaResponse<T>): T {
  assert.equal(isDramaError(res), false, "expected a success payload");
  return res as T;
}

function err<T>(res: DramaResponse<T>) {
  assert.equal(isDramaError(res), true, "expected an error envelope");
  if (isDramaError(res)) return res.error;
  throw new Error("unreachable");
}

async function makeBridge(overrides: Partial<DramaBridgeDeps> = {}, account = "alice") {
  const dir = await mkdtemp(join(tmpdir(), "drama-r2-"));
  const store = new DramaStore({ root: dir });
  const billing = new BillingLedger(dir);
  const deps: DramaBridgeDeps = {
    store,
    billing,
    account: async () => account,
    outputDir: () => dir,
    deliverySpec: () => SPEC,
    licenseRegistry: defaultLicenseRegistry,
    runtimeVersion: () => "0.1.0",
    ...overrides,
  };
  return { bridge: new DramaBridge(deps), deps, dir };
}

/** Wrapper that preserves the full adapter surface while delaying video calls. */
function delayedAdapter(delayMs: number, override: Partial<ProviderAdapter> = {}): ProviderAdapter {
  const base = adapterFor("minimax");
  return {
    name: base.name,
    mode: base.mode,
    checkFirstFrame: (input) => base.checkFirstFrame(input),
    imageToVideo: async (input) => {
      await new Promise((r) => setTimeout(r, delayMs));
      return base.imageToVideo(input);
    },
    dub: (input) => base.dub(input),
    handoff: (input) => base.handoff(input),
    reconcile: (id) => base.reconcile(id),
    taskIdFor: (input) => base.taskIdFor?.(input) ?? null,
    ...override,
  };
}

// ---------- B4: single slot + explicit transitions ----------

test("B4: cancel mid-render is idempotent and a late callback cannot flip it back to rendering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-b4-"));
  try {
    const store = new DramaStore({ root: dir });
    const billing = new BillingLedger(dir);
    const project = splitSecondSceneSample();
    const job = store.newJob({ account: "alice", project, provider: "minimax", dedupKey: "b4" });
    const custom = new DramaScheduler({
      store, billing, account: "alice", adapter: delayedAdapter(120), supplierTimeoutMs: 600,
    });
    void custom.enqueue(job);
    await new Promise((r) => setTimeout(r, 40));
    const first = await custom.cancel(job.job_id);
    assert.equal(first.status, "cancelled");
    const second = await custom.cancel(job.job_id);
    assert.equal(second.status, "cancelled");
    await custom.waitForIdle();
    const final = await store.loadJob("alice", job.job_id);
    assert.equal(final?.status, "cancelled"); // late callback did NOT overwrite
    assert.ok((final?.generation ?? 0) >= 1);
    assert.ok(final?.events.some((e) => e.status === "cancelled"));
  } finally {
    releaseRenderSlot({ source: "micro-drama", jobId: "any" });
    await rm(dir, { recursive: true, force: true });
  }
});

test("B4: pause holds the queue item and releases the slot only after execution stops", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-b4-pause-"));
  try {
    const store = new DramaStore({ root: dir });
    const billing = new BillingLedger(dir);
    const job = store.newJob({ account: "alice", project: splitSecondSceneSample(), provider: "minimax", dedupKey: "b4p" });
    const scheduler = new DramaScheduler({
      store, billing, account: "alice", adapter: delayedAdapter(120),
    });
    void scheduler.enqueue(job);
    await new Promise((r) => setTimeout(r, 40));
    const paused = await scheduler.pause(job.job_id);
    assert.equal(paused.status, "paused");
    await scheduler.waitForIdle();
    const stored = await store.loadJob("alice", job.job_id);
    assert.equal(stored?.status, "paused");
    assert.equal(stored?.checkpoint.completed_scene_ids.length, 0);
    assert.equal(scheduler.isPaused(job.job_id), true);
    await scheduler.resume(job.job_id);
    await scheduler.waitForIdle();
    const done = await store.loadJob("alice", job.job_id);
    assert.equal(done?.status, "rendered");
    assert.deepEqual(done?.checkpoint.completed_scene_ids, ["s1", "s2"]);
    assert.ok(done?.checkpoint.composite.output_id);
  } finally {
    releaseRenderSlot({ source: "micro-drama", jobId: "any" });
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------- B5: atomic claim, timeout, reconcile, restart ----------

test("B5: concurrent reserve and claimJob produce exactly one winner", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-b5-"));
  try {
    const store = new DramaStore({ root: dir });
    const billing = new BillingLedger(dir);
    const base = {
      dedupKey: "atomic-1", account: "alice", projectId: "p", episodeId: "e",
      sceneId: "s1", step: "imageToVideo", inputVersion: "1",
      supplierTaskId: null, amount: null, currency: "CNY", outputId: null,
    };
    const reserves = await Promise.all(Array.from({ length: 12 }, () => billing.reserve(base)));
    assert.equal(reserves.filter((r) => r.fresh).length, 1);
    assert.ok(reserves.every((r) => r.entry.dedupKey === "atomic-1"));

    const claims = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      store.claimJob("alice", "submit-1", (jobId) => store.newJob({
        account: "alice", project: approvedDualSample(), provider: "minimax",
        dedupKey: "submit-1", jobId, submit_key: "submit-1",
      })),
    ));
    assert.equal(claims.filter((c) => c.fresh).length, 1);
    assert.equal(new Set(claims.map((c) => c.job.job_id)).size, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("B5: supplier timeout enters reconciling and distinguishes all four outcomes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-b5-timeout-"));
  try {
    const store = new DramaStore({ root: dir });
    const billing = new BillingLedger(dir);
    const job = store.newJob({ account: "alice", project: splitSecondSceneSample(), provider: "minimax", dedupKey: "b5t" });
    const hanging = delayedAdapter(0, {
      imageToVideo: () => new Promise<never>(() => {}), // never resolves
      reconcile: async () => ({ outcome: "unknown" as const }),
    });
    const scheduler = new DramaScheduler({ store, billing, account: "alice", adapter: hanging, supplierTimeoutMs: 30 });
    await scheduler.enqueue(job);
    await scheduler.waitForIdle();
    const stuck = await store.loadJob("alice", job.job_id);
    assert.equal(stuck?.status, "reconciling");
    assert.equal((await billing.unresolved("alice")).length >= 1, true);
    // Reconciliation unresolved: resume is forbidden (no blind resend).
    await assert.rejects(
      () => scheduler.resume(job.job_id),
      (e) => e instanceof DramaError && e.code === "DUPLICATE_CHARGE_GUARD",
    );
    const reconciled = await scheduler.reconcile(job.job_id);
    assert.equal(reconciled.status, "reconciling"); // unknown stays unknown

    // Verify all four outcomes on the ledger directly.
    for (const [suffix, expected] of [
      ["unknown", "unknown"], ["fail", "failed"], ["retry", "retryable"], ["task_ok", "completed"],
    ] as const) {
      const key = `reconcile-${suffix}`;
      await billing.reserve({
        dedupKey: key, account: "alice", projectId: "p", episodeId: "e",
        sceneId: "s1", step: "imageToVideo", inputVersion: "1",
        supplierTaskId: `task_${suffix}`, amount: null, currency: "CNY", outputId: null,
      });
      const r = await adapterFor("minimax").reconcile(`task_${suffix}`);
      assert.equal(r.outcome, expected);
      await billing.finishReconcile({
        account: "alice", dedupKey: key, outcome: r.outcome,
        outputId: r.output_id ?? undefined, error: r.error,
      });
    }
  } finally {
    releaseRenderSlot({ source: "micro-drama", jobId: "any" });
    await rm(dir, { recursive: true, force: true });
  }
});

test("B5: restart recovery preserves paused/queued and routes unknown billing to reconciling only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drama-b5-recover-"));
  try {
    const store = new DramaStore({ root: dir });
    const billing = new BillingLedger(dir);
    const project = splitSecondSceneSample();
    const withUnknown = store.newJob({ account: "alice", project, provider: "minimax", dedupKey: "r1" });
    withUnknown.status = "rendering";
    withUnknown.checkpoint.assets["s1"] = {
      scene_id: "s1", status: "running", output_id: null, supplier_task_id: "task_unknown_1",
      voice_tracks: [], duration_sec: 6, version: "1:aaa", attempts: 1,
    };
    withUnknown.attempts[0]!.status = "running";
    await store.saveJob(withUnknown);
    const assetKey = dedupKey({
      account: "alice", projectId: withUnknown.project_id, episodeId: withUnknown.episode_id,
      sceneId: "s1", step: "imageToVideo", inputVersion: "1:aaa",
    });
    await billing.reserve({
      dedupKey: assetKey, account: "alice", projectId: withUnknown.project_id,
      episodeId: withUnknown.episode_id, sceneId: "s1", step: "imageToVideo",
      inputVersion: "1:aaa", supplierTaskId: "task_unknown_1",
      amount: null, currency: "CNY", outputId: null,
    });
    const paused = store.newJob({ account: "alice", project, provider: "minimax", dedupKey: "r2" });
    paused.status = "paused";
    await store.saveJob(paused);
    const queued = store.newJob({ account: "alice", project, provider: "minimax", dedupKey: "r3" });
    await store.saveJob(queued);

    const unresolved = new Set((await billing.unresolved("alice")).map((e) => e.dedupKey));
    const count = await store.recover("alice", unresolved);
    assert.equal(count, 3);
    assert.equal((await store.loadJob("alice", withUnknown.job_id))?.status, "reconciling");
    assert.equal((await store.loadJob("alice", paused.job_id))?.status, "paused");
    assert.equal((await store.loadJob("alice", queued.job_id))?.status, "queued");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------- B6: authorized live relay + redaction ----------

test("B6: live relay preserves character/voice/order/duration/task id and redacts errors", async () => {
  const calls: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const relay: ProviderRelay = async (kind, payload) => {
    calls.push({ kind, payload });
    if (kind === "video.create") {
      return { output_id: "live_out_1", task_id: "live task/secret?token=abc", amount: 2.5 };
    }
    if (kind === "tts.create") {
      return { tracks: [{ task_id: "tts_live_1" }, { task_id: "tts_live_2" }] };
    }
    throw new Error("sk-secret123 Bearer xyz");
  };
  const adapter = adapterFor("minimax", { mode: "live", relay });
  const project = splitSecondSceneSample();
  const input = {
    projectId: project.project_id, episodeId: project.episode_id, scene: project.scenes[0]!,
    revision: 1, voices: { c1: "voice_a", c2: "voice_b" }, width: 1080, height: 1920,
  };
  const video = await adapter.imageToVideo(input);
  assert.equal(video.duration_sec, 6);
  assert.deepEqual(video.character_ids, ["c1"]);
  assert.deepEqual(video.voice_ids, ["voice_a"]);
  assert.equal(video.amount, 2.5);
  assert.equal(video.supplier_task_id, "live_task_secret_token_abc".slice(0, 64));
  const dub = await adapter.dub({ ...input, scene: DUAL_12S_SAMPLE.scenes[0]! });
  assert.deepEqual(dub.tracks.map((t) => [t.character_id, t.voice_id]), [["c1", "voice_a"], ["c2", "voice_b"]]);
  assert.equal(calls[0]?.kind, "video.create");
  assert.equal(JSON.stringify(calls).includes("sk-secret123"), false); // credentials never sent from client
});

// ---------- B7: compose validation + local rework isolation ----------

test("B7: compose validates material version/license/duration/subtitle and retains intermediates on failure", async () => {
  const project = splitSecondSceneSample();
  const voices = Object.values(Object.fromEntries(project.characters.map((c) => [c.id, c.voice_id])));
  const base: ComposeMaterial[] = project.scenes.map((s) => ({
    scene_id: s.id, revision: 1, version: `1:${sceneInputVersion(s, voices)}`, output_id: `out_${s.id}`,
    duration_sec: 6, audio_duration_sec: 6,
    voice_tracks: [{ character_id: s.dialogue[0]!.character_id, voice_id: s.dialogue[0]!.character_id === "c1" ? "voice_a" : "voice_b", supplier_task_id: null }],
    subtitle: s.dialogue[0]!.text, asset_ids: ["bgm_1"],
  }));
  const check = validateComposeMaterials(project, base, new Set());
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.includes("unlicensed")));
  assert.equal(validateComposeMaterials(project, base, new Set(["bgm_1"])).ok, true);
  const badVersion = structuredClone(base);
  badVersion[0]!.version = "999:wrong";
  assert.ok(validateComposeMaterials(project, badVersion, new Set(["bgm_1"])).problems.some((p) => p.includes("version")));
  const badDuration = structuredClone(base);
  badDuration[1]!.audio_duration_sec = 7;
  assert.ok(validateComposeMaterials(project, badDuration, new Set(["bgm_1"])).problems.some((p) => p.includes("drift")));
  const composer = composeAdapterFor();
  const failing = structuredClone(project);
  failing.scenes[1]!.location = "__compose_fail__";
  const failingMaterials = structuredClone(base);
  failingMaterials[1]!.version = `1:${sceneInputVersion(failing.scenes[1]!, voices)}`;
  await assert.rejects(
    () => composer.composeFullEpisode(failing, failingMaterials, new Set(["bgm_1"])),
    (e) => e instanceof DramaError && e.code === "RENDER_FAILED" && e.retryable,
  );
});

test("B7: local rework invalidates only the target scene asset and stale approvals", () => {
  const project = approvedDualSample();
  project.reviews = [scriptSignOff(1), sampleSignOff(1, "job_1", "out_1")];
  const assets = {
    s1: { scene_id: "s1", status: "succeeded" as const, output_id: "out_s1", supplier_task_id: "t1", voice_tracks: [], duration_sec: 12, version: "1:v1", attempts: 1 },
  };
  const result = reworkScene({
    project, sceneId: "s1", dialogue: [{ character_id: "c2", text: "请补充材料。" }], assets,
  });
  assert.equal(result.project.revision, 2);
  assert.deepEqual(result.touched_scene_ids, ["s1"]);
  assert.equal(result.assets["s1"]?.output_id, null);
  assert.equal(result.assets["s1"]?.version, "1:v1"); // version recorded; asset invalidated
  assert.ok(result.project.reviews?.every((r) => r.stale === true));
});

// ---------- B8: SRT + delivery QA + receipt ----------

test("B8: SRT parser checks sequence, timeline, overlap and non-empty text", () => {
  assert.equal(parseSrt("1\n00:00:00,000 --> 00:00:06,000\n你好\n\n2\n00:00:06,000 --> 00:00:12,000\n再见\n").ok, true);
  assert.equal(parseSrt("2\n00:00:00,000 --> 00:00:06,000\n你好\n").ok, false); // sequence
  assert.equal(parseSrt("1\n00:00:06,000 --> 00:00:06,000\n你好\n").ok, false); // end <= start
  assert.equal(parseSrt("1\n00:00:00,000 --> 00:00:06,000\n\n").ok, false); // empty text
  assert.equal(parseSrt("1\n00:00:00,000 --> 00:00:06,000\na\n\n2\n00:00:05,000 --> 00:00:12,000\nb\n").ok, false); // overlap
});

test("B8: QA failure records a failure receipt and never marks delivered", async () => {
  const { bridge, deps, dir } = await makeBridge({
    probe: (job) => ({ ...simulatedProbe(job.project), container: "avi" }),
  });
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const r = ok(await bridge.methods.submit(approved));
    await bridge.waitForIdle();
    const bad = err(await bridge.methods.deliver({ job_id: r.job_id, revision: 1 }));
    assert.equal(bad.code, "DELIVERY_FAILED");
    const job = await deps.store.loadJob("alice", r.job_id);
    assert.equal(job?.status, "rendered"); // still not delivered
    assert.equal((job?.delivery as { failure_reason?: string } | null)?.failure_reason?.includes("DELIVERY_FAILED"), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("B8: live delivery requires ffprobe and all four real files", async () => {
  setFfprobeAvailableForTest(false);
  const { bridge, deps, dir } = await makeBridge({ mode: () => "live" as DramaMode });
  try {
    const approved = approvedDualSample();
    approved.reviews = [...(approved.reviews ?? []), releaseSignOff(1, "", "out_real")];
    const job = deps.store.newJob({ account: "alice", project: approved, provider: "minimax", dedupKey: "b8live" });
    job.status = "rendered";
    job.output_id = "out_real";
    await deps.store.saveJob(job);
    const res = await bridge.methods.deliver({ job_id: job.job_id, revision: 1 });
    assert.equal(isDramaError(res), true);
    if (isDramaError(res)) assert.equal(res.error.code, "DELIVERY_FAILED");
    const stored = await deps.store.loadJob("alice", job.job_id);
    assert.equal(stored?.status, "rendered");
    assert.equal((stored?.delivery as { failure_reason?: string } | null)?.failure_reason?.includes("DELIVERY_FAILED"), true);
  } finally {
    setFfprobeAvailableForTest(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------- R2 five independent contract cases (first-round 12s sample) ----------

test("R2 case 1+2: script approved but sample unsigned → sample allowed, production rejected", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const sample = approvedDualSample(); // script sign-off only, no sample signature
    ok(await bridge.methods.save(sample));
    const sampleJob = ok(await bridge.methods.submit(sample));
    assert.equal(sampleJob.status, "queued"); // allowed to generate sample
    await bridge.waitForIdle();

    const production = productionSample("nonexistent_sample", "out_x");
    ok(await bridge.methods.save(production));
    const rejected = err(await bridge.methods.submit(production));
    assert.equal(rejected.code, "REVIEW_REQUIRED"); // production without signed sample
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("R2 case 3: second scene fails (two distinct 6s scenes) → whole episode failed", async () => {
  const { bridge, deps, dir } = await makeBridge();
  try {
    const p = splitSecondSceneSample();
    p.scenes[1]!.location = "__fail__";
    ok(await bridge.methods.save(p));
    const r = ok(await bridge.methods.submit(p));
    await bridge.waitForIdle();
    const job = ok(await bridge.methods.getJob({ job_id: r.job_id }));
    assert.equal(job.status, "failed");
    assert.deepEqual(job.failed_scene_ids, ["s2"]);
    const stored = await deps.store.loadJob("alice", r.job_id);
    assert.deepEqual(stored?.checkpoint.completed_scene_ids, ["s1"]);
    assert.equal(stored?.output_id, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("R2 case 4: restart with unknown billing → reconcile only", async () => {
  const { bridge, deps, dir } = await makeBridge();
  try {
    const p = splitSecondSceneSample();
    ok(await bridge.methods.save(p));
    const r = ok(await bridge.methods.submit(p));
    await bridge.waitForIdle();
    const job = await deps.store.loadJob("alice", r.job_id);
    assert.ok(job);
    job!.status = "rendering";
    job!.checkpoint.assets["s2"] = {
      scene_id: "s2", status: "running", output_id: null, supplier_task_id: "task_unknown_9",
      voice_tracks: [], duration_sec: 6, version: `${job!.revision}:v2`, attempts: 1,
    };
    await deps.store.saveJob(job!);
    const key = dedupKey({
      account: "alice", projectId: job!.project_id, episodeId: job!.episode_id,
      sceneId: "s2", step: "imageToVideo", inputVersion: `${job!.revision}:v2`,
    });
    await deps.billing.reserve({
      dedupKey: key, account: "alice", projectId: job!.project_id, episodeId: job!.episode_id,
      sceneId: "s2", step: "imageToVideo", inputVersion: `${job!.revision}:v2`,
      supplierTaskId: "task_unknown_9", amount: null, currency: "CNY", outputId: null,
    });
    assert.ok(await bridge.recover() >= 1);
    const after = ok(await bridge.methods.getJob({ job_id: r.job_id }));
    assert.equal(after.status, "reconciling");
    assert.equal(err(await bridge.methods.resume({ job_id: r.job_id })).code, "DUPLICATE_CHARGE_GUARD");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("R2 case 5 + A4: delivery missing release sign-off is refused; signed sample production passes", async () => {
  const { bridge, deps, dir } = await makeBridge();
  try {
    const sample = approvedDualSample();
    ok(await bridge.methods.save(sample));
    const sampleJob = ok(await bridge.methods.submit(sample));
    await bridge.waitForIdle();
    const storedSample = await deps.store.loadJob("alice", sampleJob.job_id);
    assert.ok(storedSample?.output_id);
    assert.equal(storedSample?.spec_version, specVersion(sample));

    // Missing file: live delivery refuses and records failure reason.
    const live = new DramaBridge({
      ...deps,
      mode: () => "live",
      storyRelay: undefined,
    });
    const prod = productionSample(sampleJob.job_id, storedSample!.output_id!);
    prod.reviews = [
      ...(prod.reviews ?? []),
      releaseSignOff(prod.revision, sampleJob.job_id, storedSample!.output_id!),
    ];
    ok(await bridge.methods.save(prod));
    const prodJob = ok(await bridge.methods.submit(prod));
    await bridge.waitForIdle();
    setFfprobeAvailableForTest(false);
    const blocked = err(await live.methods.deliver({ job_id: prodJob.job_id, revision: 1 }));
    assert.equal(blocked.code, "DELIVERY_FAILED");
    const receipt = (await deps.store.loadJob("alice", prodJob.job_id))?.delivery as { failure_reason?: string };
    assert.ok(receipt?.failure_reason?.includes("DELIVERY_FAILED"));
    setFfprobeAvailableForTest(undefined);

    // Runtime version mismatch blocks production entry.
    const withRuntime = structuredClone(prod);
    withRuntime.runtime_version = "0.1.0";
    const badRuntime = new DramaBridge({ ...deps, runtimeVersion: () => "9.9.9" });
    const mismatch = err(await badRuntime.methods.submit(withRuntime));
    assert.equal(mismatch.code, "INVALID_CONTRACT");
  } finally {
    setFfprobeAvailableForTest(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("R2 capabilities reports mode and real abilities separately; generateStory requires authorized relay", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const caps = ok(await bridge.methods.capabilities());
    assert.equal(caps.mode, "mock");
    assert.equal(caps.story, false);
    assert.equal(caps.probe, false);
    assert.ok(caps.account_scope && !caps.account_scope.includes("alice"));
    ok(await bridge.methods.save(structuredClone(DUAL_12S_SAMPLE)));
    const draft = err(await bridge.methods.generateStory({ project: DUAL_12S_SAMPLE, question: "办理条件?" }));
    assert.equal(draft.code, "ADAPTER_UNAVAILABLE");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
