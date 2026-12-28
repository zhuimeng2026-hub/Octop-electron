/**
 * The `dramaV1` desktop bridge — B's implementation of the R2 shared contract.
 *
 * Public surface: the five legacy method-style calls plus R2's `capabilities`,
 * `generateStory`, `pause`, `resume`, `preview` and `deliver`, each resolving
 * to a `DramaResponse<T>` envelope (never rejecting).
 *
 * Ownership rules:
 * - The account is resolved inside the shell from the registered device
 *   session; the page supplies no token and can never claim another tenant.
 * - Production entry re-checks three facts before any real rendering:
 *   runtime version vs project version, review signature vs final sample and
 *   revision, and account/project/output tenant scope.
 * - No credentials are held here. Live adapters and story generation go
 *   through an injected authorized relay; when absent, they are unavailable.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { detectFfprobe } from "./media";
import { BillingLedger } from "./billing";
import {
  cloneProject,
  DramaError,
  dedupKey,
  isDramaError,
  redactErrorText,
  specVersion,
  validateApprovalChain,
  validateProject,
  type DramaCapabilities,
  type DramaJobResult,
  type DramaMode,
  type DramaProject,
  type DramaResponse,
  type DramaStoryDraft,
} from "./contract";
import {
  deliver,
  reworkScene,
  type DeliveryPackage,
  type DeliverySpec,
  type LicenseRegistry,
  type MediaProbe,
  type RealMediaFiles,
} from "./delivery";
import { DramaScheduler, jobResult } from "./scheduler";
import { DramaStore, type DramaJobRecord } from "./store";
import type { ProviderRelay } from "./providers";
import { logDrama } from "./drama-log";

/** Authorized LLM relay for `generateStory` (B implements IPC + relay only). */
export type StoryRelay = (payload: {
  project: DramaProject;
  question: string;
}) => Promise<DramaStoryDraft>;

/** Structural slice of dependencies; lets the bridge be unit tested without Electron. */
export interface DramaBridgeDeps {
  store: DramaStore;
  billing: BillingLedger;
  /** Resolve the current account id inside the shell. */
  account(): Promise<string>;
  /** Stable non-credential identifier for capabilities(); "" when unauthenticated. */
  accountScope?(): Promise<string>;
  /** Portable output root for delivery files. */
  outputDir(): string;
  deliverySpec(): DeliverySpec;
  licenseRegistry(): LicenseRegistry;
  onUpdated?: (job: DramaJobRecord) => void;
  /** Runtime version used for the production-entry version check. */
  runtimeVersion?(): string;
  /** Authorization mode resolved inside the shell (default mock). */
  mode?(): DramaMode | Promise<DramaMode>;
  /** Authorized supplier relay; no credentials in the desktop client. */
  relay?: ProviderRelay;
  /** Authorized LLM story relay; absent in dev mode. */
  storyRelay?: StoryRelay;
  /** Resolve real MP4/cover/trailer/SRT files for a live delivery. */
  realFiles?(job: DramaJobRecord): Promise<RealMediaFiles> | RealMediaFiles;
  /** Optional real probe override for tests / shell integration. */
  probe?(job: DramaJobRecord): Promise<MediaProbe> | MediaProbe;
}

/** Full R2 `dramaV1` bridge shape (old five + six new methods). */
export interface DramaV1Methods {
  capabilities(): Promise<DramaResponse<DramaCapabilities>>;
  generateStory(key: { project: DramaProject; question: string }): Promise<DramaResponse<DramaStoryDraft>>;
  save(project: DramaProject): Promise<DramaResponse<DramaProject>>;
  load(key: { project_id: string; episode_id: string }): Promise<DramaResponse<DramaProject>>;
  submit(project: DramaProject): Promise<DramaResponse<DramaJobResult>>;
  getJob(key: { job_id: string }): Promise<DramaResponse<DramaJobResult>>;
  cancel(key: { job_id: string }): Promise<DramaResponse<DramaJobResult>>;
  pause(key: { job_id: string }): Promise<DramaResponse<DramaJobResult>>;
  resume(key: { job_id: string }): Promise<DramaResponse<DramaJobResult>>;
  preview(key: { job_id: string; revision: number }): Promise<DramaResponse<{ playback_url: string; output_id: string }>>;
  deliver(key: { job_id: string; revision: number }): Promise<DramaResponse<{ manifest_id: string; files: string[] }>>;
}

