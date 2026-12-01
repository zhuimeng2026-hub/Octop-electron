/**
 * The video job manager: the Electron port of the Go shell's `video.go`.
 *
 * It owns the render lifecycle — download the package, verify it, run the
 * worker, publish the result — and the job list the dashboard polls.
 *
 * Invariants kept from the Go shell (docs/design/desktop-video-bridge-contract.md §3):
 *
 * - The owner comes from the server's `/api/auth/me`, never from the page.
 * - One render runs at a time; a conflicting `start` returns BUSY. No queue.
 * - A job is completed only after the worker exits cleanly *and* a non-empty
 *   MP4 was verified on disk.
 * - The token never reaches a job file or a log line.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

import AdmZip from "adm-zip";

import { signalTree } from "../supervisor/process-tree";
import { videoWorkerEnv } from "./worker-env";
import { extractVideoPackage } from "./package-reader";
import {
  acquireRenderSlot,
  releaseRenderSlot,
  renderSlot,
  type RenderReservation,
} from "./render-slot";
import { draftScriptHash, semanticScriptHash } from "./script-hash";
import {
  VideoJobError,
  type VideoJob,
  type VideoJobRecord,
  type VideoOutput,
  type VideoTargetRequest,
} from "./job-types";
import { VideoJobStore, publicJob, randomToken } from "./job-store";

/** The Go shell refused packages above 2 GiB. */
const PACKAGE_LIMIT = 2 << 30;

/** One render may take this long before the shell gives up. */
const RENDER_TIMEOUT_MS = 30 * 60_000;

/**
 * Origin that serves finished videos.
 *
 * The URL must be absolute: the dashboard may be loaded from `octop://app`,
 * from a Vite dev server, or from a remote thin-shell origin. A relative
 * `/video/...` would resolve against whichever origin the page happens to
 * use, pointing at a host that has no video route. The shell's privileged
 * `octop` scheme is always registered, so it is a stable base in every mode.
 */
const VIDEO_STREAM_ORIGIN = "octop://app";

/** Build the capability-guarded URL the page puts in a `<video src>`. */
function streamURL(jobId: string, capability: string, targetId?: string): string {
  return targetId
    ? `${VIDEO_STREAM_ORIGIN}/video/${jobId}/${capability}/${targetId}`
    : `${VIDEO_STREAM_ORIGIN}/video/${jobId}/${capability}`;
}

/**
 * Exports a finished video through a native save dialog.
 *
 * The main process provides the implementation; the job manager only knows
 * the file name and the source path.
 */
export interface VideoExporter {
  /** False when the user dismissed the dialog. */
  save(fileName: string, sourcePath: string): Promise<boolean>;
}

export interface VideoJobManagerOptions {
  /** Base URL of the server that owns the projects. */
  baseURL: () => string | null;
  /** Where the job working files live. */
  octopHome: string;
  /** The installed render runtime (exe-sibling `video-runtime/`). */
  runtimeDir: string;
  greenTemp?: string;
  /** Identifies the server; jobs of two servers never share a namespace. */
  serverScope: string;
  logger: (line: string) => void;
  /** Native save dialog, supplied by the main process. */
  exporter?: VideoExporter;
}

interface WorkerEvent {
  type?: string;
  stage?: string;
  progress?: number;
  output?: string;
  code?: string;
  targetId?: string;
  errorCode?: string;
  outputs?: { targetId?: string; output?: string }[];
}

/** Project ids are used in URLs and directory names, so keep them boring. */
export function validProjectId(id: string): boolean {
  if (!id || id.length > 128) return false;
  return /^[A-Za-z0-9_-]+$/.test(id);
}

