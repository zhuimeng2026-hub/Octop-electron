/**
 * Persistent store for video jobs.
 *
 * Layout mirrors the Go shell: one directory per owner below a per-server
 * root, one JSON file per job. The owner directory is keyed by a hash of the
 * owner id, so the id itself never reaches the disk, and jobs of two servers
 * (local backend vs remote service) never share a namespace.
 */

import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "../storage/atomic-write";
import {
  legacyVideoJobsRoot,
  migrateLegacyIfPresent,
  migrationManifestPath,
  opaqueUserId,
  userVideoJobsRoot,
} from "../storage/user-data-root";

import type { VideoJob, VideoJobRecord } from "./job-types";

/** An unguessable token used to authorise one video stream. */
export function randomToken(): string {
  return randomBytes(16).toString("hex");
}

export class VideoJobStore {
  private readonly octopHome: string;
  private readonly serverScope: string;
  private readonly migrated = new Set<string>();
  private readonly migrating = new Map<string, Promise<void>>();

  constructor(
    octopHome: string,
    /** Identifies the server the jobs belong to. */
    serverScope: string,
  ) {
    this.octopHome = octopHome;
    this.serverScope = serverScope;
  }

  // One opaque per-user root: users/<hash>/video-jobs/<server hash>.
  private ownerDir(ownerId: string): string {
    return userVideoJobsRoot(this.octopHome, ownerId, this.serverScope);
  }

  /** Copy a legacy owner directory into the user root once, without overwriting. */
  private async migrate(ownerId: string): Promise<void> {
    if (this.migrated.has(ownerId)) return;
    const pending = this.migrating.get(ownerId);
    if (pending) return pending;
    const run = (async () => {
      await migrateLegacyIfPresent({
        legacyDir: legacyVideoJobsRoot(this.octopHome, this.serverScope, ownerId),
        targetDir: this.ownerDir(ownerId),
        manifestPath: migrationManifestPath(this.octopHome, ownerId, "video-jobs", this.serverScope),
        kind: "video-jobs",
        userDir: opaqueUserId(ownerId),
        targetPopulated: async (dir) => {
          const entries = await readdir(dir).catch(() => [] as string[]);
          return entries.length > 0;
        },
      });
      this.migrated.add(ownerId);
    })().finally(() => {
      this.migrating.delete(ownerId);
    });
    this.migrating.set(ownerId, run);
    return run;
  }

  private jobPath(ownerId: string, jobId: string): string {
    return join(this.ownerDir(ownerId), `${jobId}.json`);
  }

  /** Write a job record atomically, so a crash never leaves a half file. */
  async persist(record: VideoJobRecord): Promise<void> {
    await this.migrate(record.job.ownerId);
    const target = this.jobPath(record.job.ownerId, record.job.id);
    // The atomic write retries the rename, so the dashboard polling this job
    // while the shell writes it does not fail the write over a transient lock.
    await writeFileAtomic(target, JSON.stringify(record, null, 2));
  }

  /**
   * Load the owner's jobs.
   *
   * A job that was mid-render when the shell died is reported as
   * `interrupted`, which the dashboard treats as retryable.
   */
  async load(ownerId: string): Promise<VideoJobRecord[]> {
    await this.migrate(ownerId);
    const dir = this.ownerDir(ownerId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const records: VideoJobRecord[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      let record: VideoJobRecord;
      try {
        record = JSON.parse(await readFile(join(dir, name), "utf8")) as VideoJobRecord;
      } catch {
        continue;
      }
      if (!record.job || record.job.ownerId !== ownerId) continue;
      if (
        record.job.state === "preparing" ||
        record.job.state === "downloading" ||
        record.job.state === "rendering" ||
        record.job.state === "saving"
      ) {
        record.job.state = "interrupted";
        record.job.progress = null;
        record.job.errorCode = "RENDER_FAILED";
        record.job.updatedAt = Math.floor(Date.now() / 1000);
        await this.persist(record);
      }
      records.push(record);
    }
    return records;
  }

  /** The directory holding one job's working files. */
  jobDir(ownerId: string, jobId: string): string {
    return join(this.ownerDir(ownerId), jobId);
  }
}

/** The public shape of a job, without the shell-internal fields. */
export function publicJob(record: VideoJobRecord): VideoJob {
  return {
    ...record.job,
    targets: record.job.targets?.map((target) => ({ ...target })),
  };
}