/** One scheduler per account — the render slot is process-wide, jobs are account-scoped. */
export class DramaBridge {
  private readonly schedulers = new Map<string, DramaScheduler>();
  private readonly deps: DramaBridgeDeps;

  constructor(deps: DramaBridgeDeps) {
    this.deps = deps;
  }

  /** The object mounted as `window.octopDesktop.dramaV1`. */
  get methods(): DramaV1Methods {
    return {
      capabilities: () => this.guard("capabilities", () => this.capabilitiesFor()),
      generateStory: (key) => this.guard("generateStory", () => this.generateStoryFor(key)),
      save: (project) => this.guard("save", () => this.saveFor(undefined, project)),
      load: (key) => this.guard("load", () => this.loadFor(undefined, key)),
      submit: (project) => this.guard("submit", () => this.submitFor(undefined, project)),
      getJob: (key) => this.guard("getJob", () => this.getJobFor(undefined, key)),
      cancel: (key) => this.guard("cancel", () => this.cancelFor(undefined, key)),
      pause: (key) => this.guard("pause", () => this.pauseFor(key)),
      resume: (key) => this.guard("resume", () => this.resumeFor(key)),
      preview: (key) => this.guard("preview", () => this.previewFor(key)),
      deliver: (key) => this.guard("deliver", () => this.deliverFor(key)),
    };
  }

  /** Wrap a core call so it never rejects: failures become the error envelope. */
  private async guard<T>(op: string, fn: () => Promise<T>): Promise<DramaResponse<T>> {
    try {
      return await fn();
    } catch (error) {
      const drama = error instanceof DramaError
        ? error
        : new DramaError("RENDER_FAILED", `internal drama error: ${redactErrorText(String(error))}`, true);
      const detail = redactErrorText(
        error instanceof Error && error.message ? error.message : drama.message,
      );
      logDrama("error", `bridge.${op}_failed`, detail, {
        code: drama.code,
        retryable: drama.retryable,
        trace_id: drama.trace_id,
      });
      return { error: drama.toBody() };
    }
  }

  private async resolveMode(): Promise<DramaMode> {
    return this.deps.mode ? await this.deps.mode() : "mock";
  }

  private async account(): Promise<string> {
    return this.deps.account();
  }

  private schedulerFor(account: string, mode: DramaMode): DramaScheduler {
    let s = this.schedulers.get(account);
    if (!s) {
      s = new DramaScheduler({
        store: this.deps.store,
        billing: this.deps.billing,
        account,
        mode,
        relay: this.deps.relay,
        licensedAssets: () => this.deps.licenseRegistry().licensed,
        onUpdated: this.deps.onUpdated,
      });
      this.schedulers.set(account, s);
    }
    return s;
  }

  // ---- R2 capability + story relay ----

  async capabilitiesFor(): Promise<DramaCapabilities> {
    const mode = await this.resolveMode();
    const account = await this.account();
    const unauthenticated = !account || account === "local-offline";
    const scope = unauthenticated
      ? ""
      : (this.deps.accountScope
          ? await this.deps.accountScope()
          : createHash("sha256").update(account, "utf8").digest("hex").slice(0, 16));
    if (mode === "unavailable") {
      return { mode, account_scope: scope, story: false, video: false, tts: false, compose: false, probe: false };
    }
    if (mode === "live") {
      const hasRelay = Boolean(this.deps.relay);
      return {
        mode,
        account_scope: scope,
        story: Boolean(this.deps.storyRelay),
        video: hasRelay,
        tts: hasRelay,
        compose: hasRelay,
        probe: await detectFfprobe(),
      };
    }
    // Mock/dev: booleans describe the local dev adapters, not a real supplier.
    return { mode, account_scope: scope, story: false, video: true, tts: true, compose: true, probe: false };
  }

