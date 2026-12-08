/**
 * Local-material render bridge — the Electron port of the retired Go shell's
 * `library_render.go` / `library_bridge.go` render actions.
 *
 * The four actions here are intentionally self-contained: the G1 video job
 * manager scopes jobs by a server user id resolved from `/api/auth/me`, while
 * local-library jobs are owned by `storeJobOwner(store.root)` and arrive with
 * no server token. Routing them through `jobs.get/save/saveBatch` would always
 * fail with NOT_FOUND (owner mismatch), and `VideoJobManager.load` is private.
 * So this module owns a small in-process registry (mirrored to disk) and the
 * native save dialog is injected by the shell, exactly like the manager's own
 * exporter. The manager is still used for runtime-manifest validation helpers
 * where possible; see the completion note in docs/g2-render-task.md.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

import { writeFileAtomic } from "../storage/atomic-write";

import AdmZip from "adm-zip";

import {
  safeVideoName,
  validProjectId,
  validVideoTargets,
  type VideoExporter,
} from "../video/job-manager";
import { publicJob } from "../video/job-store";
import type { VideoJob, VideoJobRecord, VideoTargetRequest } from "../video/job-types";
import {
  acquireRenderSlot,
  releaseRenderSlot,
  type RenderReservation,
} from "../video/render-slot";
import { LibraryError } from "./library-types";
import { libraryToken, LocalLibraryStore, safeAssetName, storeJobOwner } from "./store";
import { videoWorkerEnv } from "../video/worker-env";

/** One render may take this long before the shell gives up. */
const RENDER_TIMEOUT_MS = 30 * 60_000;
/** Stable origin for capability-guarded local video streams. */
const VIDEO_STREAM_ORIGIN = "octop://app";

interface WorkerEvent {
  type?: string;
  stage?: string;
  progress?: number;
  code?: string;
  targetId?: string;
  output?: string;
  errorCode?: string;
  outputs?: { targetId?: string; output?: string }[];
}

export interface LocalRenderDeps {
  store: LocalLibraryStore;
  jobs: import("../video/job-manager").VideoJobManager;
  runtimeDir: string;
  greenTemp?: string;
  logger: (line: string) => void;
  /** Native save dialog; injected by the shell (same source as the G1 exporter). */
  exporter?: VideoExporter;
}

