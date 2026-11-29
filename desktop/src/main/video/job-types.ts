/**
 * Video job records shared by the renderer bridge.
 *
 * The shape mirrors the retired Go shell (`desktop/src/video.go`): the
 * dashboard reads these fields by name, so renaming one breaks the page.
 */

/** Lifecycle of a render job. The dashboard maps each to a progress label. */
export type VideoJobState =
  | "preparing"
  | "downloading"
  | "rendering"
  | "saving"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface VideoJob {
  id: string;
  projectId: string;
  /** Owner id from the server; the page filters its own jobs by this. */
  ownerId: string;
  name: string;
  state: VideoJobState;
  /** 0–1 for measurable stages only; null when the stage has no measure. */
  progress: number | null;
  errorCode?: string;
  /** Only set for a completed job, and only over the loopback stream. */
  videoUrl?: string;
  /** Unix seconds. */
  updatedAt: number;
  targets?: VideoOutput[];
}

export interface VideoOutput {
  id: string;
  platform?: string;
  filename: string;
  width: number;
  height: number;
  fps: number;
  status: "queued" | "rendering" | "completed" | "failed";
  errorCode?: string;
  videoUrl?: string;
}

export interface VideoTargetRequest {
  id: string;
  platform?: string;
  profile?: "short_vertical" | "landscape" | "square" | "custom";
  width: number;
  height: number;
  fps: number;
  filename: string;
}

/** One persisted job. Only `job` crosses the bridge; the rest is shell state. */
export interface VideoJobRecord {
  job: VideoJob;
  /** Directory holding the extracted package for this job. */
  dataDir: string;
  /** Final MP4 for a single-target job, or the batch manifest for a batch. */
  output: string;
  /** Unguessable capability token guarding the single-target stream. */
  capability: string;
  /** Semantic hash of the confirmed script this job was built from. */
  scriptHash: string;
  targets?: VideoTargetRequest[];
  /** Target id → rendered file on disk. */
  targetOutputs?: Record<string, string>;
  /** Target id → unguessable token guarding that target's stream. */
  targetCapabilities?: Record<string, string>;
}

/** The subset of the Go shell's error codes the video bridge returns. */
export type VideoJobErrorCode =
  | "AUTH_REQUIRED"
  | "NOT_FOUND"
  | "PLAN_NOT_CONFIRMED"
  | "PLAN_CHANGED"
  | "BUSY"
  | "DOWNLOAD_FAILED"
  | "PACKAGE_INVALID"
  | "RUNTIME_UNAVAILABLE"
  | "RUNTIME_MISSING"
  | "BATCH_UNAVAILABLE"
  | "INVALID_TARGETS"
  | "RENDER_FAILED"
  | "SAVE_FAILED"
  | "CANCELLED"
  | "INTERNAL";

export class VideoJobError extends Error {
  readonly code: VideoJobErrorCode;

  constructor(code: VideoJobErrorCode) {
    super(code);
    this.name = "VideoJobError";
    this.code = code;
  }
}
