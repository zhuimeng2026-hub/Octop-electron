import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isDramaError,
  type DramaJob,
  type DramaPolicyFact,
  type DramaProject,
  type DramaResponse,
  type DramaError,
} from "../../utils/desktopBridge";
import {
  cleanupLegacyDramaStorage,
  dramaAccountKey,
  dramaStorageKey,
  isStaleDramaResponse,
} from "./account";
import {
  batchIdempotencyKey,
  createMemoryBatchLedger,
  runDramaBatch,
  type DramaBatchRunOptions,
} from "./batch";
import { createProjectFromTemplate, defaultTemplate } from "./fixtures";
import { createMockDramaBridge } from "./mockBridge";
import {
  buildStoryGeneration,
  CURRENT_POLICY_VERSION,
  validatePolicyContent,
  validateStoryProvenance,
} from "./validation";
import {
  applyDelivered,
  applyEditorSave,
  applyJobResult,
  applyReviewAction,
  applyRevisionBump,
  createDeliveryReceipt,
  hasRenderedSample,
  hasStageApproval,
  isJobResultForProject,
  prepareSubmitProject,
  sampleApproved,
} from "./workflow";
import { loadWorkspace, saveWorkspace, workspaceStorageKey } from "./workspace";
import { projectKey } from "./types";

function errorOf<T>(response: DramaResponse<T>): DramaError {
  if (!isDramaError(response)) {
    throw new Error("Expected a drama error envelope");
  }
  return response.error;
}

function makeProject(
  overrides: Partial<DramaProject> = {},
  options: { invalidFacts?: boolean; sourceVersion?: string } = {},
): DramaProject {
  const template = defaultTemplate();
  const base = createProjectFromTemplate({
    template,
    kind: "standalone",
    title: "政策服务一分钟",
    project_id: "prj_r2_001",
    episode_id: "ep_001",
  });
  const facts = (base.policy_facts ?? []).map((fact) => {
    const next: DramaPolicyFact = {
      ...fact,
      status: "verified",
      verified_by: "tester",
      verified_at: "2026-12-22T00:00:00.000Z",
      source_version: options.sourceVersion ?? CURRENT_POLICY_VERSION,
    };
    if (options.invalidFacts) {
      next.source_url = undefined;
      next.source_fingerprint = undefined;
    }
    return next;
  });
  const withFacts: DramaProject = { ...base, policy_facts: facts };
  const generation = buildStoryGeneration(
    withFacts,
    facts,
    "mock",
    "2026-12-22T01:00:00.000Z",
  );
  return {
    ...withFacts,
    story_generation: generation,
    status: "script_pending",
    ...overrides,
  };
}

function approveStage(
  project: DramaProject,
  stage: "business" | "script" | "sample" | "release",
): DramaProject {
  const result = applyReviewAction(project, {
    stage,
    decision: "approved",
    comment: "ok",
    signed_by: `signer-${stage}`,
    template: defaultTemplate(),
  });
  if ("error" in result) {
    throw new Error(`${stage} approval failed: ${result.error.message}`);
  }
  return result.project;
}

async function submitPrepared(
  bridge: ReturnType<typeof createMockDramaBridge>,
  prepared: DramaProject,
) {
  const saved = await bridge.save(prepared);
  if (isDramaError(saved)) throw new Error(saved.error.message);
  const job = await bridge.submit(prepared);
  if (isDramaError(job)) throw new Error(job.error.message);
  const queued: DramaProject = {
    ...prepared,
    status: "queued",
    render: {
      ...prepared.render,
      job_id: job.job_id,
      attempt: prepared.render.attempt + 1,
      status: job.status,
      progress: job.progress,
      output_id: job.output_id,
      failed_scene_ids: job.failed_scene_ids,
      mode: job.mode,
    },
  };
  await bridge.save(queued);
  return { project: queued, job };
}

async function advanceJob(
  bridge: ReturnType<typeof createMockDramaBridge>,
  project: DramaProject,
  jobId: string,
): Promise<DramaProject> {
  let current = project;
  for (let index = 0; index < 12; index += 1) {
    const job = await bridge.getJob({ job_id: jobId });
    if (isDramaError(job)) throw new Error(job.error.message);
    current = applyJobResult(current, job);
    if (
      job.status === "rendered" ||
      job.status === "failed" ||
      job.status === "cancelled"
    ) {
      break;
    }
  }
  await bridge.save(current);
  return current;
}

async function renderSample(
  bridge: ReturnType<typeof createMockDramaBridge>,
  project: DramaProject,
): Promise<{ project: DramaProject; jobId: string }> {
  const prepared = prepareSubmitProject(project, "sample");
  if ("error" in prepared) throw new Error(prepared.error.message);
  const { project: queued, job } = await submitPrepared(
    bridge,
    prepared.project,
  );
  const rendered = await advanceJob(bridge, queued, job.job_id);
  return { project: rendered, jobId: job.job_id };
}

