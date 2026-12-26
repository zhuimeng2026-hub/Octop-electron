/**
 * Production scheduler for T-008 B4 / B5 / R2 — the durable, single-slot queue.
 *
 * Invariants:
 * - one real render at a time on this device, enforced by the SAME
 *   `video/render-slot.ts` reservation the video and library bridges use;
 * - a job is persisted before it is queued and after every state transition,
 *   so a restart recovers from job / attempt / event (never memory defaults);
 * - cancel / pause / resume are explicit, idempotent transitions guarded by a
 *   per-execution generation token so a late callback can never resurrect a
 *   cancelled job as `rendering`;
 * - pause persists a scene-level checkpoint and never drops a queue item;
 *   resume only continues from that checkpoint;
 * - any required scene failure fails the whole episode while keeping the
 *   successful scene fragments; only all scenes + full composite passing may
 *   mark the job `rendered`;
 * - dedup keys are atomically reserved before supplier calls, timeouts enter
 *   `reconciling`, and reconciliation distinguishes unknown / failed /
 *   completed / retryable without ever blind-resending a charge.
 */

import {
  acquireRenderSlot,
  releaseRenderSlot,
  renderSlot,
  type RenderReservation,
} from "../video/render-slot";
import {
  DramaError,
  dedupKey,
  fnv1a,
  redactErrorText,
  redactIdentifier,
  sceneInputVersion,
  type DramaJobResult,
  type DramaJobStatus,
  type DramaMode,
  type DramaProject,
  type DramaStatus,
} from "./contract";
import { BillingLedger } from "./billing";
import { composeAdapterFor, materialFromAsset, type ComposeAdapter } from "./compose";
import {
  adapterFor,
  orderedVoices,
  RateLimiter,
  type ProviderAdapter,
  type ProviderRelay,
  type SceneRenderInput,
} from "./providers";
import { DramaStore, type DramaJobRecord, type DramaSceneAsset } from "./store";
import { logDrama } from "./drama-log";

/** Callback fired after a job's status changes; the bridge uses it to notify the page. */
export type JobUpdated = (job: DramaJobRecord) => void;

export interface SchedulerDeps {
  store: DramaStore;
  billing: BillingLedger;
  onUpdated?: JobUpdated;
  /** Account id resolved from the caller's token; never from the page payload. */
  account: string;
  /** Adapter mode and authorized relay (injected by the shell; no keys here). */
  mode?: DramaMode;
  relay?: ProviderRelay;
  /** Optional overrides for direct tests. */
  adapter?: ProviderAdapter;
  composer?: ComposeAdapter;
  /** Supplier call timeout before entering reconciliation. */
  supplierTimeoutMs?: number;
  /** Licensed asset ids used by the pre-composite check. */
  licensedAssets?: () => Set<string>;
}

/** Thrown when a cancel/pause generation fence invalidates an in-flight run. */
class ExecutionAborted extends Error {}