  async generateStoryFor(key: {
    project?: DramaProject;
    question?: string;
  }): Promise<DramaStoryDraft> {
    const project = key?.project;
    const question = key?.question;
    if (!project || typeof question !== "string" || !question.trim()) {
      throw new DramaError("INVALID_CONTRACT", "project and question are required", false);
    }
    const problems = validateProject(project);
    if (problems.length) throw new DramaError("INVALID_CONTRACT", problems.join("; "), false);
    const account = await this.account();
    const saved = await this.deps.store.loadProject(account, project.project_id, project.episode_id);
    if (!saved || saved.revision !== project.revision) {
      throw new DramaError("INVALID_CONTRACT", "stale project revision; draft discarded", false);
    }
    if (saved.status !== "draft" && saved.status !== "fact_pending" && saved.status !== "script_pending") {
      throw new DramaError("REVIEW_REQUIRED", "story may only backfill a draft", false);
    }
    if (!this.deps.storyRelay) {
      throw new DramaError("ADAPTER_UNAVAILABLE", "no authorized story relay; mock cannot fabricate policy sources", true);
    }
    const result = await this.deps.storyRelay({ project: saved, question });
    // Stale result protection: only backfill current account/project/episode/revision.
    if (result.revision !== saved.revision || !Array.isArray(result.scenes) ||
        result.scenes.some((s) => !Array.isArray(s.fact_ids))) {
      throw new DramaError("INVALID_CONTRACT", "stale or malformed story result discarded", false);
    }
    const next = cloneProject(saved);
    next.outline = result.outline;
    next.scenes = result.scenes;
    await this.deps.store.saveProject(account, next);
    return result;
  }

  // ---- Core logic (account-explicit for testability; shell account always wins) ----

  async saveFor(_token: string | undefined, project: DramaProject): Promise<DramaProject> {
    const problems = validateProject(project);
    if (problems.length) throw new DramaError("INVALID_CONTRACT", problems.join("; "), false);
    const account = await this.account();
    const version = await this.deps.store.saveProject(account, project);
    return version.project;
  }

  async loadFor(
    _token: string | undefined,
    key: { project_id: string; episode_id: string },
  ): Promise<DramaProject> {
    if (!key || !key.project_id || !key.episode_id) {
      throw new DramaError("INVALID_CONTRACT", "project_id/episode_id required", false);
    }
    const account = await this.account();
    const found = await this.deps.store.loadProject(account, key.project_id, key.episode_id);
    if (!found) throw new DramaError("INVALID_CONTRACT", "Project not found", false);
    return found;
  }