async function renderProduction(
  bridge: ReturnType<typeof createMockDramaBridge>,
  project: DramaProject,
): Promise<{ project: DramaProject; jobId: string }> {
  const prepared = prepareSubmitProject(project, "production");
  if ("error" in prepared) throw new Error(prepared.error.message);
  const { project: queued, job } = await submitPrepared(
    bridge,
    prepared.project,
  );
  const rendered = await advanceJob(bridge, queued, job.job_id);
  return { project: rendered, jobId: job.job_id };
}

async function fullDeliveredFlow(account = "user-1") {
  const bridge = createMockDramaBridge(account);
  let project = makeProject();
  await bridge.save(project);
  project = approveStage(project, "business");
  project = approveStage(project, "script");
  await bridge.save(project);
  const sample = await renderSample(bridge, project);
  project = approveStage(sample.project, "sample");
  await bridge.save(project);
  const production = await renderProduction(bridge, project);
  project = approveStage(production.project, "release");
  await bridge.save(project);
  const deliverResult = await bridge.deliver({
    job_id: production.jobId,
    revision: project.revision,
  });
  if (isDramaError(deliverResult)) throw new Error(deliverResult.error.message);
  const receipt = createDeliveryReceipt(
    project,
    deliverResult,
    production.jobId,
    project.revision,
    "2026-12-22T02:00:00.000Z",
  );
  if ("error" in receipt) throw new Error(receipt.error.message);
  project = applyDelivered(project, receipt.receipt);
  await bridge.save(project);
  return {
    bridge,
    project,
    sampleJobId: sample.jobId,
    productionJobId: production.jobId,
  };
}