/** Reject a target list that could not be rendered as asked. */
export function validVideoTargets(targets: VideoTargetRequest[]): boolean {
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > 16) return false;
  const seen = new Set<string>();
  const filenames = new Set<string>();
  for (const target of targets) {
    if (!validProjectId(target.id) || seen.has(target.id)) return false;
    if (target.width < 2 || target.width > 4096 || target.width % 2 !== 0) return false;
    if (target.height < 2 || target.height > 4096 || target.height % 2 !== 0) return false;
    if (target.fps < 1 || target.fps > 120) return false;
    if (
      target.profile &&
      target.profile !== "short_vertical" &&
      target.profile !== "landscape" &&
      target.profile !== "square" &&
      target.profile !== "custom"
    ) {
      return false;
    }
    const name = target.filename;
    if (!name || name.includes("/") || name.includes("\\")) return false;
    if (!name.toLowerCase().endsWith(".mp4") || name === ".mp4") return false;
    if (name !== name.trim()) return false;
    const key = name.toLowerCase();
    if (filenames.has(key)) return false;
    filenames.add(key);
    seen.add(target.id);
  }
  return true;
}

/** Same targets, in the same order. */
function sameTargets(a: VideoTargetRequest[] = [], b: VideoTargetRequest[] = []): boolean {
  if (a.length !== b.length) return false;
  return a.every((target, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      target.id === other.id &&
      target.platform === other.platform &&
      target.profile === other.profile &&
      target.width === other.width &&
      target.height === other.height &&
      target.fps === other.fps &&
      target.filename === other.filename
    );
  });
}

/**
 * A file name that is safe on every platform.
 *
 * The Go shell stripped the characters Windows forbids and fell back to
 * "octop-video"; the page shows this name next to the file, so it stays
 * readable.
 */
export function safeVideoName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*]/g, "").replace(/[\x00-\x1f]/g, "");
  const trimmed = cleaned.trim().replace(/[. ]+$/, "");
  return trimmed || "octop-video";
}

/** Read the target list out of the bridge payload. */
export function readTargets(value: unknown): VideoTargetRequest[] {
  if (!Array.isArray(value)) return [];
  return value as VideoTargetRequest[];
}

/** The file a target is expected to produce, if the name matches the request. */
function expectedTargetOutput(
  outDir: string,
  targets: VideoTargetRequest[],
  id: string,
  output: string,
): string | null {
  const target = targets.find((item) => item.id === id);
  if (!target) return null;
  const expected = join(outDir, target.filename);
  if (output !== expected) return null;
  return expected;
}

export class VideoJobManager {
  private readonly options: VideoJobManagerOptions;
  private readonly store: VideoJobStore;
  private readonly jobs = new Map<string, VideoJobRecord>();
  private readonly loaded = new Set<string>();
  private worker: ChildProcess | null = null;
  private workerJob = "";
  private workerCancel: (() => void) | null = null;
  private workerJobCancel: (() => void) | null = null;

  constructor(options: VideoJobManagerOptions) {
    this.options = options;
    this.store = new VideoJobStore(options.octopHome, options.serverScope);
  }