/** A serial executor. Jobs are drained one at a time in submission order. */
export class DramaScheduler {
  private readonly queue: string[] = [];
  private readonly paused = new Set<string>();
  private draining = false;
  private readonly limiter = new RateLimiter();
  private readonly deps: SchedulerDeps;
  /** jobId -> generation of the currently executing attempt. */
  private readonly executions = new Map<string, number>();
  /** Jobs actively executing; only these hold the render slot. */
  private readonly active = new Set<string>();

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
    this.licensedAssets = deps.licensedAssets ?? (() => new Set<string>());
  }

  private readonly licensedAssets: () => Set<string>;

  private get mode(): DramaMode {
    return this.deps.mode ?? "mock";
  }

  private adapterForJob(job: DramaJobRecord): ProviderAdapter {
    return this.deps.adapter ?? adapterFor(job.provider, { mode: this.mode, relay: this.deps.relay });
  }

  private composerForJob(): ComposeAdapter {
    return this.deps.composer ?? composeAdapterFor({ mode: this.mode, relay: this.deps.relay });
  }

  /** Enqueue a freshly created job and start draining. */
  async enqueue(job: DramaJobRecord): Promise<void> {
    await this.deps.store.saveJob(job);
    if (!this.queue.includes(job.job_id) && !this.active.has(job.job_id)) {
      this.queue.push(job.job_id);
    }
    void this.drain();
  }

  /** Pause a queued or running job at its saved checkpoint. */
  async pause(jobId: string): Promise<DramaJobRecord> {
    const job = await this.deps.store.loadJob(this.deps.account, jobId);
    if (!job) throw new DramaError("INVALID_CONTRACT", `job ${jobId} not found`, false);
    if (job.status === "paused") return job;
    if (job.status === "rendered" || job.status === "delivered" || job.status === "cancelled" || job.status === "failed") {
      return job; // terminal: no transition
    }
    job.generation += 1;
    this.executions.set(jobId, job.generation);
    this.paused.add(jobId);
    logDrama("info", "scheduler.pause_requested", undefined, { job_id: jobId });
    job.status = "paused";
    job.updatedAt = Date.now();
    this.deps.store.pushEvent(job, "paused", "paused at saved checkpoint");
    await this.deps.store.saveJob(job);
    this.deps.onUpdated?.(job);
    // Keep the job in `queue` so pause never drops a queue item. The render
    // slot is released only when the active execution stops (drain finally).
    return job;
  }

  /** Resume from the saved checkpoint; reconciliation must be resolved first. */
  async resume(jobId: string): Promise<DramaJobRecord> {
    const job = await this.deps.store.loadJob(this.deps.account, jobId);
    if (!job) throw new DramaError("INVALID_CONTRACT", `job ${jobId} not found`, false);
    if (job.status === "cancelled") {
      throw new DramaError("INVALID_CONTRACT", "cancelled job cannot be resumed; submit a new revision", false);
    }
    if (job.status === "rendered" || job.status === "delivered") return job;
    // Reconcile by supplier task id first; never blindly resend a charge.
    await this.reconcile(jobId);
    const fresh = await this.deps.store.loadJob(this.deps.account, jobId);
    if (!fresh) throw new DramaError("INVALID_CONTRACT", `job ${jobId} not found`, false);
    if (fresh.status === "reconciling") {
      throw new DramaError("DUPLICATE_CHARGE_GUARD", "reconciliation unresolved; resend forbidden", true);
    }
    if (fresh.status === "failed" && fresh.failed_scene_ids.length > 0) {
      throw new DramaError("RENDER_FAILED", `required scene(s) failed: ${fresh.failed_scene_ids.join(", ")}`, true);
    }
    this.paused.delete(jobId);
    logDrama("info", "scheduler.resume_requested", undefined, { job_id: jobId });
    fresh.status = "queued";
    fresh.updatedAt = Date.now();
    this.deps.store.pushEvent(fresh, "queued", "resumed from checkpoint");
    await this.deps.store.saveJob(fresh);
    this.deps.onUpdated?.(fresh);
    if (!this.queue.includes(jobId) && !this.active.has(jobId)) this.queue.push(jobId);
    void this.drain();
    return (await this.deps.store.loadJob(this.deps.account, jobId)) ?? job;
  }

  isPaused(jobId: string): boolean {
    return this.paused.has(jobId);
  }

  /** Resolve when no job is executing or draining (deterministic test helper). */
  async waitForIdle(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.draining || this.active.size > 0) {
      if (Date.now() > deadline) throw new Error("scheduler did not become idle");
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** Cancel a job idempotently. A late in-flight callback cannot undo it. */
  async cancel(jobId: string, reason = "cancelled by user"): Promise<DramaJobRecord> {
    const job = await this.deps.store.loadJob(this.deps.account, jobId);
    if (!job) {
      logDrama("error", "scheduler.cancel_not_found", undefined, { job_id: jobId });
      throw new DramaError("INVALID_CONTRACT", `job ${jobId} not found`, false);
    }
    if (job.status === "cancelled") return job;
    if (job.status === "rendered" || job.status === "delivered" || job.status === "failed") return job;
    job.generation += 1;
    this.executions.set(jobId, job.generation);
    const idx = this.queue.indexOf(jobId);
    if (idx >= 0) this.queue.splice(idx, 1);
    this.paused.delete(jobId);
    job.status = "cancelled";
    job.progress = 0;
    job.output_id = null;
    job.updatedAt = Date.now();
    const attempt = job.attempts[job.attempts.length - 1];
    if (attempt?.status === "running") {
      attempt.status = "cancelled";
      attempt.finishedAt = Date.now();
    }
    this.deps.store.pushEvent(job, "cancelled", reason);
    await this.deps.store.saveJob(job);
    logDrama("info", "scheduler.cancelled", undefined, {
      job_id: jobId,
      reason,
    });
    this.deps.onUpdated?.(job);
    // Release the slot ONLY after the active execution has stopped.
    if (!this.active.has(jobId)) {
      releaseRenderSlot({ source: "micro-drama", jobId });
    }
    return job;
  }

  /**
   * Reconcile unresolved charges for one job by supplier task id.
   * Outcome is one of: unknown (no resend), failed, completed, retryable.
   */
  async reconcile(jobId: string): Promise<DramaJobRecord> {
    const job = await this.deps.store.loadJob(this.deps.account, jobId);
    if (!job) throw new DramaError("INVALID_CONTRACT", `job ${jobId} not found`, false);
    const keys = this.billingKeys(job);
    const entries = (await this.deps.billing.unresolved(this.deps.account))
      .filter((e) => keys.has(e.dedupKey));
    const adapter = this.adapterForJob(job);
    let unresolved = false;

    for (const entry of entries) {
      const result = await adapter.reconcile(entry.supplierTaskId ?? "");
      await this.deps.billing.finishReconcile({
        account: this.deps.account,
        dedupKey: entry.dedupKey,
        outcome: result.outcome,
        outputId: result.output_id ?? undefined,
        amount: result.amount,
        error: result.error,
      });
      const asset = entry.sceneId && entry.sceneId !== "*"
        ? job.checkpoint.assets[entry.sceneId]
        : undefined;
      if (result.outcome === "unknown") {
        unresolved = true;
        if (asset) asset.status = "running";
        this.deps.store.pushEvent(job, "reconciling", `task ${entry.supplierTaskId ?? "unknown"}: outcome unknown; resend forbidden`);
        continue;
      }
      if (result.outcome === "completed") {
        if (asset && result.output_id) {
          asset.status = "succeeded";
          asset.output_id = result.output_id;
          if (!job.checkpoint.completed_scene_ids.includes(asset.scene_id)) {
            job.checkpoint.completed_scene_ids.push(asset.scene_id);
          }
          job.failed_scene_ids = job.failed_scene_ids.filter((id) => id !== asset.scene_id);
        }
        this.deps.store.pushEvent(job, "reconciling", `task ${entry.supplierTaskId ?? "unknown"}: completed`);
      } else if (result.outcome === "failed") {
        if (asset) {
          asset.status = "failed";
          asset.error_code = "RENDER_FAILED";
          asset.error_detail = result.error ? redactErrorText(result.error) : undefined;
          if (!job.failed_scene_ids.includes(asset.scene_id)) job.failed_scene_ids.push(asset.scene_id);
        }
        this.deps.store.pushEvent(job, "reconciling", `task ${entry.supplierTaskId ?? "unknown"}: failed`);
      } else {
        if (asset) {
          asset.status = "pending";
          job.failed_scene_ids = job.failed_scene_ids.filter((id) => id !== asset.scene_id);
        }
        this.deps.store.pushEvent(job, "reconciling", `task ${entry.supplierTaskId ?? "unknown"}: retryable under same dedup key`);
      }
    }

    if (unresolved) {
      job.status = "reconciling";
      job.updatedAt = Date.now();
      this.deps.store.pushEvent(job, "reconciling", "reconciliation incomplete; no resend");
      await this.deps.store.saveJob(job);
      this.deps.onUpdated?.(job);
      return job;
    }
    if (job.failed_scene_ids.length > 0) {
      job.status = "failed";
      job.updatedAt = Date.now();
      this.deps.store.pushEvent(job, "failed", "reconciled supplier failure");
      await this.deps.store.saveJob(job);
      this.deps.onUpdated?.(job);
      return job;
    }
    if (job.status === "reconciling") {
      job.status = "queued";
      job.updatedAt = Date.now();
      this.deps.store.pushEvent(job, "queued", "reconciled; resuming from checkpoint under same version");
      await this.deps.store.saveJob(job);
      this.deps.onUpdated?.(job);
      if (!this.queue.includes(jobId) && !this.active.has(jobId)) this.queue.push(jobId);
      void this.drain();
    }
    return job;
  }

  /** Drain the queue one job at a time. Re-entrant calls are no-ops. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const jobId = this.queue[0];
        if (!jobId) break;
        // A paused job stays at the head of the queue: no busy spin, no drop.
        if (this.paused.has(jobId)) break;
        const job = await this.deps.store.loadJob(this.deps.account, jobId);
        if (!job || job.status !== "queued") {
          this.queue.shift();
          continue;
        }
        // The single render slot is the hard gate. If another bridge holds it,
        // wait and retry the SAME head — never shift it, or the next job is lost.
        const reservation: RenderReservation = { source: "micro-drama", jobId };
        const current = renderSlot();
        if ((current && current.jobId !== jobId) || !acquireRenderSlot(reservation)) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          continue;
        }
        this.queue.shift();
        this.active.add(jobId);
        const generation = job.generation + 1;
        job.generation = generation;
        this.executions.set(jobId, generation);
        try {
          await this.runJob(job, generation);
        } catch (error) {
          if (error instanceof ExecutionAborted) {
            // Cancelled or paused by an explicit transition; that path already
            // persisted the authoritative state.
          } else {
            await this.failJob(job, generation, error);
          }
        } finally {
          this.active.delete(jobId);
          if (this.executions.get(jobId) === generation) this.executions.delete(jobId);
          releaseRenderSlot(reservation);
        }
        if (job.status === "queued" && !this.paused.has(jobId) && !this.queue.includes(jobId)) {
          this.queue.push(jobId);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  /** Fence: abort an in-flight execution as soon as cancel/pause bumps generation. */
  private ensureCurrent(job: DramaJobRecord, generation: number): void {
    if (this.executions.get(job.job_id) !== generation || job.status === "cancelled") {
      throw new ExecutionAborted();
    }
  }

  /** Persist only if this execution still owns the job. */
  private async persistIfCurrent(job: DramaJobRecord, generation: number): Promise<void> {
    this.ensureCurrent(job, generation);
    job.updatedAt = Date.now();
    await this.deps.store.saveJob(job);
    this.deps.onUpdated?.(job);
  }

  private async failJob(job: DramaJobRecord, generation: number, error: unknown): Promise<void> {
    this.ensureCurrent(job, generation);
    const e = error instanceof DramaError
      ? error
      : new DramaError("RENDER_FAILED", "render failed", true);
    job.status = "failed";
    job.updatedAt = Date.now();
    const attempt = job.attempts[job.attempts.length - 1];
    if (attempt) {
      attempt.status = "failed";
      attempt.finishedAt = Date.now();
      attempt.errorCode = e.code;
    }
    this.deps.store.pushEvent(job, "failed", `${e.code}: ${redactErrorText(e.message)}`, e.trace_id);
    await this.deps.store.saveJob(job);
    logDrama("error", "scheduler.job_failed", redactErrorText(e.message), {
      job_id: job.job_id,
      code: e.code,
      trace_id: e.trace_id,
    });
    this.deps.onUpdated?.(job);
  }

  /** Run all scenes from the saved checkpoint, then composite the whole episode. */
  private async runJob(job: DramaJobRecord, generation: number): Promise<void> {
    const adapter = this.adapterForJob(job);
    const project = job.project;
    const total = project.scenes.length;
    this.initCheckpoint(job);

    job.status = "rendering";
    this.deps.store.pushEvent(job, "rendering", "slot acquired");
    await this.persistIfCurrent(job, generation);

    for (const scene of project.scenes) {
      this.ensureCurrent(job, generation);
      if (this.paused.has(job.job_id)) {
        job.status = "paused";
        this.deps.store.pushEvent(job, "paused", "paused between scenes at checkpoint");
        await this.persistIfCurrent(job, generation);
        logDrama("info", "scheduler.paused_between_scenes", undefined, {
          job_id: job.job_id,
          scene_id: scene.id,
          succeeded: job.checkpoint.completed_scene_ids.length,
          total,
        });
        return;
      }
      if (job.checkpoint.completed_scene_ids.includes(scene.id)) continue;
      const outcome = await this.renderScene(job, scene.id, generation, adapter);
      this.ensureCurrent(job, generation);
      if (outcome === "reconciling") {
        job.status = "reconciling";
        this.deps.store.pushEvent(job, "reconciling", "supplier timeout; reconcile by task id");
        await this.persistIfCurrent(job, generation);
        return;
      }
      if (outcome === "failed") break;
    }

    this.ensureCurrent(job, generation);
    if ((job.status as DramaStatus) === "reconciling") return;
    // One failed required scene fails the whole episode; successful fragments
    // remain in the checkpoint, and no composite is attempted.
    if (job.failed_scene_ids.length > 0) {
      throw new DramaError(
        "RENDER_FAILED",
        `episode failed: required scene(s) ${job.failed_scene_ids.join(", ")} failed`,
        true,
      );
    }
    if (job.checkpoint.completed_scene_ids.length !== total) {
      throw new DramaError("RENDER_FAILED", "incomplete scene checkpoint", true);
    }

    // Full-episode composite: the last scene is NEVER treated as the whole episode.
    const composer = this.composerForJob();
    const materials = this.materialsFor(job);
    const validation = composer.validate(project, materials, this.licensedAssets());
    if (!validation.ok) {
      job.checkpoint.composite = {
        status: "failed",
        output_id: null,
        intermediates: materials.map((m) => m.output_id),
        error_code: "RENDER_FAILED",
        error_detail: validation.problems.join("; "),
        retryable: false,
      };
      this.deps.store.pushEvent(job, "rendering", `composite validation failed: ${validation.problems.join("; ")}`);
      await this.persistIfCurrent(job, generation);
      throw new DramaError("RENDER_FAILED", `composite validation failed: ${validation.problems.join("; ")}`, false);
    }
    job.checkpoint.composite = {
      status: "running",
      output_id: null,
      intermediates: materials.map((m) => m.output_id),
      retryable: true,
    };
    this.deps.store.pushEvent(job, "rendering", "composite started");
    await this.persistIfCurrent(job, generation);

    try {
      const composed = await this.withTimeout(
        composer.composeFullEpisode(project, materials, this.licensedAssets()),
      );
      this.ensureCurrent(job, generation);
      job.checkpoint.composite = {
        status: "succeeded",
        output_id: composed.output_id,
        intermediates: composed.intermediates,
        retryable: false,
      };
      job.status = "rendered";
      job.output_id = composed.output_id;
      job.progress = 1;
      const attempt = job.attempts[job.attempts.length - 1];
      if (attempt) {
        attempt.status = "succeeded";
        attempt.finishedAt = Date.now();
      }
      this.deps.store.pushEvent(job, "rendered", `${total}/${total} scenes + composite passed`);
      await this.persistIfCurrent(job, generation);
      logDrama("info", "scheduler.job_rendered", undefined, {
        job_id: job.job_id,
        project_id: project.project_id,
        episode_id: project.episode_id,
        succeeded: job.checkpoint.completed_scene_ids.length,
        total,
        output_id: job.output_id ?? "none",
      });
    } catch (error) {
      this.ensureCurrent(job, generation);
      const e = error instanceof DramaError ? error : new DramaError("RENDER_FAILED", "composite failed", true);
      job.checkpoint.composite = {
        status: "failed",
        output_id: null,
        intermediates: job.checkpoint.composite.intermediates,
        error_code: e.code,
        error_detail: redactErrorText(e.message),
        retryable: e.retryable,
      };
      this.deps.store.pushEvent(job, "rendering", `composite failed: ${redactErrorText(e.message)}`, e.trace_id);
      await this.persistIfCurrent(job, generation);
      throw e;
    }
  }

  private initCheckpoint(job: DramaJobRecord): void {
    if (!job.checkpoint) {
      job.checkpoint = {
        completed_scene_ids: [],
        assets: {},
        composite: { status: "pending", output_id: null, intermediates: [], retryable: false },
      };
    }
    if (!job.failed_scene_ids) job.failed_scene_ids = [];
    for (const scene of job.project.scenes) {
      if (!job.checkpoint.assets[scene.id]) {
        job.checkpoint.assets[scene.id] = {
          scene_id: scene.id,
          status: "pending",
          output_id: null,
          supplier_task_id: null,
          voice_tracks: [],
          duration_sec: scene.duration_sec,
          version: this.sceneVersion(job, scene.id),
          attempts: 0,
        };
      }
    }
  }

  private sceneVersion(job: DramaJobRecord, sceneId: string): string {
    const scene = job.project.scenes.find((s) => s.id === sceneId);
    if (!scene) return `${job.revision}:missing`;
    const voices = Object.fromEntries(job.project.characters.map((c) => [c.id, c.voice_id]));
    return `${job.revision}:${sceneInputVersion(scene, Object.values(voices))}`;
  }

  private billingKeys(job: DramaJobRecord): Set<string> {
    return new Set([
      job.submit_key,
      ...Object.values(job.checkpoint?.assets ?? {}).map((a) => dedupKey({
        account: this.deps.account,
        projectId: job.project_id,
        episodeId: job.episode_id,
        sceneId: a.scene_id,
        step: "imageToVideo",
        inputVersion: a.version,
      })),
    ]);
  }

  private materialsFor(job: DramaJobRecord) {
    return job.project.scenes.map((scene) => {
      const asset = job.checkpoint.assets[scene.id];
      const voices = Object.fromEntries(job.project.characters.map((c) => [c.id, c.voice_id]));
      return materialFromAsset({
        project: job.project,
        sceneId: scene.id,
        outputId: asset?.output_id ?? "",
        version: asset?.version ?? this.sceneVersion(job, scene.id),
        durationSec: asset?.duration_sec ?? scene.duration_sec,
        audioDurationSec: asset?.duration_sec ?? scene.duration_sec,
        voiceTracks: asset?.voice_tracks?.length
          ? asset.voice_tracks
          : orderedVoices({ scene, voices } as SceneRenderInput),
        subtitle: scene.subtitle || scene.dialogue.map((d) => d.text).join(" "),
      });
    });
  }

  /** Render one scene with an atomic dedup reservation and timeout reconcile. */
  private async renderScene(
    job: DramaJobRecord,
    sceneId: string,
    generation: number,
    adapter: ProviderAdapter,
  ): Promise<"ok" | "failed" | "reconciling"> {
    const project = job.project;
    const scene = project.scenes.find((s) => s.id === sceneId);
    if (!scene) return "failed";
    const asset: DramaSceneAsset = job.checkpoint.assets[sceneId] ?? {
      scene_id: sceneId,
      status: "pending",
      output_id: null,
      supplier_task_id: null,
      voice_tracks: [],
      duration_sec: scene.duration_sec,
      version: this.sceneVersion(job, sceneId),
      attempts: 0,
    };
    job.checkpoint.assets[sceneId] = asset;
    const version = this.sceneVersion(job, sceneId);
    asset.version = version;
    asset.status = "running";
    asset.attempts += 1;
    await this.persistIfCurrent(job, generation);

    const key = dedupKey({
      account: this.deps.account,
      projectId: project.project_id,
      episodeId: project.episode_id,
      sceneId,
      step: "imageToVideo",
      inputVersion: version,
    });
    const voices = Object.fromEntries(project.characters.map((c) => [c.id, c.voice_id]));
    const input: SceneRenderInput = {
      projectId: project.project_id,
      episodeId: project.episode_id,
      scene,
      revision: project.revision,
      voices,
      width: project.width,
      height: project.height,
    };
    let supplierCalled = false;
    let fresh = false;
    try {
      const reserved = await this.deps.billing.reserve({
        dedupKey: key,
        account: this.deps.account,
        projectId: project.project_id,
        episodeId: project.episode_id,
        sceneId,
        step: "imageToVideo",
        inputVersion: version,
        supplierTaskId: asset.supplier_task_id,
        amount: null,
        currency: "CNY",
        outputId: null,
      });
      fresh = reserved.fresh;
      const entry = reserved.entry;
      this.ensureCurrent(job, generation);

      if (!fresh) {
        if (entry.state === "confirmed" && entry.outputId) {
          // Same version/input: reuse the cached output, no new charge.
          asset.output_id = entry.outputId;
          asset.supplier_task_id = entry.supplierTaskId;
          asset.voice_tracks = orderedVoices(input);
          asset.status = "succeeded";
        } else if (entry.state === "reconciling" || entry.state === "reserved") {
          await this.deps.billing.beginReconcile(this.deps.account, key, entry.supplierTaskId);
          return "reconciling";
        } else {
          throw new DramaError("DUPLICATE_CHARGE_GUARD", `scene ${sceneId}: previous attempt failed under key ${key}; reconcile first`, false);
        }
      } else {
        adapter.checkFirstFrame({ width: project.width, height: project.height, aspectRatio: project.aspect_ratio });
        await this.limiter.wait(adapter.name);
        this.ensureCurrent(job, generation);
        supplierCalled = true;
        const result = await this.withTimeout(adapter.imageToVideo(input));
        this.ensureCurrent(job, generation);
        const dub = await this.withTimeout(adapter.dub(input));
        await this.withTimeout(adapter.handoff(input));
        this.ensureCurrent(job, generation);
        asset.supplier_task_id = redactIdentifier(result.supplier_task_id);
        asset.voice_tracks = dub.tracks.map((t) => ({
          ...t,
          supplier_task_id: redactIdentifier(t.supplier_task_id),
        }));
        await this.deps.billing.confirm(this.deps.account, key, result.supplier_task_id, result.amount, result.output_id);
        asset.output_id = result.output_id;
        asset.status = "succeeded";
      }

      if (!job.checkpoint.completed_scene_ids.includes(sceneId)) {
        job.checkpoint.completed_scene_ids.push(sceneId);
      }
      job.failed_scene_ids = job.failed_scene_ids.filter((id) => id !== sceneId);
      job.progress = job.checkpoint.completed_scene_ids.length / project.scenes.length;
      this.deps.store.pushEvent(
        job,
        "rendering",
        `scene ${sceneId} -> ${redactIdentifier(asset.output_id)} (chars ${asset.voice_tracks.map((t) => t.character_id).join(",")}, ${scene.duration_sec}s)`,
      );
      await this.persistIfCurrent(job, generation);
      logDrama("info", "scheduler.scene_rendered", undefined, {
        job_id: job.job_id,
        scene_id: sceneId,
        provider: adapter.name,
        cached: !fresh,
        output_id: redactIdentifier(asset.output_id) ?? "none",
        progress: job.progress,
      });
      return "ok";
    } catch (error) {
      if (error instanceof ExecutionAborted) {
        if (fresh && !supplierCalled) {
          // Aborted before any supplier call: drop the unused reservation so
          // resume can re-claim the same key without reconciling.
          await this.deps.billing.releaseReservation(this.deps.account, key);
        } else if (fresh && supplierCalled) {
          // A supplier call was in flight when cancelled/paused: record its
          // task id (when knowable) for reconciliation, never blind-resend.
          const taskId = redactIdentifier(adapter.taskIdFor?.(input) ?? null);
          if (taskId) asset.supplier_task_id = taskId;
          await this.deps.billing.beginReconcile(this.deps.account, key, taskId);
        }
        throw error;
      }
      this.ensureCurrent(job, generation);
      const e = error instanceof DramaError ? error : new DramaError("RENDER_FAILED", "scene render failed", true);
      const timeout = e.code === "RENDER_FAILED" && e.message.includes("timeout");
      if (supplierCalled || !fresh) {
        await this.deps.billing.beginReconcile(this.deps.account, key, asset.supplier_task_id);
      }
      if (timeout) {
        asset.status = "running";
        this.deps.store.pushEvent(job, "rendering", `scene ${sceneId}: supplier timeout; reconcile required`, e.trace_id);
        await this.persistIfCurrent(job, generation);
        return "reconciling";
      }
      asset.status = "failed";
      asset.error_code = e.code;
      asset.error_detail = redactErrorText(e.message);
      if (!job.failed_scene_ids.includes(sceneId)) job.failed_scene_ids.push(sceneId);
      this.deps.store.pushEvent(job, "rendering", `scene ${sceneId} failed: ${e.code} (${redactErrorText(e.message)})`, e.trace_id);
      await this.persistIfCurrent(job, generation);
      logDrama("error", "scheduler.scene_failed", redactErrorText(e.message), {
        job_id: job.job_id,
        scene_id: sceneId,
        provider: job.provider,
        code: e.code,
        trace_id: e.trace_id,
      });
      return "failed";
    }
  }

  private async withTimeout<T>(promise: Promise<T>): Promise<T> {
    const ms = this.deps.supplierTimeoutMs ?? 10_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new DramaError("RENDER_FAILED", "supplier timeout", true)), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** Public shape of a job record for the bridge. */
function jobStatus(status: DramaStatus): DramaJobStatus {
  switch (status) {
    case "queued":
    case "rendering":
    case "paused":
    case "reconciling":
    case "rendered":
    case "cancelled":
    case "failed":
      return status;
    default:
      // A job is never left in a script/review state; fail closed if one is.
      return "failed";
  }
}

export function jobResult(job: DramaJobRecord): DramaJobResult {
  return {
    job_id: job.job_id,
    status: jobStatus(job.status),
    revision: job.revision,
    progress: Math.max(0, Math.min(1, job.progress)),
    output_id: job.output_id,
    mode: job.mode ?? "mock",
    failed_scene_ids: [...(job.failed_scene_ids ?? [])],
  };
}

/** Deterministic spec hash helper re-exported for tests / bridge callers. */
export { fnv1a };