function batchHarness(
  accountKey: string,
  projects: DramaProject[],
  bridge: ReturnType<typeof createMockDramaBridge>,
  options: {
    operation: DramaBatchRunOptions["operation"];
    params: DramaBatchRunOptions["params"];
    ledger?: ReturnType<typeof createMemoryBatchLedger>;
    currentAccount?: () => string;
    overrideCurrent?: (key: string) => DramaProject | null;
  },
) {
  const store = new Map(
    projects.map((project) => [projectKey(project), project]),
  );
  let updates = 0;
  const ledger = options.ledger ?? createMemoryBatchLedger();
  const run = () =>
    runDramaBatch({
      operation: options.operation,
      accountKey,
      projects,
      template: defaultTemplate(),
      bridge,
      params: options.params,
      ledger,
      getCurrentAccountKey: options.currentAccount ?? (() => accountKey),
      getCurrentProject:
        options.overrideCurrent ?? ((key) => store.get(key) ?? null),
      updateProject: (next, baseRevision) => {
        updates += 1;
        const current = store.get(projectKey(next));
        if (!current || current.revision !== baseRevision) {
          return { ok: false, reason: "Project revision changed" };
        }
        store.set(projectKey(next), next);
        return { ok: true };
      },
    });
  return { store, ledger, run, updates: () => updates };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("A4 review order, sample binding and delivery receipt", () => {
  it("requires a rendered sample before sample sign-off and binds version/revision/signer/time", async () => {
    const bridge = createMockDramaBridge("user-1");
    let project = makeProject();
    project = approveStage(project, "business");
    project = approveStage(project, "script");
    await bridge.save(project);
    const early = applyReviewAction(project, {
      stage: "sample",
      decision: "approved",
      comment: "early",
      signed_by: "signer-sample",
      template: defaultTemplate(),
    });
    expect("error" in early && early.error.code).toBe("REVIEW_REQUIRED");

    const sample = await renderSample(bridge, project);
    expect(hasRenderedSample(sample.project)).toBe(true);
    expect(sample.project.last_sample?.job_id).toBe(sample.jobId);
    expect(sample.project.last_sample?.sample_version).toBe(1);
    const approved = approveStage(sample.project, "sample");
    expect(approved.status).toBe("approved");
    const record = (approved.reviews ?? []).find(
      (item) => item.stage === "sample" && item.decision === "approved",
    );
    expect(record).toBeTruthy();
    expect(record?.sample_version).toBe(1);
    expect(record?.sample_job_id).toBe(sample.jobId);
    expect(record?.sample_output_id).toBe(
      sample.project.last_sample?.output_id,
    );
    expect(record?.revision).toBe(approved.revision);
    expect(record?.signed_by).toBe("signer-sample");
    expect(record?.signed_at).toBeTruthy();
    expect(approved.confirmed_checklist?.length).toBeGreaterThan(0);
  });

  it("invalidates old signatures immediately on sample regeneration, content edit and rework", async () => {
    const { project: approvedProject, sampleJobId } = await (async () => {
      const bridge = createMockDramaBridge("user-1");
      let project = makeProject();
      await bridge.save(project);
      project = approveStage(project, "business");
      project = approveStage(project, "script");
      await bridge.save(project);
      const sample = await renderSample(bridge, project);
      project = approveStage(sample.project, "sample");
      await bridge.save(project);
      return { project, sampleJobId: sample.jobId };
    })();
    expect(sampleApproved(approvedProject)).toBe(true);

    const regenerated = prepareSubmitProject(approvedProject, "sample");
    expect("project" in regenerated).toBe(true);
    if ("project" in regenerated) {
      expect(regenerated.project.sample_version).toBe(2);
      expect(hasRenderedSample(regenerated.project)).toBe(false);
      expect(sampleApproved(regenerated.project)).toBe(false);
      expect(regenerated.project.confirmed_checklist).toBeUndefined();
      expect(
        (regenerated.project.reviews ?? [])
          .filter((item) => item.stage === "sample" || item.stage === "release")
          .every((item) => item.stale === true),
      ).toBe(true);
    }

    const edited: DramaProject = {
      ...approvedProject,
      scenes: approvedProject.scenes.map((scene, index) =>
        index === 0 ? { ...scene, subtitle: "改版后的字幕" } : scene,
      ),
    };
    const savedEdit = applyEditorSave(approvedProject, edited);
    expect(savedEdit.revision).toBe(approvedProject.revision + 1);
    expect(savedEdit.status).toBe("script_pending");
    expect(savedEdit.last_sample).toBeUndefined();
    expect(savedEdit.confirmed_checklist).toBeUndefined();
    expect(savedEdit.delivery_receipt).toBeUndefined();
    expect((savedEdit.reviews ?? []).every((item) => item.stale === true)).toBe(
      true,
    );
    expect(hasStageApproval(savedEdit, "sample")).toBe(false);
    expect(sampleApproved(savedEdit)).toBe(false);

    const rework = applyRevisionBump(approvedProject, ["s1"]);
    expect("project" in rework).toBe(true);
    if ("project" in rework) {
      expect(rework.project.revision).toBe(approvedProject.revision + 1);
      expect(rework.project.rework_scene_ids).toEqual(["s1"]);
      expect(rework.project.last_sample).toBeUndefined();
      expect(
        (rework.project.reviews ?? []).every((item) => item.stale === true),
      ).toBe(true);
    }
    expect(sampleJobId).toBeTruthy();
  });

  it("requires a signed sample for production, a production render for release and a traceable receipt", async () => {
    const bridge = createMockDramaBridge("user-1");
    let project = makeProject();
    await bridge.save(project);
    const earlyProduction = prepareSubmitProject(project, "production");
    expect("error" in earlyProduction && earlyProduction.error.code).toBe(
      "REVIEW_REQUIRED",
    );

    project = approveStage(project, "business");
    project = approveStage(project, "script");
    await bridge.save(project);
    const sample = await renderSample(bridge, project);
    project = approveStage(sample.project, "sample");
    await bridge.save(project);
    const preparedProduction = prepareSubmitProject(project, "production");
    expect("project" in preparedProduction).toBe(true);
    if ("project" in preparedProduction) {
      expect(preparedProduction.project.sample_job_id).toBe(sample.jobId);
      expect(preparedProduction.project.sample_version).toBe(1);
      expect(preparedProduction.project.sample_output_id).toBe(
        project.last_sample?.output_id,
      );
    }

    const releaseBeforeProduction = applyReviewAction(project, {
      stage: "release",
      decision: "approved",
      comment: "early",
      signed_by: "signer-release",
      template: defaultTemplate(),
    });
    expect("error" in releaseBeforeProduction).toBe(true);
    if ("error" in releaseBeforeProduction) {
      expect(releaseBeforeProduction.error.code).toBe("REVIEW_REQUIRED");
    }

    const production = await renderProduction(bridge, project);
    const releaseApproved = approveStage(production.project, "release");
    expect(releaseApproved.status).toBe("final_review");
    expect(releaseApproved.delivery_receipt).toBeUndefined();

    const deliverBeforeRelease = await createMockDramaBridge("user-1").deliver({
      job_id: production.jobId,
      revision: releaseApproved.revision,
    });
    expect(isDramaError(deliverBeforeRelease)).toBe(true);

    await bridge.save(releaseApproved);
    const deliverResult = await bridge.deliver({
      job_id: production.jobId,
      revision: releaseApproved.revision,
    });
    expect(isDramaError(deliverResult)).toBe(false);
    if (!isDramaError(deliverResult)) {
      expect(deliverResult.files.length).toBeGreaterThan(0);
      const receipt = createDeliveryReceipt(
        releaseApproved,
        deliverResult,
        production.jobId,
        releaseApproved.revision,
        "2026-12-22T02:00:00.000Z",
      );
      expect("receipt" in receipt).toBe(true);
      if ("receipt" in receipt) {
        expect(receipt.receipt.revision).toBe(releaseApproved.revision);
        expect(receipt.receipt.job_id).toBe(production.jobId);
        expect(receipt.receipt.output_id).toBe(
          releaseApproved.render.output_id,
        );
        expect(receipt.receipt.sample_job_id).toBe(sample.jobId);
        expect(receipt.receipt.sample_version).toBe(1);
        expect(receipt.receipt.sample_output_id).toBe(
          releaseApproved.last_sample?.output_id,
        );
        expect(receipt.receipt.review_record_ids.length).toBe(4);
        expect(receipt.receipt.receipt_hash).toContain("fnv1a-");
        const delivered = applyDelivered(releaseApproved, receipt.receipt);
        expect(delivered.status).toBe("delivered");
        expect(delivered.delivery_receipt?.manifest_id).toBe(
          deliverResult.manifest_id,
        );
      }
    }
  });
});

describe("A5 account isolation and stale async boundaries", () => {
  it("namespaces workspace storage per account and cleans legacy unscoped caches", () => {
    const workspaceA = loadWorkspace("user-a");
    workspaceA.template.duration_sec = 30;
    saveWorkspace(workspaceA, "user-a");
    expect(workspaceStorageKey("user-a")).not.toBe(
      workspaceStorageKey("user-b"),
    );
    expect(loadWorkspace("user-b").template.duration_sec).toBe(60);
    expect(loadWorkspace("user-a").template.duration_sec).toBe(30);

    window.localStorage.setItem("octop.microDrama.workspace.v1", "legacy");
    window.localStorage.setItem("octop.microDrama.bridge.v1", "legacy");
    cleanupLegacyDramaStorage();
    expect(
      window.localStorage.getItem("octop.microDrama.workspace.v1"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("octop.microDrama.bridge.v1"),
    ).toBeNull();
    expect(dramaStorageKey("base", "user-a")).toContain("user-a");
    expect(dramaAccountKey({ id: 7, username: "alice" })).toBe("user-7");
  });

  it("isolates mock bridge projects, jobs and story generation per account", async () => {
    const bridgeA = createMockDramaBridge("user-a");
    const bridgeB = createMockDramaBridge("user-b");
    const project = makeProject();
    const saved = await bridgeA.save(project);
    expect(isDramaError(saved)).toBe(false);
    const loadB = await bridgeB.load({
      project_id: project.project_id,
      episode_id: project.episode_id,
    });
    expect(errorOf(loadB).code).toBe("INVALID_CONTRACT");

    const generationB = await bridgeB.generateStory({
      project,
      question: "问题",
    });
    expect(isDramaError(generationB)).toBe(true);
    const generationA = await bridgeA.generateStory({
      project,
      question: "问题",
    });
    expect(isDramaError(generationA)).toBe(false);
    if (!isDramaError(generationA)) {
      expect(generationA.revision).toBe(project.revision);
      expect(
        generationA.scenes.some((scene) => (scene.fact_ids ?? []).length > 0),
      ).toBe(true);
    }
    const submitB = await bridgeB.submit(project);
    expect(isDramaError(submitB)).toBe(true);
  });

  it("rejects stale revisions and stale account/project/job responses", async () => {
    const bridge = createMockDramaBridge("user-a");
    const project = makeProject();
    await bridge.save(project);
    const newer = { ...project, revision: project.revision + 1, title: "new" };
    await bridge.save(newer);
    const staleSave = await bridge.save(project);
    expect(errorOf(staleSave).code).toBe("INVALID_CONTRACT");

    const staleGeneration = await bridge.generateStory({
      project,
      question: "问题",
    });
    expect(errorOf(staleGeneration).code).toBe("INVALID_CONTRACT");

    const base = {
      accountKey: "user-a",
      projectKey: projectKey(project),
      revision: 2,
      jobId: "job_1",
    };
    expect(isStaleDramaResponse(base, { ...base })).toBe(false);
    expect(isStaleDramaResponse(base, { ...base, accountKey: "user-b" })).toBe(
      true,
    );
    expect(isStaleDramaResponse(base, { ...base, projectKey: "other" })).toBe(
      true,
    );
    expect(isStaleDramaResponse(base, { ...base, revision: 1 })).toBe(true);
    expect(isStaleDramaResponse(base, { ...base, jobId: "job_2" })).toBe(true);
  });
});

describe("A6 real story source/version gate", () => {
  it("keeps missing or version-mismatched sources in fact_pending and blocks review/render", async () => {
    const base = makeProject();
    const missingFacts = makeProject({}, { invalidFacts: true });
    expect(validatePolicyContent(missingFacts)?.code).toBe("FACT_UNVERIFIED");
    const savedMissing = applyEditorSave(base, missingFacts);
    expect(savedMissing.status).toBe("fact_pending");
    expect(validateStoryProvenance(missingFacts)?.code).toBe("FACT_UNVERIFIED");
    const missingReview = applyReviewAction(missingFacts, {
      stage: "business",
      decision: "approved",
      comment: "ok",
      signed_by: "signer",
      template: defaultTemplate(),
    });
    expect("error" in missingReview && missingReview.error.code).toBe(
      "FACT_UNVERIFIED",
    );

    const oldVersion = makeProject({}, { sourceVersion: "policy-2025-01" });
    expect(validatePolicyContent(oldVersion)?.code).toBe("FACT_UNVERIFIED");
    expect(oldVersion.story_generation?.validation_result).toBe("invalid");
    expect(applyEditorSave(base, oldVersion).status).toBe("fact_pending");
    const oldReview = applyReviewAction(oldVersion, {
      stage: "business",
      decision: "approved",
      comment: "ok",
      signed_by: "signer",
      template: defaultTemplate(),
    });
    expect("error" in oldReview).toBe(true);

    const bridge = createMockDramaBridge("user-a");
    await bridge.save(missingFacts);
    const submit = await bridge.submit(missingFacts);
    expect(errorOf(submit).code).toBe("FACT_UNVERIFIED");
  });

  it("records source URL/fingerprint, generated time, source version and validation result", async () => {
    const bridge = createMockDramaBridge("user-a");
    const project = makeProject();
    await bridge.save(project);
    const generated = await bridge.generateStory({
      project,
      question: "办理需要哪些材料？",
    });
    expect(isDramaError(generated)).toBe(false);
    const generation = buildStoryGeneration(
      project,
      project.policy_facts ?? [],
      "mock",
      "2026-12-22T03:00:00.000Z",
    );
    expect(generation.validation_result).toBe("valid");
    expect(generation.generated_at).toBe("2026-12-22T03:00:00.000Z");
    expect(generation.source_version).toBe(CURRENT_POLICY_VERSION);
    expect(generation.source_fingerprint || generation.source_url).toBeTruthy();
    expect(
      validateStoryProvenance({ ...project, story_generation: generation }),
    ).toBeNull();

    const changedSource: DramaProject = {
      ...project,
      policy_facts: (project.policy_facts ?? []).map((fact, index) =>
        index === 0
          ? { ...fact, source_fingerprint: "fixture://changed#sha256:deadbeef" }
          : fact,
      ),
    };
    expect(validateStoryProvenance(changedSource)?.code).toBe(
      "FACT_UNVERIFIED",
    );
    expect(applyEditorSave(project, changedSource).status).toBe("fact_pending");
  });
});

describe("A7 real preview and audit records", () => {
  it("returns a real playback URL for rendered output and rejects cancelled/expired previews", async () => {
    const fillRect = vi.fn();
    const fillText = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      fillRect,
      fillText,
      fillStyle: "",
      font: "",
    } as unknown as CanvasRenderingContext2D);
    const captureDescriptor = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      "captureStream",
    );
    Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", {
      configurable: true,
      value: () => ({ getTracks: () => [{ stop: vi.fn() }] }),
    });
    const createObjectURL = vi.fn(() => "blob:mock-preview");
    const originalCreateObjectURL = (
      URL as unknown as { createObjectURL?: unknown }
    ).createObjectURL;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.ondataavailable?.({
          data: new Blob(["video"], { type: "video/webm" }),
        });
      }
      stop() {
        this.onstop?.();
      }
    }
    vi.stubGlobal(
      "MediaRecorder",
      FakeMediaRecorder as unknown as typeof MediaRecorder,
    );

    try {
      const bridge = createMockDramaBridge("user-a");
      let project = makeProject();
      await bridge.save(project);
      project = approveStage(project, "business");
      project = approveStage(project, "script");
      await bridge.save(project);
      const sample = await renderSample(bridge, project);
      const preview = await bridge.preview({
        job_id: sample.jobId,
        revision: sample.project.revision,
      });
      expect(isDramaError(preview)).toBe(false);
      if (!isDramaError(preview)) {
        expect(preview.playback_url).toBe("blob:mock-preview");
        expect(preview.output_id).toBe(sample.project.render.output_id);
      }

      const bumped = applyRevisionBump(sample.project);
      expect("project" in bumped).toBe(true);
      if ("project" in bumped) {
        await bridge.save(bumped.project);
        const expired = await bridge.preview({
          job_id: sample.jobId,
          revision: sample.project.revision,
        });
        expect(errorOf(expired).code).toBe("RENDER_FAILED");

        let next = approveStage(bumped.project, "business");
        next = approveStage(next, "script");
        await bridge.save(next);
        const prepared = prepareSubmitProject(next, "sample");
        expect("project" in prepared).toBe(true);
        if ("project" in prepared) {
          const { job } = await submitPrepared(bridge, prepared.project);
          const cancelled = await bridge.cancel({ job_id: job.job_id });
          expect(isDramaError(cancelled)).toBe(false);
          const cancelledPreview = await bridge.preview({
            job_id: job.job_id,
            revision: next.revision,
          });
          expect(errorOf(cancelledPreview).code).toBe("RENDER_FAILED");
        }
      }
      expect(fillRect).toHaveBeenCalled();
    } finally {
      if (captureDescriptor) {
        Object.defineProperty(
          HTMLCanvasElement.prototype,
          "captureStream",
          captureDescriptor,
        );
      } else {
        delete (
          HTMLCanvasElement.prototype as unknown as Record<string, unknown>
        ).captureStream;
      }
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: originalCreateObjectURL,
      });
    }
  });

  it("keeps failed/cancelled/stale job results auditable without overwriting newer state", () => {
    const project: DramaProject = {
      ...makeProject(),
      render: {
        ...makeProject().render,
        job_id: "job_live",
        status: "rendering",
        revision: undefined,
      } as DramaProject["render"],
    };
    const failedJob: DramaJob = {
      job_id: "job_live",
      status: "failed",
      revision: project.revision,
      progress: 0.5,
      output_id: null,
      mode: "mock",
      purpose: "sample",
      sample_version: 1,
      failed_scene_ids: ["s2"],
    };
    const failedProject = applyJobResult(
      project,
      failedJob,
      "2026-12-22T04:00:00.000Z",
    );
    expect(failedProject.status).toBe("failed");
    expect(failedProject.render.failed_scene_ids).toEqual(["s2"]);
    expect(failedProject.outputs?.[0].status).toBe("failed");
    expect(failedProject.outputs?.[0].failed_scene_ids).toEqual(["s2"]);
    expect(failedProject.outputs?.[0].error).toContain("s2");

    const staleJob: DramaJob = {
      ...failedJob,
      job_id: "job_old",
      status: "rendered",
      output_id: "out_old",
    };
    expect(isJobResultForProject(project, staleJob)).toBe(false);
    expect(applyJobResult(project, staleJob)).toBe(project);

    const revisionJob: DramaJob = {
      ...failedJob,
      revision: project.revision + 1,
    };
    expect(applyJobResult(project, revisionJob)).toBe(project);
  });
});

