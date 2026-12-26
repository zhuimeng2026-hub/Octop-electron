/**
 * Persistent store for micro-drama projects and render jobs.
 *
 * Layout mirrors `video/job-store.ts`: one account-isolated directory under a
 * portable root, one file per project version and per job. The account id is
 * hashed into the directory name so it never reaches the disk, and two
 * accounts on one machine never share projects or jobs.
 *
 * Everything is written atomically (`writeFileAtomic`) so a power cut never
 * leaves a half-written record. A job caught mid-render is reported as
 * recoverable on the next load — see {@link DramaStore.recover}.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "../storage/atomic-write";

import { dedupKey } from "./contract";
import type {
  DramaMode,
  DramaProject,
  DramaPurpose,
  DramaStatus,
} from "./contract";
import { logDrama } from "./drama-log";

/** Hash a scope (account) into a directory name; the raw id never hits disk. */
function accountHash(account: string): string {
  return createHash("sha256").update(account, "utf8").digest("hex").slice(0, 24);
}

/** One recorded transition of a job — the event log the contract requires. */
export interface DramaJobEvent {
  at: number;
  status: DramaStatus;
  /** Human-safe detail; never a token, secret or customer data. */
  detail: string;
  trace_id?: string;
}

/** One attempt at rendering a job. `attempt` grows; failed attempts are kept. */
export interface DramaAttempt {
  attempt: number;
  startedAt: number;
  finishedAt: number | null;
  status: "running" | "succeeded" | "failed" | "cancelled";
  /** Stable dedup key this attempt charged under. */
  dedupKey: string;
  errorCode?: string;
}

/** One scene's persisted render asset — the durable checkpoint unit (B4/B7). */
export interface DramaSceneAsset {
  scene_id: string;
  status: "pending" | "running" | "succeeded" | "failed";
  output_id: string | null;
  /** Redacted supplier task id, used for reconciliation. */
  supplier_task_id: string | null;
  voice_tracks: Array<{ character_id: string; voice_id: string; supplier_task_id: string | null }>;
  duration_sec: number;
  /** Input version hash of this scene; checked before reuse. */
  version: string;
  error_code?: string;
  /** Redacted error detail only. */
  error_detail?: string;
  attempts: number;
}

/** Full-episode composite state; intermediates are kept on failure (B7). */
export interface DramaCompositeState {
  status: "pending" | "running" | "succeeded" | "failed";
  output_id: string | null;
  intermediates: string[];
  error_code?: string;
  error_detail?: string;
  retryable: boolean;
}

/** Saved, resumable execution boundary for one job. */
export interface DramaCheckpoint {
  completed_scene_ids: string[];
  assets: Record<string, DramaSceneAsset>;
  composite: DramaCompositeState;
}

/** The persisted job record, account-scoped. */
export interface DramaJobRecord {
  job_id: string;
  account: string;
  project_id: string;
  episode_id: string;
  revision: number;
  status: DramaStatus;
  /** 0–1. */
  progress: number;
  output_id: string | null;
  provider: string;
  attempts: DramaAttempt[];
  events: DramaJobEvent[];
  /** Snapshot of the project submitted, so rework can compare versions. */
  project: DramaProject;
  createdAt: number;
  updatedAt: number;
  /** True when recovery found this job mid-render and marked it resumable. */
  interrupted?: boolean;
  /** R2: adapter mode that produced this job. */
  mode: DramaMode;
  /** R2: sample vs series production. */
  purpose: DramaPurpose;
  sample_job_id: string | null;
  spec_version: string;
  /** Atomic submit claim key; same-version resubmission resolves to this job. */
  submit_key: string;
  /** Durable checkpoint; pause resumes only from here. */
  checkpoint: DramaCheckpoint;
  /** R2 B4: required scenes that failed; non-empty always means episode failed. */
  failed_scene_ids: string[];
  /** Execution generation; bumped on cancel/pause to fence late callbacks. */
  generation: number;
  /** Read-only preview authorization token (never a raw filesystem path). */
  playback_token?: string | null;
  /** Delivery receipt, written only when QA and release sign-off pass. */
  delivery?: unknown | null;
}

/** A stored project version. Versions are append-only; a rework adds a new one. */
export interface DramaProjectVersion {
  project_id: string;
  episode_id: string;
  revision: number;
  project: DramaProject;
  savedAt: number;
}

/** Portable root resolver, injectable so tests can point at a temp dir. */
export interface DramaStoreOptions {
  /** Portable application data root (the green build's `data` dir). */
  root: string;
}

export class DramaStore {
  private readonly root: string;

  constructor(options: DramaStoreOptions) {
    this.root = join(options.root, "micro-drama");
  }

  private accountDir(account: string): string {
    return join(this.root, accountHash(account));
  }

  private projectDir(account: string, projectId: string): string {
    return join(this.accountDir(account), "projects", safeName(projectId));
  }

  private versionPath(account: string, p: DramaProjectVersion): string {
    return join(this.projectDir(account, p.project_id), `v${p.revision}.json`);
  }

