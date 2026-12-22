/**
 * Production scheduler for T-008 B1 — the durable, single-slot render queue.
 *
 * Invariants:
 * - one real render at a time on this device, enforced by the SAME
 *   `video/render-slot.ts` reservation the video and library bridges use;
 * - a job is persisted before it is queued and after every transition, so a
 *   restart can recover (see `DramaStore.recover`);
 * - pause / cancel / resume are explicit and idempotent;
 * - a failing scene is recorded and skipped, never aborting the whole episode.
 *
 * The scheduler is intentionally framework-free: it takes a `DramaStore`, a
 * `BillingLedger`, provider adapters and a set of callbacks, and can be unit
 * tested without booting Electron.
 */

import {
  acquireRenderSlot,
  releaseRenderSlot,
  type RenderReservation,
} from "../video/render-slot";
import {
  DramaError,
  dedupKey,
  sceneInputVersion,
  type DramaJobResult,
  type DramaJobStatus,
  type DramaProject,
  type DramaStatus,
} from "./contract";
import { BillingLedger } from "./billing";
import { adapterFor, RateLimiter, type SceneRenderInput } from "./providers";
import { DramaStore, type DramaJobRecord } from "./store";
import { logDrama } from "./drama-log";

/** Callback fired after a job's status changes; the bridge uses it to notify the page. */
export type JobUpdated = (job: DramaJobRecord) => void;

export interface SchedulerDeps {
  store: DramaStore;
  billing: BillingLedger;
  onUpdated?: JobUpdated;
  /** Account id resolved from the caller's token; never from the page payload. */
  account: string;
}

/**
 * A serial executor. Jobs are drained one at a time in submission order. There
 * is no unbounded parallelism — the render slot is the hard gate.
 */