describe("A8 batch operations, partial failures and idempotency", () => {
  it("returns per-item results for batch submit and never summarizes partial failure as success", async () => {
    const bridge = createMockDramaBridge("user-a");
    const valid = makeProject({
      project_id: "prj_batch_1",
      episode_id: "ep_001",
    });
    const signed = approveStage(approveStage(valid, "business"), "script");
    await bridge.save(signed);
    const invalid = makeProject(
      { project_id: "prj_batch_2", episode_id: "ep_002" },
      { invalidFacts: true },
    );
    await bridge.save(invalid);
    const harness = batchHarness("user-a", [signed, invalid], bridge, {
      operation: "submit",
      params: { purpose: "sample" },
    });
    const result = await harness.run();
    expect(result.summary.total).toBe(2);
    expect(result.summary.succeeded).toBe(1);
    expect(result.summary.failed).toBe(1);
    expect(result.summary.all_succeeded).toBe(false);
    expect(result.summary.partial_failure).toBe(true);
    expect(result.results[0].status).toBe("succeeded");
    expect(result.results[0].project_id).toBe("prj_batch_1");
    expect(result.results[0].episode_id).toBe("ep_001");
    expect(result.results[0].revision).toBe(1);
    expect(result.results[0].state).toBe("queued");
    expect(result.results[1].status).toBe("failed");
    expect(result.results[1].project_id).toBe("prj_batch_2");
    expect(result.results[1].error?.code).toBe("FACT_UNVERIFIED");
    expect(result.results[1].retryable).toBe(false);
    expect(result.results[1].reason).toBeTruthy();
    expect(harness.store.get("prj_batch_1::ep_001")?.status).toBe("queued");
  });

  it("reports per-item QUEUE_BUSY failure for a second batch submit", async () => {
    const bridge = createMockDramaBridge("user-a");
    const first = approveStage(
      approveStage(
        makeProject({ project_id: "prj_q_1", episode_id: "ep_001" }),
        "business",
      ),
      "script",
    );
    const second = approveStage(
      approveStage(
        makeProject({ project_id: "prj_q_2", episode_id: "ep_001" }),
        "business",
      ),
      "script",
    );
    await bridge.save(first);
    await bridge.save(second);
    const harness = batchHarness("user-a", [first, second], bridge, {
      operation: "submit",
      params: { purpose: "sample" },
    });
    const result = await harness.run();
    expect(result.summary.succeeded).toBe(1);
    expect(result.summary.failed).toBe(1);
    expect(result.results[1].status).toBe("failed");
    expect(result.results[1].error?.code).toBe("QUEUE_BUSY");
    expect(result.results[1].retryable).toBe(true);
  });

  it("batch review returns success and failure per item with revision/state/retryable reason", async () => {
    const bridge = createMockDramaBridge("user-a");
    const ready = approveStage(
      makeProject({ project_id: "prj_rv_1" }),
      "business",
    );
    const blocked = makeProject({ project_id: "prj_rv_2" });
    await bridge.save(ready);
    await bridge.save(blocked);
    const harness = batchHarness("user-a", [ready, blocked], bridge, {
      operation: "review",
      params: { stage: "script", decision: "approved", comment: "batch" },
    });
    const result = await harness.run();
    expect(result.results[0].status).toBe("succeeded");
    expect(result.results[0].state).toBe("review_pending");
    expect(result.results[0].revision).toBe(ready.revision);
    expect(result.results[1].status).toBe("failed");
    expect(result.results[1].error?.code).toBe("REVIEW_REQUIRED");
    expect(result.results[1].retryable).toBe(false);
    expect(harness.store.get("prj_rv_1::ep_001")?.status).toBe(
      "review_pending",
    );
    expect(result.summary.partial_failure).toBe(true);
  });

  it("batch rework bumps revision and rejects cross-version or cross-account items", async () => {
    const bridge = createMockDramaBridge("user-a");
    const current = approveStage(
      makeProject({ project_id: "prj_rw_1" }),
      "business",
    );
    const stale = makeProject({ project_id: "prj_rw_2" });
    const newer: DramaProject = { ...stale, revision: stale.revision + 1 };
    const harness = batchHarness("user-a", [current, stale], bridge, {
      operation: "rework",
      params: {},
      overrideCurrent: (key) =>
        key === projectKey(stale)
          ? newer
          : key === projectKey(current)
          ? current
          : null,
    });
    const result = await harness.run();
    expect(result.results[0].status).toBe("succeeded");
    expect(result.results[0].resulting_revision).toBe(current.revision + 1);
    expect(result.results[1].status).toBe("failed");
    expect(result.results[1].reason).toContain("revision changed");
    expect(result.results[1].retryable).toBe(true);

    const accountChanged = batchHarness("user-a", [current], bridge, {
      operation: "rework",
      params: {},
      currentAccount: () => "user-b",
    });
    const aborted = await accountChanged.run();
    expect(aborted.results[0].status).toBe("failed");
    expect(aborted.results[0].reason).toContain("Account changed");
    expect(aborted.results[0].retryable).toBe(true);
    expect(accountChanged.updates()).toBe(0);
  });

  it("batch cancel and export return per-item results and isolate account jobs", async () => {
    const bridge = createMockDramaBridge("user-a");
    let active = makeProject({ project_id: "prj_c_1" });
    await bridge.save(active);
    active = approveStage(approveStage(active, "business"), "script");
    await bridge.save(active);
    const prepared = prepareSubmitProject(active, "sample");
    if ("error" in prepared) throw new Error(prepared.error.message);
    const { project: queued, job } = await submitPrepared(
      bridge,
      prepared.project,
    );
    const idle = makeProject({ project_id: "prj_c_2" });
    await bridge.save(idle);
    const bridgeB = createMockDramaBridge("user-b");
    expect(errorOf(await bridgeB.cancel({ job_id: job.job_id })).code).toBe(
      "INVALID_CONTRACT",
    );

    const cancelHarness = batchHarness("user-a", [queued, idle], bridge, {
      operation: "cancel",
      params: {},
    });
    const cancelled = await cancelHarness.run();
    expect(cancelled.results[0].status).toBe("succeeded");
    expect(cancelled.results[0].state).toBe("cancelled");
    expect(cancelHarness.store.get("prj_c_1::ep_001")?.status).toBe(
      "cancelled",
    );
    expect(
      cancelHarness.store.get("prj_c_1::ep_001")?.outputs?.[0].status,
    ).toBe("cancelled");
    expect(cancelled.results[1].status).toBe("failed");
    expect(cancelled.results[1].retryable).toBe(false);
    expect(cancelled.summary.partial_failure).toBe(true);

    const exportHarness = batchHarness("user-a", [idle], bridge, {
      operation: "export",
      params: {},
    });
    const exported = await exportHarness.run();
    expect(exported.results[0].status).toBe("succeeded");
    expect(exported.results[0].state).toBe("exported");
    const payload = exported.results[0].export_payload as {
      account_key: string;
      project: DramaProject;
    };
    expect(payload.account_key).toBe("user-a");
    expect(payload.project.project_id).toBe(idle.project_id);
  });

  it("replays repeated batch clicks idempotently and keys by account/revision/params", async () => {
    const bridge = createMockDramaBridge("user-a");
    const project = makeProject();
    await bridge.save(project);
    const ledger = createMemoryBatchLedger();
    const harness = batchHarness("user-a", [project], bridge, {
      operation: "export",
      params: {},
      ledger,
    });
    const first = await harness.run();
    expect(first.results[0].status).toBe("succeeded");
    expect(first.results[0].idempotent_replay).toBeUndefined();
    const second = await harness.run();
    expect(second.results[0].status).toBe("succeeded");
    expect(second.results[0].idempotent_replay).toBe(true);
    expect(second.results[0].export_payload).toEqual(
      first.results[0].export_payload,
    );

    const keyA = batchIdempotencyKey("export", "user-a", project, {});
    const keyB = batchIdempotencyKey("export", "user-b", project, {});
    const keyR = batchIdempotencyKey(
      "export",
      "user-a",
      { ...project, revision: project.revision + 1 },
      {},
    );
    const keyParams = batchIdempotencyKey("review", "user-a", project, {
      stage: "script",
      decision: "approved",
    });
    expect(new Set([keyA, keyB, keyR, keyParams]).size).toBe(4);
  });
});