  /**
   * Submit an approved project to the render queue. Re-checks the SAVED version,
   * approval chain, runtime version and tenant scope. Same-version duplicate
   * submission resolves atomically to the existing job (idempotent).
   */
  async submitFor(_token: string | undefined, project: DramaProject): Promise<DramaJobResult> {
    const problems = validateProject(project);
    if (problems.length) throw new DramaError("INVALID_CONTRACT", problems.join("; "), false);
    const account = await this.account();
    const mode = await this.resolveMode();

    // Production-entry check 1: runtime version vs project version.
    const runtime = this.deps.runtimeVersion?.();
    if (project.runtime_version && runtime && project.runtime_version !== runtime) {
      throw new DramaError("INVALID_CONTRACT", "project runtime version does not match this shell", false);
    }
    // Authoritative copy is what was saved; a stale/missing revision is refused.
    const saved = await this.deps.store.loadProject(account, project.project_id, project.episode_id);
    if (!saved || saved.revision !== project.revision) {
      throw new DramaError("REVIEW_REQUIRED", "Submit must match the saved approved revision", false);
    }
    if (saved.spec_version && saved.spec_version !== specVersion(saved)) {
      throw new DramaError("INVALID_CONTRACT", "project spec_version does not match its content", false);
    }
    const purpose = project.purpose ?? "sample"; // legacy client: sample only
    if (saved.policy_facts?.some((f) => f.status !== "verified")) {
      throw new DramaError("FACT_UNVERIFIED", "a policy fact is not verified", false);
    }

    // Production-entry check 3: sample job tenant/project/series/spec scope.
    let sample: { job_id: string; output_id: string | null; revision: number; series_id: string; spec_version: string } | null = null;
    if (purpose === "production" || saved.sample_job_id) {
      if (!saved.sample_job_id) {
        throw new DramaError("REVIEW_REQUIRED", "signed sample_job_id is required for production", false);
      }
      const sampleJob = await this.deps.store.loadJob(account, saved.sample_job_id);
      if (!sampleJob) {
        throw new DramaError("REVIEW_REQUIRED", "signed sample_job_id is required for production", false);
      }
      if (sampleJob.account !== account ||
          sampleJob.project_id !== saved.project_id ||
          sampleJob.project.series_id !== saved.series_id) {
        throw new DramaError("INVALID_CONTRACT", "sample_job_id is outside this account/project/series", false);
      }
      sample = {
        job_id: sampleJob.job_id,
        output_id: sampleJob.output_id,
        revision: sampleJob.revision,
        series_id: sampleJob.project.series_id,
        spec_version: sampleJob.spec_version || specVersion(sampleJob.project),
      };
    }

    // Production-entry check 2: review signature binds to final sample + revision.
    const approvalProblems = validateApprovalChain({ project: saved, purpose, sample });
    if (approvalProblems.length) {
      throw new DramaError("REVIEW_REQUIRED", approvalProblems.join("; "), false);
    }

    const submitKey = dedupKey({
      account,
      projectId: saved.project_id,
      episodeId: saved.episode_id,
      sceneId: "*",
      step: "submit",
      inputVersion: `${saved.revision}:${purpose}:${specVersion(saved)}:${saved.sample_job_id ?? ""}`,
    });
    const toRender = cloneProject(saved);
    toRender.status = "queued";
    toRender.render.attempt += 1;
    const { job, fresh } = await this.deps.store.claimJob(account, submitKey, (jobId) =>
      this.deps.store.newJob({
        account,
        project: toRender,
        provider: toRender.render.provider,
        dedupKey: submitKey,
        jobId,
        mode,
        purpose,
        sample_job_id: saved.sample_job_id ?? null,
        spec_version: specVersion(saved),
        submit_key: submitKey,
      }),
    );
    if (!fresh) {
      if (job.revision !== saved.revision || job.account !== account || job.project_id !== saved.project_id) {
        throw new DramaError("DUPLICATE_CHARGE_GUARD", "submit key belongs to a different version", false);
      }
      return jobResult(job); // idempotent: same-version duplicate returns the existing job
    }
    const scheduler = this.schedulerFor(account, mode);
    await scheduler.enqueue(job);
    logDrama("info", "bridge.submitted", undefined, {
      job_id: job.job_id,
      project_id: saved.project_id,
      episode_id: saved.episode_id,
      revision: saved.revision,
      provider: job.provider,
    });
    return jobResult(job);
  }

  async getJobFor(_token: string | undefined, key: { job_id: string }): Promise<DramaJobResult> {
    if (!key || !key.job_id) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const job = await this.scopedJob(key.job_id);
    return jobResult(job);
  }

  async cancelFor(_token: string | undefined, key: { job_id: string }): Promise<DramaJobResult> {
    if (!key || !key.job_id) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const job = await this.scopedJob(key.job_id);
    return jobResult(await this.schedulerFor(job.account, job.mode).cancel(key.job_id));
  }

  async pauseFor(key: { job_id: string }): Promise<DramaJobResult> {
    if (!key || !key.job_id) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const job = await this.scopedJob(key.job_id);
    return jobResult(await this.schedulerFor(job.account, job.mode).pause(key.job_id));
  }

  async resumeFor(key: { job_id: string }): Promise<DramaJobResult> {
    if (!key || !key.job_id) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const job = await this.scopedJob(key.job_id);
    return jobResult(await this.schedulerFor(job.account, job.mode).resume(key.job_id));
  }