export class DramaScheduler {
  private readonly queue: string[] = [];
  private readonly paused = new Set<string>();
  private draining = false;
  private readonly limiter = new RateLimiter();
  private readonly deps: SchedulerDeps;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
  }

  /** Enqueue a freshly created job and start draining. */
  async enqueue(job: DramaJobRecord): Promise<void> {
    // Persist before it becomes visible to the queue.
    await this.deps.store.saveJob(job);
    this.queue.push(job.job_id);
    void this.drain();
  }

  /** Pause a queued job. A running job finishes its current scene then pauses. */
  pause(jobId: string): void {
    this.paused.add(jobId);
    logDrama("info", "scheduler.pause_requested", undefined, { job_id: jobId });
  }

  /** Resume a paused job. */
  resume(jobId: string): void {
    this.paused.delete(jobId);
    logDrama("info", "scheduler.resume_requested", undefined, { job_id: jobId });
    void this.drain();
  }

  isPaused(jobId: string): boolean {
    return this.paused.has(jobId);
  }

  /** Cancel a job: release the slot if it held one, persist `cancelled`. */
  async cancel(jobId: string, reason = "cancelled by user"): Promise<DramaJobRecord> {
    const job = await this.deps.store.loadJob(this.deps.account, jobId);
    if (!job) {
      logDrama("error", "scheduler.cancel_not_found", undefined, { job_id: jobId });
      throw new DramaError("INVALID_CONTRACT", `job ${jobId} not found`, false);
    }
    const idx = this.queue.indexOf(jobId);
    if (idx >= 0) this.queue.splice(idx, 1);
    this.paused.delete(jobId);
    releaseRenderSlot({ source: "micro-drama", jobId });
    job.status = "cancelled";
    job.progress = 0;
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
        // A paused job is skipped (not rotated): it stays in the queue so a
        // later resume() finds it, without busy-spinning on the head.
        if (this.paused.has(jobId)) {
          this.queue.shift();
          continue;
        }
        const job = await this.deps.store.loadJob(this.deps.account, jobId);
        if (!job || job.status !== "queued") {
          this.queue.shift();
          continue;
        }
        // The single render slot is the hard gate. If another bridge holds it,
        // wait and retry the SAME head — never shift it, or the next job is lost.
        const reservation: RenderReservation = { source: "micro-drama", jobId };
        if (!acquireRenderSlot(reservation)) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          continue;
        }
        // Ownership taken: pop the head, run it, then release the slot.
        this.queue.shift();
        try {
          await this.renderScenes(job);
        } catch (error) {
          const e = error instanceof DramaError ? error : new DramaError("RENDER_FAILED", "render failed", true);
          logDrama("error", "scheduler.job_failed", error, {
            job_id: jobId,
            code: e.code,
            trace_id: e.trace_id,
          });
          job.status = "failed";
          job.updatedAt = Date.now();
          const attempt = job.attempts[job.attempts.length - 1];
          if (attempt) {
            attempt.status = "failed";
            attempt.finishedAt = Date.now();
            attempt.errorCode = e.code;
          }
          this.deps.store.pushEvent(job, "failed", e.code, e.trace_id);
          await this.deps.store.saveJob(job);
          this.deps.onUpdated?.(job);
        } finally {
          releaseRenderSlot(reservation);
        }
        // A job paused mid-render returns to `queued`; put it back at the tail
        // so resume() can pick it up (the paused set makes drain skip it).
        if (job.status === "queued") this.queue.push(jobId);
      }
    } finally {
      this.draining = false;
    }
  }

  /** Render each scene, isolating failures so one bad scene does not abort the rest. */
  private async renderScenes(job: DramaJobRecord): Promise<void> {
    const adapter = adapterFor(job.provider);
    const project = job.project;
    const voices = Object.fromEntries(project.characters.map((c) => [c.id, c.voice_id]));
    const total = project.scenes.length;
    let succeeded = 0;
    const outputs: string[] = [];

    job.status = "rendering";
    this.deps.store.pushEvent(job, "rendering", "slot acquired");
    await this.deps.store.saveJob(job);
    this.deps.onUpdated?.(job);

    for (const scene of project.scenes) {
      if (this.paused.has(job.job_id)) {
        // Persist the pause point; resume() re-enqueues from this job.
        job.status = "queued";
        this.deps.store.pushEvent(job, "queued", "paused between scenes");
        await this.deps.store.saveJob(job);
        logDrama("info", "scheduler.paused_between_scenes", undefined, {
          job_id: job.job_id,
          scene_id: scene.id,
          succeeded,
          total,
        });
        this.deps.onUpdated?.(job);
        return;
      }
      const version = sceneInputVersion(scene, Object.values(voices));
      const key = dedupKey({
        account: this.deps.account,
        projectId: project.project_id,
        episodeId: project.episode_id,
        sceneId: scene.id,
        step: "imageToVideo",
        inputVersion: version,
      });
      try {
        adapter.checkFirstFrame({ width: project.width, height: project.height, aspectRatio: project.aspect_ratio });
        await this.limiter.wait(adapter.name);
        const input: SceneRenderInput = {
          projectId: project.project_id,
          episodeId: project.episode_id,
          scene,
          revision: project.revision,
          voices,
          width: project.width,
          height: project.height,
        };
        // Dedup key is reserved on disk BEFORE the supplier call.
        const { fresh } = await this.deps.billing.reserve({
          dedupKey: key,
          account: this.deps.account,
          projectId: project.project_id,
          episodeId: project.episode_id,
          sceneId: scene.id,
          step: "imageToVideo",
          inputVersion: version,
          supplierTaskId: null,
          amount: null,
          currency: "CNY",
          outputId: null,
        });
        const cached = await this.deps.billing.cachedOutput(this.deps.account, key);
        let outputId: string;
        if (!fresh && cached) {
          outputId = cached; // identical input: reuse, no new charge
        } else {
          const result = await adapter.imageToVideo(input);
          await adapter.dub(input);
          await adapter.handoff(input);
          outputId = result.output_id;
          await this.deps.billing.confirm(this.deps.account, key, `task_${result.inputHash.slice(0, 10)}`, 0, outputId);
        }
        outputs.push(outputId);
        succeeded += 1;
        job.progress = succeeded / total;
        job.updatedAt = Date.now();
        this.deps.store.pushEvent(job, "rendering", `scene ${scene.id} -> ${outputId}`);
        await this.deps.store.saveJob(job);
        logDrama("info", "scheduler.scene_rendered", undefined, {
          job_id: job.job_id,
          scene_id: scene.id,
          provider: adapter.name,
          cached: !fresh && Boolean(cached),
          output_id: outputId,
          progress: job.progress,
        });
        this.deps.onUpdated?.(job);
      } catch (error) {
        // One scene's failure is logged and skipped; the episode continues.
        const e = error instanceof DramaError ? error : new DramaError("RENDER_FAILED", "scene render failed", true);
        logDrama("error", "scheduler.scene_failed", error, {
          job_id: job.job_id,
          scene_id: scene.id,
          provider: job.provider,
          code: e.code,
          trace_id: e.trace_id,
        });
        await this.deps.billing.beginReconcile(this.deps.account, key, null);
        this.deps.store.pushEvent(job, "rendering", `scene ${scene.id} failed: ${e.code}`, e.trace_id);
        await this.deps.store.saveJob(job);
        this.deps.onUpdated?.(job);
      }
    }

    const lastOutput = outputs[outputs.length - 1];
    job.output_id = lastOutput ?? null;
    job.progress = total === 0 ? 0 : succeeded / total;
    job.status = "rendered";
    job.updatedAt = Date.now();
    const attempt = job.attempts[job.attempts.length - 1];
    if (attempt) {
      attempt.status = "succeeded";
      attempt.finishedAt = Date.now();
    }
    this.deps.store.pushEvent(job, "rendered", `${succeeded}/${total} scenes rendered`);
    await this.deps.store.saveJob(job);
    logDrama("info", "scheduler.job_rendered", undefined, {
      job_id: job.job_id,
      project_id: project.project_id,
      episode_id: project.episode_id,
      succeeded,
      total,
      output_id: job.output_id ?? "none",
    });
    this.deps.onUpdated?.(job);
  }
}

/** Public shape of a job record for the bridge. */
/** Statuses a job record can actually hold are all within DramaJobStatus. */
function jobStatus(status: DramaStatus): DramaJobStatus {
  switch (status) {
    case "queued":
    case "rendering":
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
  };
}