  private jobPath(account: string, jobId: string): string {
    return join(this.accountDir(account), "jobs", `${safeName(jobId)}.json`);
  }

  private claimPath(account: string, submitKey: string): string {
    return join(this.accountDir(account), "claims", `${safeName(submitKey)}.json`);
  }

  /** Append a project version atomically. Re-saving the same revision overwrites the draft. */
  async saveProject(account: string, project: DramaProject): Promise<DramaProjectVersion> {
    const version: DramaProjectVersion = {
      project_id: project.project_id,
      episode_id: project.episode_id,
      revision: project.revision,
      project: clone(project),
      savedAt: Date.now(),
    };
    try {
      await writeFileAtomic(this.versionPath(account, version), JSON.stringify(version, null, 2));
    } catch (error) {
      logDrama("error", "store.save_project_failed", error, {
        project_id: project.project_id,
        episode_id: project.episode_id,
        revision: project.revision,
      });
      throw error;
    }
    return version;
  }

  /** Load the latest saved version of an episode. */
  async loadProject(account: string, projectId: string, episodeId: string): Promise<DramaProject | null> {
    const dir = this.projectDir(account, projectId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (!isEnoent(error)) {
        logDrama("error", "store.project_dir_failed", error, {
          project_id: projectId,
          episode_id: episodeId,
        });
      }
      return null;
    }
    let latest: DramaProjectVersion | null = null;
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      let v: DramaProjectVersion;
      try {
        v = JSON.parse(await readFile(join(dir, name), "utf8")) as DramaProjectVersion;
      } catch (error) {
        logDrama("error", "store.project_file_corrupt", error, {
          project_id: projectId,
          episode_id: episodeId,
          file: name,
        });
        continue;
      }
      if (v.episode_id !== episodeId) continue;
      if (!latest || v.revision > latest.revision) latest = v;
    }
    return latest ? clone(latest.project) : null;
  }

  /** Persist a job record atomically. */
  async saveJob(record: DramaJobRecord): Promise<void> {
    try {
      await writeFileAtomic(this.jobPath(record.account, record.job_id), JSON.stringify(record, null, 2));
    } catch (error) {
      logDrama("error", "store.save_job_failed", error, {
        job_id: record.job_id,
        status: record.status,
      });
      throw error;
    }
  }

  /** Read one job by id within an account. */
  async loadJob(account: string, jobId: string): Promise<DramaJobRecord | null> {
    let raw: string;
    try {
      raw = await readFile(this.jobPath(account, jobId), "utf8");
    } catch (error) {
      if (!isEnoent(error)) {
        logDrama("error", "store.job_read_failed", error, { job_id: jobId });
      }
      return null;
    }
    try {
      return JSON.parse(raw) as DramaJobRecord;
    } catch (error) {
      logDrama("error", "store.job_file_corrupt", error, { job_id: jobId });
      return null;
    }
  }

  /** All jobs for an account (used by recovery and dedup scans). */
  async listJobs(account: string): Promise<DramaJobRecord[]> {
    const dir = join(this.accountDir(account), "jobs");
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (!isEnoent(error)) {
        logDrama("error", "store.job_dir_failed", error);
      }
      return [];
    }
    const out: DramaJobRecord[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        out.push(JSON.parse(await readFile(join(dir, name), "utf8")) as DramaJobRecord);
      } catch (error) {
        logDrama("error", "store.job_file_corrupt", error, { file: name });
        continue;
      }
    }
    return out;
  }

  /**
   * Atomically claim a submit key to its job id before any queue visibility.
   *
   * Two concurrent submissions of the same version race on `open(..., "wx")`;
   * exactly one wins and the loser resolves to the winner's persisted job
   * (no duplicate job, no double charge).
   */
  async claimJob(
    account: string,
    submitKey: string,
    factory: (jobId: string) => DramaJobRecord,
  ): Promise<{ job: DramaJobRecord; fresh: boolean }> {
    const dir = join(this.accountDir(account), "claims");
    await mkdir(dir, { recursive: true });
    const path = this.claimPath(account, submitKey);
    const jobId = `drj_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    let handle;
    try {
      handle = await open(path, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const claim = JSON.parse(await readFile(path, "utf8")) as { job_id: string };
      // The winner writes the claim before its atomic job file; wait briefly
      // for that write to land instead of failing on an in-flight race.
      let existing = await this.loadJob(account, claim.job_id);
      for (let i = 0; !existing && i < 10; i += 1) {
        await new Promise((r) => setTimeout(r, 10));
        existing = await this.loadJob(account, claim.job_id);
      }
      if (!existing) throw new Error(`claim ${submitKey} has no persisted job`);
      return { job: existing, fresh: false };
    }
    try {
      await handle.writeFile(JSON.stringify({ job_id: jobId, submit_key: submitKey, at: Date.now() }, null, 2), "utf8");
    } finally {
      await handle.close();
    }
    const job = factory(jobId);
    await this.saveJob(job);
    return { job, fresh: true };
  }

  /** Drop a claim whose job could never be created (caller's cleanup hook). */
  async dropClaim(account: string, submitKey: string): Promise<void> {
    try {
      await unlink(this.claimPath(account, submitKey));
    } catch {
      // Already absent — idempotent.
    }
  }

  /**
   * Recover jobs by persisted job / attempt / event after a restart.
   *
   * - `paused` and `reconciling` are durable states and are never overwritten
   *   with an in-memory default.
   * - `queued` jobs survive the restart in the queue (no item is dropped).
   * - `rendering` jobs with unresolved billing entries enter `reconciling`
   *   (reconcile only, never blind resend); otherwise they enter retryable
   *   `failed` while preserving the completed-scene checkpoint.
   */
  async recover(account: string, unresolvedBillingKeys: Set<string> = new Set()): Promise<number> {
    const jobs = await this.listJobs(account);
    let recovered = 0;
    for (const job of jobs) {
      if (job.status === "paused" || job.status === "reconciling") {
        recovered += 1;
        continue;
      }
      if (job.status === "queued") {
        job.interrupted = true;
        job.updatedAt = Date.now();
        this.pushEvent(job, "queued", "survived restart; queued for resume", "RECOVERY_RESTART");
        await this.saveJob(job);
        recovered += 1;
        continue;
      }
      if (job.status !== "rendering") continue;
      job.interrupted = true;
      job.updatedAt = Date.now();
      for (const attempt of job.attempts) {
        if (attempt.status === "running") {
          attempt.status = "failed";
          attempt.finishedAt = Date.now();
          attempt.errorCode = "RENDER_FAILED";
        }
      }
      for (const asset of Object.values(job.checkpoint?.assets ?? {})) {
        if (asset.status === "running") asset.status = "failed";
      }
      const assets = Object.values(job.checkpoint?.assets ?? {});
      const jobBillingKeys = [
        job.submit_key,
        ...assets.map((a) => dedupKey({
          account: job.account,
          projectId: job.project_id,
          episodeId: job.episode_id,
          sceneId: a.scene_id,
          step: "imageToVideo",
          inputVersion: a.version,
        })),
      ];
      const billingUnknown = assets.some((a) => a.status === "running") ||
        jobBillingKeys.some((k) => unresolvedBillingKeys.has(k));
      if (billingUnknown) {
        job.status = "reconciling";
        this.pushEvent(job, "reconciling", "billing unknown after restart; reconcile only", "RECOVERY_RECONCILE");
      } else {
        job.status = "failed";
        this.pushEvent(job, "failed", "interrupted by restart; retryable from checkpoint", "RECOVERY_RESTART");
      }
      await this.saveJob(job);
      logDrama("info", "store.job_recovered", undefined, {
        job_id: job.job_id,
        project_id: job.project_id,
        episode_id: job.episode_id,
      });
      recovered += 1;
    }
    return recovered;
  }

  /** Append an event to a job record (mutates, does not persist). */
  pushEvent(job: DramaJobRecord, status: DramaStatus, detail: string, traceId?: string): void {
    job.events.push({ at: Date.now(), status, detail, trace_id: traceId });
  }

  /** Create a fresh job record, optionally with a pre-allocated job id. */
  newJob(params: {
    account: string;
    project: DramaProject;
    provider: string;
    dedupKey: string;
    jobId?: string;
    mode?: DramaMode;
    purpose?: DramaPurpose;
    sample_job_id?: string | null;
    spec_version?: string;
    submit_key?: string;
  }): DramaJobRecord {
    const now = Date.now();
    const jobId = params.jobId ?? `drj_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const record: DramaJobRecord = {
      job_id: jobId,
      account: params.account,
      project_id: params.project.project_id,
      episode_id: params.project.episode_id,
      revision: params.project.revision,
      status: "queued",
      progress: 0,
      output_id: null,
      provider: params.provider,
      attempts: [
        {
          attempt: params.project.render.attempt + 1,
          startedAt: now,
          finishedAt: null,
          status: "running",
          dedupKey: params.dedupKey,
        },
      ],
      events: [],
      project: clone(params.project),
      createdAt: now,
      updatedAt: now,
      mode: params.mode ?? "mock",
      purpose: params.purpose ?? params.project.purpose ?? "sample",
      sample_job_id: params.sample_job_id ?? params.project.sample_job_id ?? null,
      spec_version: params.spec_version ?? params.project.spec_version ?? "",
      submit_key: params.submit_key ?? params.dedupKey,
      checkpoint: {
        completed_scene_ids: [],
        assets: {},
        composite: { status: "pending", output_id: null, intermediates: [], retryable: false },
      },
      failed_scene_ids: [],
      generation: 0,
      playback_token: null,
      delivery: null,
    };
    this.pushEvent(record, "queued", "job created under dedup key");
    return record;
  }
}

/** Filesystem-safe name segment. */
function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "unnamed";
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