/** In-process registry, mirrored to disk under each store's job directory. */
const registry = new Map<string, VideoJobRecord>();

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function scriptBytes(value: unknown): Buffer {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  return Buffer.from(JSON.stringify(value ?? {}), "utf8");
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asTargets(value: unknown): VideoTargetRequest[] {
  return Array.isArray(value) ? (value as VideoTargetRequest[]) : [];
}

function jobFile(store: LocalLibraryStore, id: string): string {
  return join(store.root, "library-jobs", `${id}.json`);
}

async function persist(store: LocalLibraryStore, record: VideoJobRecord): Promise<void> {
  // The dashboard polls this record while the render is running, so the
  // destination is regularly locked by an open reader handle. The atomic
  // write retries the rename instead of failing the render over that.
  await writeFileAtomic(jobFile(store, record.job.id), JSON.stringify(record, null, 2));
}

async function loadFromDisk(
  store: LocalLibraryStore,
  id: string,
): Promise<VideoJobRecord | null> {
  if (!/^[0-9a-f]{32}$/.test(id)) return null;
  let data: string;
  try {
    data = await readFile(jobFile(store, id), "utf8");
  } catch {
    return null;
  }
  try {
    const record = JSON.parse(data) as VideoJobRecord;
    if (!record.job || record.job.ownerId !== storeJobOwner(store.root)) return null;
    return record;
  } catch {
    return null;
  }
}

async function findRecord(
  deps: LocalRenderDeps,
  id: string,
): Promise<VideoJobRecord> {
  const cached = registry.get(id);
  const record = cached ?? (await loadFromDisk(deps.store, id));
  if (!record || record.job.ownerId !== storeJobOwner(deps.store.root)) {
    throw new LibraryError("LIBRARY_NOT_FOUND");
  }
  if (!cached) registry.set(id, record);
  return record;
}

/** Move a job to a new state and mirror it to disk. */
async function update(
  deps: LocalRenderDeps,
  record: VideoJobRecord,
  state: VideoJob["state"],
  errorCode: string,
  progress: number | null,
): Promise<void> {
  if (record.job.state === "cancelled" || record.job.state === "interrupted") return;
  record.job.state = state;
  record.job.errorCode = errorCode || undefined;
  record.job.progress = progress;
  record.job.updatedAt = nowSeconds();
  await persist(deps.store, record);
}

async function fail(
  deps: LocalRenderDeps,
  record: VideoJobRecord,
  error: unknown,
): Promise<void> {
  if (record.job.state === "cancelled" || record.job.state === "interrupted") return;
  const code = error instanceof LibraryError ? error.code : "INTERNAL";
  record.job.state = "failed";
  record.job.errorCode = code;
  record.job.progress = null;
  record.job.updatedAt = nowSeconds();
  await persist(deps.store, record);
  deps.logger(`library render ${record.job.id} failed: ${code}`);
}

/** Read the installed runtime manifest; batch rendering needs outputBatchVersion 1. */
async function runtimeSupportsBatch(runtimeDir: string): Promise<boolean> {
  let data: string;
  try {
    data = await readFile(join(runtimeDir, "runtime.json"), "utf8");
  } catch {
    return false;
  }
  try {
    const manifest = JSON.parse(data) as {
      schema?: string;
      templateVersion?: number;
      outputBatchVersion?: number;
    };
    return (
      manifest.schema === "octop-desktop-video-runtime/1" &&
      manifest.templateVersion === 1 &&
      manifest.outputBatchVersion === 1
    );
  } catch {
    return false;
  }
}

/** Worker binary and script must exist before a job is accepted. */
async function requireRuntime(runtimeDir: string): Promise<void> {
  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  const node = await stat(join(runtimeDir, nodeName)).catch(() => null);
  const worker = await stat(join(runtimeDir, "desktop-worker.mjs")).catch(() => null);
  if (!node?.isFile() || !worker?.isFile()) throw new LibraryError("RUNTIME_MISSING");
}

/** Fold one worker event into the job, returning the first error code seen. */
async function handleEvent(
  deps: LocalRenderDeps,
  record: VideoJobRecord,
  event: WorkerEvent,
  outDir: string,
  completedTargets: Record<string, string>,
): Promise<string> {
  switch (event.type) {
    case "stage":
      if (event.stage === "preparing" || event.stage === "rendering" || event.stage === "saving") {
        await update(deps, record, event.stage, "", null);
      }
      return "";
    case "progress":
      if (typeof event.progress === "number" && event.progress >= 0 && event.progress <= 1) {
        await update(deps, record, "rendering", "", event.progress);
      }
      return "";
    case "target-complete": {
      if (!event.targetId || !event.output) return "";
      const target = record.targets?.find((item) => item.id === event.targetId);
      if (!target || !isAbsolute(event.output)) return "";
      const expected = join(outDir, target.filename);
      // The worker can normalize the drive letter or directory case on Windows.
      if (relative(expected, event.output) !== "") return "";
      const info = await stat(expected).catch(() => null);
      if (!info?.isFile() || info.size === 0) return "";
      completedTargets[event.targetId] = expected;
      return "";
    }
    case "error":
      return event.code || "RENDER_FAILED";
    default:
      return "";
  }
}

/** Spawn the worker, drive the record to completion, and release the reservation. */
async function runWorker(
  deps: LocalRenderDeps,
  record: VideoJobRecord,
  jobDir: string,
): Promise<void> {
  try {
    await update(deps, record, "rendering", "", null);
    const nodeName = process.platform === "win32" ? "node.exe" : "node";
    const nodePath = join(deps.runtimeDir, nodeName);
    const workerPath = join(deps.runtimeDir, "desktop-worker.mjs");
    const outDir = join(jobDir, "out");
    await mkdir(outDir, { recursive: true, mode: 0o700 });
    // The worker treats `--out` as the *directory* it writes targets into when
    // `--targets` is present, and as the single output file otherwise. Passing
    // the file in batch mode would nest the products under `final.mp4/` and
    // break the path check in handleEvent (Go passes the directory too).
    const batch = record.targets !== undefined && record.targets.length > 0;
    const output = batch ? outDir : join(outDir, "final.mp4");
    const args = [workerPath, "--project", record.dataDir, "--out", output];
    if (batch && record.targets) {
      args.push("--targets", JSON.stringify(record.targets));
    }

    const child: ChildProcess = spawn(nodePath, args, {
      cwd: outDir,
      env: videoWorkerEnv(deps.runtimeDir, outDir, deps.greenTemp),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    if (child.stderr) {
      void (async () => {
        for await (const chunk of child.stderr!) {
          const line = String(chunk).trim();
          if (line) deps.logger(`library worker stderr: ${line.slice(0, 500)}`);
        }
      })();
    }

    const abort = new AbortController();
    const timer = setTimeout(() => {
      deps.logger(`library render ${record.job.id} timed out`);
      abort.abort();
      child.kill("SIGKILL");
    }, RENDER_TIMEOUT_MS);

    let workerError = "";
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
            const code = await handleEvent(deps, record, event, outDir, completedTargets);
            if (code) workerError = code;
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
      if (exitCode !== 0 && !workerError) throw new Error("RENDER_FAILED");
    } finally {
      clearTimeout(timer);
    }

    if (workerError === "CANCELLED") {
      await update(deps, record, "cancelled", "CANCELLED", null);
      return;
    }
    if (workerError) throw new Error(workerError);

    if (record.targets && record.targets.length > 0) {
      if (Object.keys(completedTargets).length === 0) throw new Error("RENDER_FAILED");
      const manifestPath = join(outDir, "manifest.json");
      const manifest = {
        schema: "octop-video-output-manifest/1",
        projectId: record.job.projectId,
        scriptSha256: record.scriptHash,
        targets: (record.targets ?? []).map((target) => ({
          ...target,
          status: completedTargets[target.id] ? "completed" : "failed",
        })),
      };
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
      record.output = manifestPath;
      record.targetOutputs = completedTargets;
      record.targetCapabilities = {};
      for (const id of Object.keys(completedTargets)) {
        record.targetCapabilities[id] = libraryToken();
      }
      record.capability = libraryToken();
      // The per-target status must reach the job snapshot too — `jobStatus`
      // reads `record.job.targets`, not the manifest on disk.
      for (const target of record.job.targets ?? []) {
        target.status = completedTargets[target.id] ? "completed" : "failed";
      }
    } else {
      const info = await stat(output).catch(() => null);
      if (!info?.isFile() || info.size === 0) throw new Error("RENDER_FAILED");
      record.output = output;
      record.capability = libraryToken();
    }
    await update(deps, record, "completed", "", null);
  } catch (error) {
    await fail(deps, record, error);
  } finally {
    releaseRenderSlot({ source: "library", jobId: record.job.id });
  }
}

/** One narration clip that travelled with the render payload. */
interface NarrationClipPayload {
  /** Asset-relative file name the audio plan references. */
  filename: string;
  /** Base64 of the clip bytes. */
  data: string;
}

/**
 * Read the narration clips out of the render payload.
 *
 * The dashboard downloads them from the server (the shell never holds a server
 * token for this path), so they arrive inline. Names are normalised the same
 * way as picture assets: a clip can only ever land as a basename.
 */
function readNarrationClips(value: unknown): NarrationClipPayload[] {
  if (!Array.isArray(value)) return [];
  const clips: NarrationClipPayload[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const filename = asString(entry.filename);
    const data = asString(entry.data);
    if (!filename || !data) continue;
    const name = safeAssetName(filename);
    if (seen.has(name)) throw new LibraryError("LIBRARY_INVALID");
    seen.add(name);
    clips.push({ filename: name, data });
  }
  return clips;
}

/**
 * Write the re-narrated clips into the package and the plan that plays them.
 *
 * Only the audio is touched: `script.json` keeps the frames the user approved,
 * and the plan carries scene-level audio with no timing overrides. The renderer
 * merges the plan at load time (`remotion/project.mjs` `mergeAudioPlan`).
 */
async function writeNarration(
  assetsDir: string,
  audioJson: unknown,
  clips: NarrationClipPayload[],
): Promise<void> {
  if (audioJson === undefined || audioJson === null || audioJson === "") {
    if (clips.length > 0) throw new LibraryError("LIBRARY_INVALID");
    return;
  }
  if (clips.length === 0) throw new LibraryError("LIBRARY_INVALID");
  // A plan may only reference clips that travelled with it, or the renderer
  // would silently drop the voice and hand back the old audio.
  const text = scriptBytes(audioJson).toString("utf8");
  for (const clip of clips) {
    if (!text.includes(clip.filename)) throw new LibraryError("LIBRARY_INVALID");
  }
  await mkdir(assetsDir, { recursive: true, mode: 0o700 });
  for (const clip of clips) {
    const bytes = Buffer.from(clip.data, "base64");
    if (bytes.length === 0) throw new LibraryError("LIBRARY_INVALID");
    await writeFile(join(assetsDir, clip.filename), bytes, { mode: 0o600, flag: "wx" });
  }
  await writeFile(join(dirname(assetsDir), "audio.json"), text, { mode: 0o600 });
}

/**
 * Assemble a render project entirely from local material and start the worker.
 * `body` is the payload of `call("renderLocal", { body })`.
 */
export async function renderLocal(
  deps: LocalRenderDeps,
  body: Record<string, unknown>,
): Promise<{ jobId: string; state: string }> {
  const projectId = asString(body.projectId);
  if (!validProjectId(projectId)) throw new LibraryError("LIBRARY_INVALID");

  const script = scriptBytes(body.script);
  let scenes: { asset?: unknown }[];
  try {
    const parsed = JSON.parse(script.toString("utf8")) as { scenes?: unknown };
    scenes = Array.isArray(parsed.scenes) ? (parsed.scenes as { asset?: unknown }[]) : [];
  } catch {
    throw new LibraryError("LIBRARY_INVALID");
  }
  if (scenes.length === 0) throw new LibraryError("LIBRARY_INVALID");

  const assetMap = asRecord(body.assetMap);
  if (Object.keys(assetMap).length > 200) throw new LibraryError("LIBRARY_INVALID");

  const targets = asTargets(body.targets);
  if (targets.length > 0) {
    if (!validVideoTargets(targets)) throw new LibraryError("INVALID_TARGETS");
    if (!(await runtimeSupportsBatch(deps.runtimeDir))) {
      throw new LibraryError("BATCH_UNAVAILABLE");
    }
  }
  await requireRuntime(deps.runtimeDir);

  const owner = storeJobOwner(deps.store.root);
  const id = libraryToken();
  const reservation: RenderReservation = { source: "library", jobId: id };
  // One render at a time, shared with the video bridge. The Go shell kept a
  // single `active` field for both (desktop/src/library_render.go:71-75) and
  // took it before touching the disk; the Electron port must do the same, or
  // a server-side render and a local render overlap.
  if (!acquireRenderSlot(reservation)) throw new LibraryError("BUSY");

  try {
    const jobDir = join(deps.store.root, "library-jobs", id);
    const dataDir = join(jobDir, "data");
    const assetsDir = join(dataDir, "assets");
    try {
      await mkdir(assetsDir, { recursive: true, mode: 0o700 });
    } catch {
      throw new LibraryError("LIBRARY_IO");
    }

    // Every scene asset must be mapped to a local asset id; copy the bytes in.
    const wanted: Record<string, string> = {};
    for (const scene of scenes) {
      const name = asString(scene.asset);
      if (!name) continue;
      const localId = asString(assetMap[name]);
      if (!localId) throw new LibraryError("LIBRARY_NOT_FOUND");
      wanted[name] = localId;
    }
    await deps.store.copyInto(assetsDir, wanted);

    const scriptHash = createHash("sha256").update(script).digest("hex");
    const narrationClips = readNarrationClips(body.narrationClips);
    try {
      await writeFile(join(dataDir, "script.json"), script, { mode: 0o600 });
      // Re-narrating re-attaches audio over the same script: the clips land in
      // assets/ and the plan in audio.json, so the worker plays the new voice.
      await writeNarration(assetsDir, body.audioJson, narrationClips);
    } catch (error) {
      if (error instanceof LibraryError) throw error;
      throw new LibraryError("LIBRARY_IO");
    }

    // The renderer reads snake_case keys (remotion/project.mjs, package-reader.ts);
    // the Go reference implementation uses the same shape.
    const manifestAssets: { path: string; sha256: string; bytes: number }[] = [];
    for (const [name, localId] of Object.entries(wanted)) {
      const { asset } = await deps.store.pathFor(localId);
      manifestAssets.push({
        path: `assets/${name}`,
        sha256: asset.sha256,
        bytes: asset.bytes,
      });
    }
    const manifest = {
      schema: "octop-remotion-package/1",
      template_version: "1",
      project_id: projectId,
      project_name: asString(body.title) || "视频",
      script_sha256: scriptHash,
      assets: manifestAssets,
    };
    try {
      await writeFile(join(dataDir, "manifest.json"), JSON.stringify(manifest, null, 2), {
        mode: 0o600,
      });
    } catch {
      throw new LibraryError("LIBRARY_IO");
    }

    const job: VideoJob = {
      id,
      projectId,
      ownerId: owner,
      name: manifest.project_name,
      state: "preparing",
      progress: null,
      updatedAt: nowSeconds(),
    };
    if (targets.length > 0) {
      job.targets = targets.map((target) => ({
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
      dataDir,
      output: "",
      capability: "",
      scriptHash,
      targets: targets.length > 0 ? targets : undefined,
    };
    await persist(deps.store, record);
    registry.set(id, record);
    void runWorker(deps, record, jobDir);
  } catch (error) {
    // Preparation failed before the worker took over — give the slot back so
    // the other bridge is not blocked by a render that never started.
    releaseRenderSlot(reservation);
    throw error;
  }

  return { jobId: id, state: "rendering" };
}

/** Export the finished local render through the shell's native save dialog. */
export async function saveLocal(
  deps: LocalRenderDeps,
  id: string,
  batch: boolean,
): Promise<{ saved: boolean }> {
  const record = await findRecord(deps, id);
  if (record.job.state !== "completed") throw new LibraryError("LIBRARY_NOT_FOUND");
  const isBatch = (record.job.targets?.length ?? 0) > 0;
  if (batch !== isBatch) throw new LibraryError("LIBRARY_NOT_FOUND");
  const exporter = deps.exporter;
  if (!exporter) throw new LibraryError("SAVE_FAILED");

  if (!batch) {
    const saved = await exporter.save(`${safeVideoName(record.job.name)}.mp4`, record.output);
    return { saved };
  }

  const zipPath = join(dirname(record.output), "outputs.zip");
  const archive = new AdmZip();
  for (const target of record.job.targets ?? []) {
    const path = record.targetOutputs?.[target.id];
    if (!path) continue;
    const data = await readFile(path).catch(() => null);
    if (data) archive.addFile(target.filename, data);
  }
  await writeFile(zipPath, archive.toBuffer(), { mode: 0o600 });
  try {
    const saved = await exporter.save(`${safeVideoName(record.job.name)}-outputs.zip`, zipPath);
    return { saved };
  } finally {
    await rm(zipPath, { force: true });
  }
}

/**
 * Resolve one finished local render to a playable file.
 *
 * The G1 video bridge keeps its own job table, so a local render is invisible
 * to `VideoJobManager.resolveStream`. The shell's `/video/<jobId>/<capability>`
 * route asks both, and the capability token is what stops a page from reading
 * a file it was not given.
 *
 * `stores` are the per-owner stores the shell knows about; the job lives under
 * the owner's own directory, so each is tried in turn.
 */
export async function resolveStream(
  stores: LocalLibraryStore[],
  runtimeDir: string,
  jobId: string,
  capability: string,
  targetId?: string,
): Promise<{ path: string; fileName: string } | null> {
  for (const store of stores) {
    const deps: LocalRenderDeps = {
      store,
      jobs: undefined as unknown as LocalRenderDeps["jobs"],
      runtimeDir,
      logger: () => undefined,
    };
    let record: VideoJobRecord;
    try {
      record = await findRecord(deps, jobId);
    } catch {
      continue;
    }
    if (record.job.state !== "completed") continue;
    if (targetId) {
      if (record.targetCapabilities?.[targetId] !== capability) continue;
      const path = record.targetOutputs?.[targetId];
      if (!path) continue;
      const target = record.job.targets?.find((item) => item.id === targetId);
      return { path, fileName: target?.filename ?? "video.mp4" };
    }
    if (record.capability !== capability) continue;
    if (!record.output) continue;
    return { path: record.output, fileName: `${record.job.name || "video"}.mp4` };
  }
  return null;
}

/** Read the status of one local render job. */
export async function jobStatus(deps: LocalRenderDeps, id: string): Promise<VideoJob> {
  const record = await findRecord(deps, id);
  const job = publicJob(record);
  if (job.state === "completed" && record.capability) {
    job.videoUrl = `${VIDEO_STREAM_ORIGIN}/video/${job.id}/${record.capability}`;
    job.targets = job.targets?.map((target) => {
      const capability = record.targetCapabilities?.[target.id];
      return {
        ...target,
        videoUrl:
          target.status === "completed" && capability
            ? `${VIDEO_STREAM_ORIGIN}/video/${job.id}/${capability}/${target.id}`
            : undefined,
      };
    });
  } else {
    job.videoUrl = undefined;
  }
  return job;
}
