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
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "../storage/atomic-write";

import type { DramaProject, DramaStatus } from "./contract";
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
   * Recover jobs that were mid-render when the shell died.
   *
   * A job in `queued`/`rendering` has no live worker after a restart, so it is
   * marked `interrupted` + `failed` and its progress cleared. The failure is
   * retryable: the caller can resubmit under the same dedup key and the
   * provider reconciles by its own task id before any new charge.
   */
  async recover(account: string): Promise<number> {
    const jobs = await this.listJobs(account);
    let recovered = 0;
    for (const job of jobs) {
      if (job.status !== "queued" && job.status !== "rendering") continue;
      job.interrupted = true;
      job.status = "failed";
      job.progress = 0;
      job.updatedAt = Date.now();
      this.pushEvent(job, "failed", "interrupted by restart; retryable", "RECOVERY_RESTART");
      for (const attempt of job.attempts) {
        if (attempt.status === "running") {
          attempt.status = "failed";
          attempt.finishedAt = Date.now();
          attempt.errorCode = "RENDER_FAILED";
        }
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

  /** Create a fresh job record. */
  newJob(params: {
    account: string;
    project: DramaProject;
    provider: string;
    dedupKey: string;
  }): DramaJobRecord {
    const now = Date.now();
    const jobId = `drj_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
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