describe("A4 delivered flow smoke", () => {
  it("reaches delivered only through a traceable receipt in mock dev flow", async () => {
    const flow = await fullDeliveredFlow("user-1");
    expect(flow.project.status).toBe("delivered");
    expect(flow.project.delivery_receipt?.job_id).toBe(flow.productionJobId);
    expect(flow.project.delivery_receipt?.sample_job_id).toBe(flow.sampleJobId);
    expect(flow.project.delivery_receipt?.review_record_ids.length).toBe(4);
  });
});

describe("R2 contract scenarios for the content side", () => {
  it("exposes capabilities with an empty scope when unauthenticated", async () => {
    const anonymous = await createMockDramaBridge().capabilities();
    expect(isDramaError(anonymous)).toBe(false);
    if (!isDramaError(anonymous)) {
      expect(anonymous.mode).toBe("mock");
      expect(anonymous.account_scope).toBe("");
      expect(
        [
          anonymous.story,
          anonymous.video,
          anonymous.tts,
          anonymous.compose,
          anonymous.probe,
        ].every(Boolean),
      ).toBe(true);
    }
    const scoped = await createMockDramaBridge("user-a").capabilities();
    expect(isDramaError(scoped)).toBe(false);
    if (!isDramaError(scoped)) expect(scoped.account_scope).toBe("user-a");
  });

  it("allows sample after script sign-off but rejects production before sample sign-off", async () => {
    const bridge = createMockDramaBridge("user-a");
    const project = approveStage(
      approveStage(makeProject({ project_id: "prj_contract_1" }), "business"),
      "script",
    );
    await bridge.save(project);
    const preparedSample = prepareSubmitProject(project, "sample");
    expect("project" in preparedSample).toBe(true);
    if ("project" in preparedSample) {
      expect(preparedSample.project.purpose).toBe("sample");
      expect(preparedSample.project.sample_version).toBe(1);
      const { job } = await submitPrepared(bridge, preparedSample.project);
      expect(job.purpose).toBe("sample");
      expect(job.status).toBe("queued");
    }

    const other = approveStage(
      approveStage(makeProject({ project_id: "prj_contract_2" }), "business"),
      "script",
    );
    await bridge.save(other);
    const denied = prepareSubmitProject(other, "production");
    expect("error" in denied && denied.error.code).toBe("REVIEW_REQUIRED");
    const direct = await bridge.submit({ ...other, purpose: "production" });
    expect(errorOf(direct).code).toBe("REVIEW_REQUIRED");
  });

  it("marks a 12s two-scene episode failed when the second scene fails and keeps the audit", async () => {
    const template = { ...defaultTemplate(), duration_sec: 12, shot_count: 2 };
    const base = createProjectFromTemplate({
      template,
      kind: "standalone",
      title: "第二镜失败",
      project_id: "prj_contract_12s",
      episode_id: "ep_001",
    });
    const facts = (base.policy_facts ?? []).map((fact) => ({
      ...fact,
      status: "verified" as const,
      verified_by: "tester",
      verified_at: "2026-12-22T00:00:00.000Z",
      source_version: CURRENT_POLICY_VERSION,
    }));
    const withFacts: DramaProject = { ...base, policy_facts: facts };
    const project: DramaProject = {
      ...withFacts,
      story_generation: buildStoryGeneration(
        withFacts,
        facts,
        "mock",
        "2026-12-22T01:00:00.000Z",
      ),
      status: "script_pending",
    };
    expect(
      project.scenes.map((scene) => [scene.id, scene.duration_sec]),
    ).toEqual([
      ["s1", 6],
      ["s2", 6],
    ]);
    const bridge = createMockDramaBridge("user-a");
    const signed = approveStage(approveStage(project, "business"), "script");
    await bridge.save(signed);
    const prepared = prepareSubmitProject(signed, "sample");
    if (!("project" in prepared)) {
      throw new Error("Expected a prepared sample submission");
    }
    const { project: queued, job } = await submitPrepared(
      bridge,
      prepared.project,
    );
    const failedJob: DramaJob = {
      ...job,
      status: "failed",
      progress: 0.5,
      output_id: null,
      failed_scene_ids: ["s2"],
    };
    const failed = applyJobResult(
      queued,
      failedJob,
      "2026-12-22T02:00:00.000Z",
    );
    expect(failed.status).toBe("failed");
    expect(failed.last_sample).toBeUndefined();
    expect(failed.render.failed_scene_ids).toEqual(["s2"]);
    expect(failed.outputs?.[0].status).toBe("failed");
    expect(failed.outputs?.[0].failed_scene_ids).toEqual(["s2"]);
    expect(failed.outputs?.[0].error).toContain("s2");
    expect(hasRenderedSample(failed)).toBe(false);
  });

  it("blocks resubmission while a job is reconciling and rejects delivery without files", async () => {
    const base = makeProject({ project_id: "prj_contract_recon" });
    const reconciling: DramaProject = {
      ...base,
      status: "rendering",
      purpose: "sample",
      render: {
        ...base.render,
        job_id: "job_recon",
        status: "reconciling",
        attempt: 1,
        progress: 0.5,
      },
    };
    const blocked = prepareSubmitProject(reconciling, "sample");
    expect("error" in blocked && blocked.error.message).toContain(
      "already active",
    );

    const flow = await fullDeliveredFlow("user-contract");
    const missingFiles = createDeliveryReceipt(
      flow.project,
      { manifest_id: "manifest_empty", files: [] },
      flow.productionJobId,
      flow.project.revision,
    );
    expect("error" in missingFiles && missingFiles.error.code).toBe(
      "DELIVERY_FAILED",
    );
    const ok = createDeliveryReceipt(
      flow.project,
      { manifest_id: "manifest_ok", files: ["final.mp4"] },
      flow.productionJobId,
      flow.project.revision,
    );
    expect("receipt" in ok).toBe(true);
  });
});
