import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BillingLedger } from "./billing";
import { DramaBridge, type DramaBridgeDeps } from "./bridge";
import { isDramaError, type DramaResponse } from "./contract";
import { deliver, reworkScene, runQa, simulatedProbe, defaultLicenseRegistry } from "./delivery";
import { approvedDualSample, DUAL_12S_SAMPLE, sampleChecklist } from "./fixture";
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
    deliverySpec: () => ({ width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000 }),
    licenseRegistry: defaultLicenseRegistry,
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

test("approved submit → rendered, duplicate guarded, getJob reports progress", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const result = ok(await bridge.methods.submit(approved));
    assert.equal(result.status, "queued");
    assert.equal(result.revision, 1);

    const dup = err(await bridge.methods.submit(approved));
    assert.equal(dup.code, "DUPLICATE_CHARGE_GUARD");

    await new Promise((r) => setTimeout(r, 250));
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
    await new Promise((res) => setTimeout(res, 150));

    // A different shell account resolves to a different isolated store scope.
    const other = new DramaBridge({
      store: new DramaStore({ root: dir }),
      billing: new BillingLedger(dir),
      account: async () => "bob",
      outputDir: () => dir,
      deliverySpec: () => ({ width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000 }),
      licenseRegistry: defaultLicenseRegistry,
    });
    assert.equal(isDramaError(await other.methods.load({ project_id: approved.project_id, episode_id: approved.episode_id })), true);
    const missing = err(await other.methods.getJob({ job_id: r.job_id }));
    assert.equal(missing.code, "INVALID_CONTRACT"); // A's mapping for "not found"
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancel of a rendered job returns a RENDER_FAILED-style envelope path or cancelled result", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const r = ok(await bridge.methods.submit(approved));
    await new Promise((res) => setTimeout(res, 200));
    const cancelled = ok(await bridge.methods.cancel({ job_id: r.job_id }));
    assert.equal(cancelled.status, "cancelled");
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
    const next = await bridge.reworkFor(p, "s1", [{ character_id: "c2", text: "请补充材料。" }]);
    assert.equal(next.revision, 2);
    assert.equal(next.status, "script_pending");
    assert.equal(next.scenes[0]!.dialogue[0]!.text, "请补充材料。");
    assert.equal(next.scenes[1]!.id, "s2");
    assert.equal(next.render.job_id, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("QA blocks delivery when a used asset is unlicensed", () => {
  const p = approvedDualSample();
  const probe = simulatedProbe(p);
  probe.usedAssets = ["bgm_1"];
  const qa = runQa(probe, { width: 1080, height: 1920, fps: 25, minBitrateKbps: 4000 }, defaultLicenseRegistry());
  assert.equal(qa.ok, false);
  assert.deepEqual(qa.licenseRequired, ["bgm_1"]);
  assert.throws(
    () => reworkScene({ project: p, sceneId: "missing", dialogue: [] }),
    (e) => (e as { code?: string }).code === "INVALID_CONTRACT",
  );
});

test("delivery produces manifest/subtitle/cover/trailer/video after QA passes", async () => {
  const { bridge, deps, dir } = await makeBridge();
  try {
    const approved = approvedDualSample();
    ok(await bridge.methods.save(approved));
    const r = ok(await bridge.methods.submit(approved));
    await new Promise((res) => setTimeout(res, 200));
    const job = await deps.store.loadJob("alice", r.job_id);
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

test("all five bridge methods resolve (never reject) even on invalid input", async () => {
  const { bridge, dir } = await makeBridge();
  try {
    const results = await Promise.all([
      bridge.methods.save(null as never),
      bridge.methods.load({ project_id: "", episode_id: "" }),
      bridge.methods.submit(null as never),
      bridge.methods.getJob({ job_id: "missing" }),
      bridge.methods.cancel({ job_id: "missing" }),
    ]);
    for (const r of results) assert.equal(isDramaError(r), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