  /** Read-only authorized playback URL; never exposes a filesystem path. */
  async previewFor(key: { job_id: string; revision: number }): Promise<{ playback_url: string; output_id: string }> {
    if (!key || !key.job_id || !Number.isInteger(key.revision)) {
      throw new DramaError("INVALID_CONTRACT", "job_id and revision are required", false);
    }
    const job = await this.scopedJob(key.job_id);
    if (job.revision !== key.revision) {
      throw new DramaError("INVALID_CONTRACT", "preview revision does not match job", false);
    }
    if ((job.status !== "rendered" && job.status !== "delivered") || !job.output_id) {
      throw new DramaError("INVALID_CONTRACT", "job has no rendered output to preview", false);
    }
    if (!job.playback_token) {
      job.playback_token = randomBytes(16).toString("hex");
      job.updatedAt = Date.now();
      await this.deps.store.saveJob(job);
    }
    return {
      playback_url: `octop-desktop://drama/preview/${job.job_id}?rev=${job.revision}&token=${job.playback_token}`,
      output_id: job.output_id,
    };
  }

  /**
   * QA-gated delivery. Requires release sign-off in live mode and a passing
   * probe + SRT check; returns a receipt-backed manifest. Never sets
   * `delivered` without a real delivery receipt.
   */
  async deliverFor(key: { job_id: string; revision: number }): Promise<{ manifest_id: string; files: string[] }> {
    if (!key || !key.job_id || !Number.isInteger(key.revision)) {
      throw new DramaError("INVALID_CONTRACT", "job_id and revision are required", false);
    }
    const job = await this.scopedJob(key.job_id);
    if (job.revision !== key.revision) {
      throw new DramaError("INVALID_CONTRACT", "delivery revision does not match job", false);
    }
    if (job.status === "delivered" && job.delivery) {
      const receipt = job.delivery as { manifest_id: string; files: Array<{ filename: string }> };
      return { manifest_id: receipt.manifest_id, files: receipt.files.map((f) => f.filename) };
    }
    if (job.status !== "rendered") {
      throw new DramaError("DELIVERY_FAILED", "job is not rendered", true);
    }
    const mode = await this.resolveMode();
    if (mode === "live") {
      const sample = job.sample_job_id ? await this.deps.store.loadJob(job.account, job.sample_job_id) : null;
      const approvalProblems = validateApprovalChain({
        // The submitted snapshot's status is `queued`; validate the approval
        // recorded for its source version, not the current runtime status.
        project: { ...job.project, status: "approved" },
        purpose: job.purpose,
        sample: sample ? {
          job_id: sample.job_id,
          output_id: sample.output_id,
          revision: sample.revision,
          series_id: sample.project.series_id,
          spec_version: sample.spec_version || specVersion(sample.project),
        } : null,
        stage: "release",
        finalOutputId: job.output_id,
      });
      if (approvalProblems.length) {
        throw new DramaError("REVIEW_REQUIRED", approvalProblems.join("; "), false);
      }
    }
    try {
      const pkg = await this.deliverJob(job, mode);
      job.delivery = pkg.receipt;
      if (mode === "live" && pkg.qa.ok) {
        job.status = "delivered";
        job.updatedAt = Date.now();
        this.deps.store.pushEvent(job, "delivered", `manifest ${pkg.receipt.manifest_id}`);
      }
      await this.deps.store.saveJob(job);
      this.deps.onUpdated?.(job);
      return { manifest_id: pkg.receipt.manifest_id, files: pkg.files.map((f) => f.filename) };
    } catch (error) {
      const e = error instanceof DramaError ? error : new DramaError("DELIVERY_FAILED", "delivery failed", true);
      await this.recordFailureReceipt(job, mode, e.code, e.message);
      throw e;
    }
  }

  /** B-only extension (not in A's five methods): one-scene local rework. */
  async reworkFor(
    project: DramaProject,
    sceneId: string,
    rawDialogue: unknown,
  ): Promise<DramaProject> {
    try {
      if (!sceneId) throw new DramaError("INVALID_CONTRACT", "scene_id required", false);
      if (!Array.isArray(rawDialogue)) throw new DramaError("INVALID_CONTRACT", "dialogue must be an array", false);
      const dialogue = rawDialogue.map((d) => {
        const r = d && typeof d === "object" ? (d as Record<string, unknown>) : {};
        return { character_id: asString(r["character_id"]), text: asString(r["text"]) };
      });
      const account = await this.account();
      const saved = await this.deps.store.loadProject(account, project.project_id, project.episode_id);
      if (!saved || saved.revision !== project.revision) {
        throw new DramaError("INVALID_CONTRACT", "rework must target the saved revision", false);
      }
      const result = reworkScene({ project: saved, sceneId, dialogue });
      await this.deps.store.saveProject(account, result.project);
      logDrama("info", "bridge.reworked", undefined, {
        project_id: result.project.project_id,
        episode_id: result.project.episode_id,
        scene_id: sceneId,
        revision: result.project.revision,
      });
      return result.project;
    } catch (error) {
      logDrama("error", "bridge.rework_failed", error, {
        project_id: project.project_id,
        episode_id: project.episode_id,
        scene_id: sceneId,
      });
      throw error;
    }
  }

