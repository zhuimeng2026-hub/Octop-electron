import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BillingLedger } from "./billing";
import { DramaBridge, type DramaBridgeDeps } from "./bridge";
import { DramaError } from "./contract";
import { deliver, reworkScene, runQa, simulatedProbe, defaultLicenseRegistry } from "./delivery";
import { approvedDualSample, DUAL_12S_SAMPLE, sampleChecklist } from "./fixture";
import { DramaStore } from "./store";

async function makeBridge(): Promise<{ bridge: DramaBridge; deps: DramaBridgeDeps; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "drama-b-"));
  const store = new DramaStore({ root: dir });
  const billing = new BillingLedger(dir);
  const deps: DramaBridgeDeps = {
    store,
    billing,
    account: async (token) => (token === "tok_alice" ? "alice" : "bob"),
    outputDir: () => dir,
    deliverySpec: () => ({ width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000 }),
    licenseRegistry: defaultLicenseRegistry,
  };
  return { bridge: new DramaBridge(deps), deps, dir };
}

test("draft submission is refused with REVIEW_REQUIRED", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    await bridge.save("alice", structuredClone(DUAL_12S_SAMPLE));
    await assert.rejects(
      bridge.submit("alice", structuredClone(DUAL_12S_SAMPLE)),
      (e) => e instanceof DramaError && e.code === "REVIEW_REQUIRED",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("approved project submits, renders and is recoverable; duplicate submit is guarded", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    await bridge.save("alice", approved);
    const result = await bridge.submit("alice", approved);
    assert.equal(result.status, "queued");
    assert.equal(result.revision, 1);

    await assert.rejects(
      bridge.submit("alice", approved),
      (e) => e instanceof DramaError && e.code === "DUPLICATE_CHARGE_GUARD",
    );

    // Wait for the async drain to reach rendered.
    await new Promise((r) => setTimeout(r, 250));
    const job = await bridge.getJob("alice", result.job_id);
    assert.equal(job.status, "rendered");
    assert.ok(job.progress > 0 && job.progress <= 1);
    assert.ok(job.output_id);

    // Recovery of a mid-render job marks it retryable.
    const store = new DramaStore({ root: dir });
    const mid = store.newJob({ account: "alice", project: approved, provider: "minimax", dedupKey: "k" });
    mid.status = "rendering";
    await store.saveJob(mid);
    assert.equal(await store.recover("alice"), 1);
    const recovered = await store.loadJob("alice", mid.job_id);
    assert.equal(recovered?.status, "failed");
    assert.equal(recovered?.interrupted, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("account isolation: bob cannot see alice's job", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    await bridge.save("alice", approved);
    const r = await bridge.submit("alice", approved);
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(await bridge.load("bob", approved.project_id, approved.episode_id), null);
    await assert.rejects(
      bridge.getJob("bob", r.job_id),
      (e) => e instanceof DramaError && e.code === "NOT_FOUND",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("local rework bumps revision, returns to script_pending, touches only named scene", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const p = approvedDualSample();
    p.scenes.push({ id: "s2", duration_sec: 0, location: "窗口", dialogue: [] });
    p.duration_sec = 12; // keep the sum valid; s2 intentionally empty
    const next = await bridge.rework("alice", p, "s1", [
      { character_id: "c2", text: "请补充材料。" },
    ]);
    assert.equal(next.revision, 2);
    assert.equal(next.status, "script_pending");
    assert.equal(next.scenes[0]!.dialogue[0]!.text, "请补充材料。");
    assert.equal(next.scenes[0]!.dialogue.length, 1);
    assert.equal(next.scenes[1]!.id, "s2");
    assert.equal(next.render.job_id, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("QA blocks delivery when a used asset is unlicensed", async () => {
  const p = approvedDualSample();
  const probe = simulatedProbe(p);
  probe.usedAssets = ["bgm_1"];
  const qa = runQa(probe, { width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000 }, defaultLicenseRegistry());
  assert.equal(qa.ok, false);
  assert.deepEqual(qa.licenseRequired, ["bgm_1"]);
  assert.throws(
    () => reworkScene({ project: p, sceneId: "missing", dialogue: [] }),
    (e) => e instanceof DramaError && e.code === "INVALID_CONTRACT",
  );
});

test("delivery produces manifest/subtitle/cover/trailer after QA passes", async () => {
  const { bridge, deps, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    await bridge.save("alice", approved);
    const r = await bridge.submit("alice", approved);
    await new Promise((res) => setTimeout(res, 200));
    const job = await (deps.store).loadJob("alice", r.job_id);
    assert.ok(job);
    const pkg = await deliver({
      job,
      outputDir: dir,
      spec: { width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000 },
      licenses: defaultLicenseRegistry(),
      checklist: sampleChecklist(approved),
    });
    assert.equal(pkg.qa.ok, true);
    const kinds = pkg.files.map((f) => f.kind).sort();
    assert.deepEqual(kinds, ["cover", "manifest", "subtitle", "trailer", "video"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