  /** Resolve the owner id from the server. Never trust the page's claim. */
  private async owner(token: string): Promise<string> {
    const base = this.options.baseURL();
    if (!base) throw new VideoJobError("RUNTIME_UNAVAILABLE");
    const response = await fetch(`${base.replace(/\/$/, "")}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => {
      throw new VideoJobError("INTERNAL");
    });
    if (response.status === 401 || response.status === 403) throw new VideoJobError("AUTH_REQUIRED");
    if (!response.ok) throw new VideoJobError("INTERNAL");
    const who = (await response.json().catch(() => null)) as { id?: unknown } | null;
    if (!who || who.id === undefined || who.id === null) throw new VideoJobError("AUTH_REQUIRED");
    return String(who.id);
  }

  /** The hash of the confirmed script, used to detect a changed plan. */
  private async confirmedScriptHash(token: string, projectId: string): Promise<string> {
    const base = this.options.baseURL();
    if (!base) throw new VideoJobError("RUNTIME_UNAVAILABLE");
    const response = await fetch(
      `${base.replace(/\/$/, "")}/api/product-library/projects/${encodeURIComponent(projectId)}/storyboard`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      },
    ).catch(() => {
      throw new VideoJobError("INTERNAL");
    });
    if (response.status === 401 || response.status === 403) throw new VideoJobError("AUTH_REQUIRED");
    if (response.status === 404) throw new VideoJobError("NOT_FOUND");
    if (!response.ok) throw new VideoJobError("INTERNAL");
    // Keep the raw text: the script's number literals must survive verbatim to
    // match the hash of the script file inside the downloaded package.
    const raw = await response.text().catch(() => "");
    let draft: { confirmed?: unknown } | null = null;
    try {
      draft = JSON.parse(raw) as { confirmed?: unknown };
    } catch {
      throw new VideoJobError("PLAN_CHANGED");
    }
    if (!draft || draft.confirmed !== true) throw new VideoJobError("PLAN_NOT_CONFIRMED");
    try {
      return draftScriptHash(raw);
    } catch {
      throw new VideoJobError("PLAN_CHANGED");
    }
  }

  /** Load the owner's jobs into memory once per owner. */
  private async load(ownerId: string): Promise<void> {
    if (this.loaded.has(ownerId)) return;
    this.loaded.add(ownerId);
    for (const record of await this.store.load(ownerId)) {
      this.jobs.set(record.job.id, record);
    }
  }

  /** A job as the page sees it. */
  private snapshot(record: VideoJobRecord): VideoJob {
    const job = publicJob(record);
    if (job.state === "completed") {
      job.videoUrl = record.capability ? streamURL(job.id, record.capability) : undefined;
      job.targets = job.targets?.map((target) => {
        const capability = record.targetCapabilities?.[target.id];
        return {
          ...target,
          videoUrl:
            target.status === "completed" && capability
              ? streamURL(job.id, capability, target.id)
              : undefined,
        };
      });
    } else {
      job.videoUrl = undefined;
    }
    return job;
  }

  /** Every job of one owner. */
  async list(token: string): Promise<VideoJob[]> {
    const ownerId = await this.owner(token);
    await this.load(ownerId);
    const out: VideoJob[] = [];
    for (const record of this.jobs.values()) {
      if (record.job.ownerId === ownerId) out.push(this.snapshot(record));
    }
    return out;
  }

  /** One job of one owner. */
  async get(token: string, jobId: string): Promise<VideoJob> {
    const ownerId = await this.owner(token);
    await this.load(ownerId);
    const record = this.jobs.get(jobId);
    if (!record || record.job.ownerId !== ownerId) throw new VideoJobError("NOT_FOUND");
    return this.snapshot(record);
  }

  /** Start a single-target render. */
  async start(token: string, projectId: string): Promise<VideoJob> {
    return this.startWithTargets(token, projectId, []);
  }

  /** Start a multi-target render. */
  async startVariants(
    token: string,
    projectId: string,
    targets: VideoTargetRequest[],
  ): Promise<VideoJob> {
    if (!validVideoTargets(targets)) throw new VideoJobError("INVALID_TARGETS");
    if (!this.batchSupported()) throw new VideoJobError("BATCH_UNAVAILABLE");
    return this.startWithTargets(token, projectId, targets);
  }

  /** Whether the installed runtime can render a target batch. */
  private batchSupported(): boolean {
    return this.runtimeManifest?.outputBatchVersion === 1;
  }

  /** The installed runtime's manifest, or null when it is not usable. */
  private runtimeManifest: { templateVersion?: number; outputBatchVersion?: number } | null = null;

  /** Read the runtime manifest once. The runtime cannot change while running. */
  async loadRuntimeManifest(): Promise<void> {
    try {
      const raw = await readFile(join(this.options.runtimeDir, "runtime.json"), "utf8");
      const manifest = JSON.parse(raw) as {
        schema?: string;
        templateVersion?: number;
        outputBatchVersion?: number;
      };
      this.runtimeManifest =
        manifest.schema === "octop-desktop-video-runtime/1" && manifest.templateVersion === 1
          ? manifest
          : null;
    } catch {
      this.runtimeManifest = null;
    }
  }

  /** Start a render, reusing a matching job when one exists. */
  private async startWithTargets(
    token: string,
    projectId: string,
    targets: VideoTargetRequest[],
  ): Promise<VideoJob> {
    if (!validProjectId(projectId)) throw new VideoJobError("NOT_FOUND");
    const ownerId = await this.owner(token);
    const scriptHash = await this.confirmedScriptHash(token, projectId);
    await this.load(ownerId);

    // One render at a time, across both bridges. The Go shell shared a
    // single `active` field between the video manager and the material
    // library (desktop/src/library_render.go:71-75); the Electron port keeps
    // that invariant through the shared slot.
    const slot = renderSlot();
    if (slot) {
      const active = slot.source === "video" ? this.jobs.get(slot.jobId) : undefined;
      if (
        active &&
        active.job.ownerId === ownerId &&
        active.job.projectId === projectId &&
        active.scriptHash === scriptHash &&
        sameTargets(active.targets, targets)
      ) {
        return this.snapshot(active);
      }
      throw new VideoJobError("BUSY");
    }

    // A completed job for the same plan is reusable as-is.
    for (const record of this.jobs.values()) {
      if (
        record.job.ownerId === ownerId &&
        record.job.projectId === projectId &&
        record.job.state === "completed" &&
        record.scriptHash === scriptHash &&
        sameTargets(record.targets, targets)
      ) {
        return this.snapshot(record);
      }
    }

    const id = randomToken();
    const job: VideoJob = {
      id,
      projectId,
      ownerId,
      name: "视频",
      state: "preparing",
      progress: null,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    if (targets.length > 0) {
      job.targets = targets.map<VideoOutput>((target) => ({
        id: target.id,
        platform: target.platform,
        filename: target.filename,
        width: target.width,
        height: target.height,
        fps: target.fps,
        status: "queued",
      }));
    }
    const record: VideoJobRecord = {
      job,
      dataDir: "",
      output: "",
      capability: "",
      scriptHash,
      targets: targets.length > 0 ? targets : undefined,
    };
    this.jobs.set(id, record);
    // Take the shared slot. The check above already saw it free, so this
    // cannot fail; if it ever does, the job must not start.
    if (!acquireRenderSlot({ source: "video", jobId: id })) {
      this.jobs.delete(id);
      throw new VideoJobError("BUSY");
    }
    try {
      await this.store.persist(record);
    } catch (error) {
      // The job never reached disk, so nothing will ever release the slot.
      releaseRenderSlot({ source: "video", jobId: id });
      this.jobs.delete(id);
      throw error;
    }
    void this.run(record, token);
    return this.snapshot(record);
  }

  /** Move a job to a new state and persist it. */
  private async update(
    record: VideoJobRecord,
    state: VideoJob["state"],
    errorCode: string,
    progress: number | null,
  ): Promise<void> {
    if (record.job.state === "cancelled" || record.job.state === "interrupted") return;
    record.job.state = state;
    record.job.errorCode = errorCode || undefined;
    record.job.progress = progress;
    record.job.updatedAt = Math.floor(Date.now() / 1000);
    await this.store.persist(record);
  }

  /** Move one target of a batch to a new state. */
  private async updateTarget(
    record: VideoJobRecord,
    id: string,
    state: VideoOutput["status"],
    errorCode: string,
  ): Promise<void> {
    const target = record.job.targets?.find((item) => item.id === id);
    if (!target) return;
    target.status = state;
    target.errorCode = errorCode || undefined;
    await this.store.persist(record);
  }

  /** Download, verify and render one job. */
  private async run(record: VideoJobRecord, token: string): Promise<void> {
    try {
      await this.update(record, "downloading", "", null);
      const base = this.options.baseURL();
      if (!base) throw new VideoJobError("RUNTIME_UNAVAILABLE");

      const response = await fetch(
        `${base.replace(/\/$/, "")}/api/product-library/projects/${encodeURIComponent(record.job.projectId)}/storyboard-package`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(RENDER_TIMEOUT_MS),
        },
      ).catch(() => {
        throw new VideoJobError("DOWNLOAD_FAILED");
      });
      if (response.status === 409) throw new VideoJobError("PLAN_NOT_CONFIRMED");
      if (response.status === 401 || response.status === 403) throw new VideoJobError("AUTH_REQUIRED");
      if (!response.ok) throw new VideoJobError("DOWNLOAD_FAILED");

      const jobDir = this.store.jobDir(record.job.ownerId, record.job.id);
      await mkdir(jobDir, { recursive: true, mode: 0o700 });
      const zipPath = join(jobDir, "package.zip");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > PACKAGE_LIMIT) throw new VideoJobError("DOWNLOAD_FAILED");
      await writeFile(zipPath, bytes, { mode: 0o600 });

      const dataDir = join(jobDir, "data");
      let extracted;
      try {
        extracted = await extractVideoPackage(zipPath, dataDir, record.job.projectId);
      } catch {
        throw new VideoJobError("PACKAGE_INVALID");
      } finally {
        await rm(zipPath, { force: true });
      }

      // The package's script must still be the plan the user confirmed.
      const scriptBytes = await readFile(join(dataDir, "script.json"), "utf8");
      if (semanticScriptHash(scriptBytes) !== record.scriptHash) {
        throw new VideoJobError("PLAN_CHANGED");
      }

      record.dataDir = dataDir;
      record.job.name = extracted.name;
      await this.store.persist(record);

      await this.render(record);
    } catch (error) {
      await this.fail(record, error);
    } finally {
      releaseRenderSlot({ source: "video", jobId: record.job.id });
    }
  }

  /** Fail a job unless it was already cancelled or interrupted. */
  private async fail(record: VideoJobRecord, error: unknown): Promise<void> {
    if (record.job.state === "cancelled" || record.job.state === "interrupted") return;
    const code = error instanceof VideoJobError ? error.code : "INTERNAL";
    record.job.state = "failed";
    record.job.errorCode = code;
    record.job.progress = null;
    record.job.updatedAt = Math.floor(Date.now() / 1000);
    await this.store.persist(record);
    this.options.logger(`video job ${record.job.id} failed: ${code}`);
  }

  /** Run the render worker and publish its result. */
  private async render(record: VideoJobRecord): Promise<void> {
    const runtimeDir = this.options.runtimeDir;
    const nodeName = process.platform === "win32" ? "node.exe" : "node";
    const nodePath = join(runtimeDir, nodeName);
    const workerPath = join(runtimeDir, "desktop-worker.mjs");
    const nodeStat = await stat(nodePath).catch(() => null);
    const workerStat = await stat(workerPath).catch(() => null);
    if (!nodeStat?.isFile() || !workerStat?.isFile()) throw new VideoJobError("RUNTIME_MISSING");

    const outDir = join(this.store.jobDir(record.job.ownerId, record.job.id), "out");
    await mkdir(outDir, { recursive: true, mode: 0o700 });
    // The worker treats `--out` as the *directory* it writes targets into when
    // `--targets` is present, and as the single output file otherwise. Passing
    // the file in batch mode makes the worker write to `<final.mp4>/<name>`,
    // which never matches the `<outDir>/<name>` the manifest expects.
    const batch = Boolean(record.targets && record.targets.length > 0);
    const output = batch ? outDir : join(outDir, "final.mp4");
    const args = [workerPath, "--project", record.dataDir, "--out", output];
    if (batch) {
      args.push("--targets", JSON.stringify(record.targets));
    }

    const child = spawn(nodePath, args, {
      cwd: outDir,
      env: videoWorkerEnv(runtimeDir, outDir, this.options.greenTemp),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.worker = child;
    this.workerJob = record.job.id;

    const abort = new AbortController();
    this.workerCancel = () => abort.abort();
    this.workerJobCancel = () => abort.abort();
    const timer = setTimeout(() => {
      this.options.logger(`video job ${record.job.id} timed out`);
      abort.abort();
      signalTree(child, "SIGKILL");
    }, RENDER_TIMEOUT_MS);

    await this.update(record, "rendering", "", null);

    void (async () => {
      if (!child.stderr) return;
      for await (const chunk of child.stderr) {
        const line = String(chunk).trim();
        if (line) this.options.logger(`video worker stderr: ${line.slice(0, 500)}`);
      }
    })();

    let workerError = "";
    let batchDone = false;
    const completedTargets: Record<string, string> = {};

    try {
      if (child.stdout) {
        let buffer = "";
        for await (const chunk of child.stdout) {
          buffer += String(chunk);
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            let event: WorkerEvent;
            try {
              event = JSON.parse(line.trim()) as WorkerEvent;
            } catch {
              continue;
            }
            await this.handleWorkerEvent(record, event, outDir, completedTargets, (code) => {
              workerError = code;
            }, () => {
              batchDone = true;
            });
          }
        }
      }
      const exitCode = await new Promise<number | null>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve(child.exitCode);
          return;
        }
        child.once("close", (code) => resolve(code));
      });
      if (exitCode !== 0) {
        const cancelled = record.job.state === "cancelled" || record.job.state === "interrupted";
        throw new VideoJobError(cancelled ? "CANCELLED" : "RENDER_FAILED");
      }
    } finally {
      clearTimeout(timer);
      this.worker = null;
      this.workerJob = "";
      this.workerCancel = null;
      this.workerJobCancel = null;
    }

    if (workerError) {
      if (workerError === "CANCELLED") {
        await this.update(record, "cancelled", "CANCELLED", null);
        return;
      }
      throw new VideoJobError(workerError === "RENDER_FAILED" ? "RENDER_FAILED" : "RENDER_FAILED");
    }
    if (record.job.state === "cancelled" || record.job.state === "interrupted") {
      throw new VideoJobError("CANCELLED");
    }

    if (record.targets && record.targets.length > 0) {
      if (!batchDone || Object.keys(completedTargets).length === 0) {
        throw new VideoJobError("RENDER_FAILED");
      }
      const manifestPath = join(outDir, "manifest.json");
      const targetOutputs: Record<string, string> = {};
      const targetCapabilities: Record<string, string> = {};
      for (const [id, path] of Object.entries(completedTargets)) {
        targetOutputs[id] = path;
        targetCapabilities[id] = randomToken();
      }
      await this.writeBatchManifest(manifestPath, record);
      record.output = manifestPath;
      record.targetOutputs = targetOutputs;
      record.targetCapabilities = targetCapabilities;
      record.capability = randomToken();
      await this.update(record, "completed", "", null);
      return;
    }

    const finalStat = await stat(output).catch(() => null);
    if (!finalStat?.isFile() || finalStat.size === 0) throw new VideoJobError("RENDER_FAILED");
    record.output = output;
    record.capability = randomToken();
    await this.update(record, "completed", "", null);
  }

  /** Fold one worker event into the job state. */
  private async handleWorkerEvent(
    record: VideoJobRecord,
    event: WorkerEvent,
    outDir: string,
    completedTargets: Record<string, string>,
    setError: (code: string) => void,
    setBatchDone: () => void,
  ): Promise<void> {
    switch (event.type) {
      case "stage":
        if (event.stage === "preparing" || event.stage === "rendering" || event.stage === "saving") {
          await this.update(record, event.stage, "", null);
        }
        return;
      case "progress":
        if (typeof event.progress === "number" && event.progress >= 0 && event.progress <= 1) {
          if (event.targetId) await this.updateTarget(record, event.targetId, "rendering", "");
          await this.update(record, "rendering", "", event.progress);
        }
        return;
      case "target-start":
        if (event.targetId) await this.updateTarget(record, event.targetId, "rendering", "");
        return;
      case "target-complete": {
        if (!event.targetId || !event.output) return;
        const expected = expectedTargetOutput(outDir, record.targets ?? [], event.targetId, event.output);
        if (!expected) return;
        const fileStat = await stat(expected).catch(() => null);
        if (!fileStat?.isFile() || fileStat.size === 0) return;
        completedTargets[event.targetId] = expected;
        await this.updateTarget(record, event.targetId, "completed", "");
        return;
      }
      case "target-failed":
        if (event.targetId) {
          await this.updateTarget(record, event.targetId, "failed", event.errorCode || "RENDER_FAILED");
        }
        return;
      case "batch-complete": {
        setBatchDone();
        for (const output of event.outputs ?? []) {
          if (!output.targetId || !output.output) continue;
          const expected = expectedTargetOutput(outDir, record.targets ?? [], output.targetId, output.output);
          if (expected && completedTargets[output.targetId]) completedTargets[output.targetId] = expected;
        }
        return;
      }
      case "error":
        setError(event.code || "RENDER_FAILED");
        if (event.code === "CANCELLED") await this.update(record, "cancelled", "CANCELLED", null);
        return;
      default:
        return;
    }
  }

  /** Write the batch manifest that ships inside the exported ZIP. */
  private async writeBatchManifest(path: string, record: VideoJobRecord): Promise<void> {
    const manifest = {
      schema: "octop-video-output-manifest/1",
      projectId: record.job.projectId,
      scriptSha256: record.scriptHash,
      targets: (record.targets ?? []).map((target) => {
        const output = record.job.targets?.find((item) => item.id === target.id);
        return {
          ...target,
          status: output?.status ?? "queued",
          errorCode: output?.errorCode,
        };
      }),
    };
    await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  }

  /** Cancel a running job. A finished job is returned unchanged. */
  async cancel(token: string, jobId: string): Promise<VideoJob> {
    const ownerId = await this.owner(token);
    await this.load(ownerId);
    const record = this.jobs.get(jobId);
    if (!record || record.job.ownerId !== ownerId) throw new VideoJobError("NOT_FOUND");
    if (
      record.job.state === "completed" ||
      record.job.state === "failed" ||
      record.job.state === "cancelled"
    ) {
      return this.snapshot(record);
    }
    record.job.state = "cancelled";
    record.job.errorCode = "CANCELLED";
    record.job.progress = null;
    record.job.updatedAt = Math.floor(Date.now() / 1000);
    await this.store.persist(record);
    releaseRenderSlot({ source: "video", jobId });
    if (this.workerJob === jobId) {
      this.workerCancel?.();
      if (this.worker) signalTree(this.worker, "SIGKILL");
    }
    return this.snapshot(record);
  }

  /** Retry a failed, cancelled or interrupted job. */
  async retry(token: string, jobId: string): Promise<VideoJob> {
    const ownerId = await this.owner(token);
    await this.load(ownerId);
    if (renderSlot()) throw new VideoJobError("BUSY");
    const record = this.jobs.get(jobId);
    if (!record || record.job.ownerId !== ownerId) throw new VideoJobError("NOT_FOUND");
    if (record.job.state === "completed") return this.snapshot(record);
    if (
      record.job.state !== "failed" &&
      record.job.state !== "cancelled" &&
      record.job.state !== "interrupted"
    ) {
      return this.snapshot(record);
    }
    // Take the slot before touching the record: a failed acquisition must not
    // leave the job parked in "preparing" with nothing running.
    if (!acquireRenderSlot({ source: "video", jobId: record.job.id })) {
      throw new VideoJobError("BUSY");
    }
    record.job.state = "preparing";
    record.job.errorCode = undefined;
    record.job.progress = null;
    record.job.updatedAt = Math.floor(Date.now() / 1000);
    try {
      await this.store.persist(record);
    } catch (error) {
      releaseRenderSlot({ source: "video", jobId: record.job.id });
      throw error;
    }
    void this.run(record, token);
    return this.snapshot(record);
  }

  /** The file a completed job exports. */
  async outputPath(token: string, jobId: string): Promise<{ record: VideoJobRecord; output: string }> {
    const ownerId = await this.owner(token);
    await this.load(ownerId);
    const record = this.jobs.get(jobId);
    if (!record || record.job.ownerId !== ownerId) throw new VideoJobError("NOT_FOUND");
    if (record.job.state !== "completed") throw new VideoJobError("NOT_FOUND");
    return { record, output: record.output };
  }

  /** Export one finished video through the native save dialog. */
  async save(token: string, jobId: string): Promise<{ saved: boolean }> {
    const exporter = this.options.exporter;
    if (!exporter) throw new VideoJobError("SAVE_FAILED");
    const { record, output } = await this.outputPath(token, jobId);
    const fileName = `${safeVideoName(record.job.name)}.mp4`;
    const saved = await exporter.save(fileName, output);
    return { saved };
  }

  /** Export a finished batch as one ZIP through the native save dialog. */
  async saveBatch(token: string, jobId: string): Promise<{ saved: boolean }> {
    const exporter = this.options.exporter;
    if (!exporter) throw new VideoJobError("SAVE_FAILED");
    const { record, outputs } = await this.batchOutputs(token, jobId);
    const fileName = `${safeVideoName(record.job.name)}-outputs.zip`;
    const archivePath = join(this.store.jobDir(record.job.ownerId, record.job.id), "outputs.zip");
    await this.writeBatchArchive(archivePath, record, outputs);
    try {
      const saved = await exporter.save(fileName, archivePath);
      return { saved };
    } finally {
      await rm(archivePath, { force: true });
    }
  }

  /** The target files of a completed batch job. */
  async batchOutputs(
    token: string,
    jobId: string,
  ): Promise<{ record: VideoJobRecord; outputs: { filename: string; path: string }[] }> {
    const { record } = await this.outputPath(token, jobId);
    const outputs: { filename: string; path: string }[] = [];
    for (const target of record.job.targets ?? []) {
      const path = record.targetOutputs?.[target.id];
      if (!path) continue;
      outputs.push({ filename: target.filename, path });
    }
    if (outputs.length === 0) throw new VideoJobError("NOT_FOUND");
    return { record, outputs };
  }

  /** Build the exported ZIP: the batch manifest plus every finished target. */
  private async writeBatchArchive(
    path: string,
    record: VideoJobRecord,
    outputs: { filename: string; path: string }[],
  ): Promise<void> {
    const archive = new AdmZip();
    const manifestPath = join(this.store.jobDir(record.job.ownerId, record.job.id), "out", "manifest.json");
    const manifest = await readFile(manifestPath).catch(() => null);
    if (manifest) archive.addFile("manifest.json", manifest);
    for (const output of outputs) {
      const data = await readFile(output.path).catch(() => null);
      if (!data) continue;
      archive.addFile(output.filename, data);
    }
    await writeFile(path, archive.toBuffer(), { mode: 0o600 });
  }

  /** Resolve a capability-guarded stream request to a file. */
  resolveStream(
    jobId: string,
    capability: string,
    targetId?: string,
  ): { path: string; fileName: string } | null {
    const record = this.jobs.get(jobId);
    if (!record || record.job.state !== "completed") return null;
    if (targetId) {
      if (record.targetCapabilities?.[targetId] !== capability) return null;
      const path = record.targetOutputs?.[targetId];
      if (!path) return null;
      const target = record.job.targets?.find((item) => item.id === targetId);
      return { path, fileName: target?.filename ?? "video.mp4" };
    }
    if (record.capability !== capability) return null;
    if (!record.output) return null;
    return { path: record.output, fileName: `${record.job.name || "video"}.mp4` };
  }

  /** Stop every running worker. Called when the shell quits. */
  shutdown(): void {
    this.workerCancel?.();
    if (this.worker) signalTree(this.worker, "SIGKILL");
    this.worker = null;
  }
}

/** Stream a file to a response, honouring Range requests. */
export async function streamVideoFile(
  path: string,
  fileName: string,
  request: Request,
  range: { start: number; end: number } | null,
): Promise<Response> {
  const size = (await stat(path)).size;
  const headers: Record<string, string> = {
    "Content-Type": "video/mp4",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Content-Disposition": `inline; filename="${fileName.replace(/[^\w.-]/g, "_")}"`,
  };
  if (request.method === "HEAD") {
    headers["Content-Length"] = String(size);
    return new Response(null, { status: 200, headers });
  }
  if (range) {
    if (range.start < 0 || range.end < range.start || range.start >= size) {
      headers["Content-Range"] = `bytes */${size}`;
      return new Response(null, { status: 416, headers });
    }
    const end = Math.min(range.end, size - 1);
    const length = end - range.start + 1;
    headers["Content-Range"] = `bytes ${range.start}-${end}/${size}`;
    headers["Content-Length"] = String(length);
    return new Response(Readable.toWeb(createReadStream(path, { start: range.start, end })) as ReadableStream, {
      status: 206,
      headers,
    });
  }
  headers["Content-Length"] = String(size);
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers });
}