  /** B-only extension: export + QA a rendered job. */
  async deliveryFor(jobId: string): Promise<DeliveryPackage> {
    try {
      if (!jobId) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
      const job = await this.scopedJob(jobId);
      const pkg = await this.deliverJob(job, await this.resolveMode());
      logDrama("info", "bridge.delivered", undefined, {
        job_id: jobId,
        project_id: pkg.project_id,
        episode_id: pkg.episode_id,
        files: pkg.files.length,
        qa_ok: pkg.qa.ok,
      });
      return pkg;
    } catch (error) {
      logDrama("error", "bridge.delivery_failed", error, { job_id: jobId });
      throw error;
    }
  }

  /** Wait for all schedulers to become idle (deterministic test helper). */
  async waitForIdle(): Promise<void> {
    for (const scheduler of this.schedulers.values()) await scheduler.waitForIdle();
  }

  /** Recover interrupted jobs for the current account at startup. */
  async recover(): Promise<number> {
    try {
      const account = await this.account();
      const unresolved = new Set((await this.deps.billing.unresolved(account)).map((e) => e.dedupKey));
      const recovered = await this.deps.store.recover(account, unresolved);
      logDrama("info", "bridge.recovered", undefined, { recovered });
      return recovered;
    } catch (error) {
      logDrama("error", "bridge.recover_failed", error);
      throw error;
    }
  }

  /** Production-entry check 3: tenant scope for every job access. */
  private async scopedJob(jobId: string): Promise<DramaJobRecord> {
    const account = await this.account();
    const job = await this.deps.store.loadJob(account, jobId);
    if (!job || job.account !== account) {
      throw new DramaError("INVALID_CONTRACT", "Job not found", false);
    }
    return job;
  }

  private async deliverJob(job: DramaJobRecord, mode: DramaMode): Promise<DeliveryPackage> {
    return deliver({
      job,
      outputDir: this.deps.outputDir(),
      spec: this.deps.deliverySpec(),
      licenses: this.deps.licenseRegistry(),
      mode,
      probe: this.deps.probe ? await this.deps.probe(job) : undefined,
      realFiles: mode === "live" && this.deps.realFiles ? await this.deps.realFiles(job) : undefined,
    });
  }

  /** Persist a failure receipt with reason + job event; never set delivered. */
  private async recordFailureReceipt(
    job: DramaJobRecord,
    mode: DramaMode,
    code: string,
    message: string,
  ): Promise<void> {
    const lastEvent = job.events[job.events.length - 1];
    const receipt = {
      manifest_id: `dlf_${Date.now().toString(36)}`,
      mode,
      status: "blocked",
      project_id: job.project_id,
      episode_id: job.episode_id,
      revision: job.revision,
      spec_version: job.spec_version ?? "",
      job_id: job.job_id,
      output_id: job.output_id,
      job_event: lastEvent ? `${lastEvent.status}:${lastEvent.detail}` : "unknown",
      failure_reason: `${code}: ${redactErrorText(message)}`,
      createdAt: Date.now(),
    };
    job.delivery = receipt;
    await this.deps.store.saveJob(job);
    try {
      const dir = join(this.deps.outputDir(), "micro-drama", job.project_id, `${job.episode_id}_r${job.revision}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "delivery-failed.json"), JSON.stringify(receipt, null, 2), "utf8");
    } catch {
      // The authoritative job record already carries the receipt.
    }
    this.deps.store.pushEvent(job, "rendered", `delivery blocked: ${code}`, undefined);
    await this.deps.store.saveJob(job);
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export { isDramaError };
