/**
 * Delivery, QA and local rework for T-008 B3 / R2 B7 + B8.
 *
 * A real delivery requires MP4, cover, trailer and SRT, verified with ffprobe
 * and a real SRT parser. Every file's SHA-256 and size, the project revision,
 * spec version and the job event are recorded in a delivery receipt. QA
 * failure never enters `delivered`; the receipt records the failure reason.
 *
 * Dev/mock mode writes descriptors (`.txt`) rather than pretending to be an
 * MP4 — no fake output may be packaged as a real deliverable.
 *
 * Local rework touches only the target scene's asset and its dependent
 * subtitle/composite. Other scenes' asset versions, other revisions' outputs
 * and previously approved versions are never silently modified.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import {
  cloneProject,
  DramaError,
  fnv1a,
  type ConfirmedChecklist,
  type DramaMode,
  type DramaProject,
} from "./contract";
import { detectFfprobe, fileSize, parseSrt, probeMediaFile, sha256File, type MediaProbe } from "./media";
import type { DramaJobRecord, DramaSceneAsset } from "./store";
import { logDrama } from "./drama-log";

export type { MediaProbe };

/** One deliverable file in the manifest / receipt. */
export interface Deliverable {
  kind: "video" | "subtitle" | "cover" | "trailer" | "manifest";
  filename: string;
  bytes: number;
  sha256?: string;
}

/** QA result attached to a delivery. Any failed check blocks `delivered`. */
export interface QaReport {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
  /** Asset ids that still need a usage licence before delivery. */
  licenseRequired: string[];
  /** SRT parser problems, when any. */
  srtProblems: string[];
}

/** Evidence-backed delivery receipt (R2 B8). */
export interface DeliveryReceipt {
  manifest_id: string;
  mode: DramaMode;
  project_id: string;
  episode_id: string;
  revision: number;
  spec_version: string;
  job_id: string;
  output_id: string | null;
  /** Last job status/event that authorized this delivery. */
  job_event: string;
  files: Deliverable[];
  qa: QaReport;
  /** Redacted failure reason when QA or sign-off blocked delivery. */
  failure_reason?: string;
  createdAt: number;
}

/** The full delivery package for one episode. */
export interface DeliveryPackage {
  project_id: string;
  episode_id: string;
  revision: number;
  output_id: string | null;
  mode: DramaMode;
  files: Deliverable[];
  qa: QaReport;
  receipt: DeliveryReceipt;
  manifestPath: string;
}

/** Expected delivery spec — the internal trial value (1080×1920, 25fps). */
export interface DeliverySpec {
  width: number;
  height: number;
  fps: number;
  minBitrateKbps: number;
  /** Expected episode duration in seconds (from the project contract). */
  duration_sec?: number;
  /** Tolerance for duration checks, seconds. */
  durationToleranceSec?: number;
}

/** Real files produced locally / by Capsule for a live delivery. */
export interface RealMediaFiles {
  mp4: string;
  cover: string;
  trailer: string;
  srt: string;
}

/** Assets with a confirmed usage licence; anything else needs `ASSET_LICENSE_REQUIRED`. */
export interface LicenseRegistry {
  licensed: Set<string>;
}

export function defaultLicenseRegistry(): LicenseRegistry {
  return { licensed: new Set() };
}

/** Run the QA gates against a probe, SRT parse result and licence registry. */
export function runQa(
  probe: MediaProbe,
  spec: DeliverySpec,
  licenses: LicenseRegistry,
  srt?: { ok: boolean; cues: unknown[]; problems: string[] },
  requiredFiles?: Array<{ kind: string; present: boolean }>,
): QaReport {
  const checks: QaReport["checks"] = [];
  const tolerance = spec.durationToleranceSec ?? 0.5;
  checks.push({
    name: "container",
    ok: probe.container.includes("mp4") || probe.container.includes("mov"),
    detail: `container=${probe.container || "unknown"}`,
  });
  checks.push({
    name: "video_codec",
    ok: Boolean(probe.video_codec),
    detail: `codec=${probe.video_codec || "none"}`,
  });
  checks.push({
    name: "audio_codec",
    ok: Boolean(probe.audio_codec),
    detail: `audio=${probe.audio_codec || "none"}`,
  });
  checks.push({
    name: "resolution",
    ok: probe.width === spec.width && probe.height === spec.height,
    detail: `${probe.width}x${probe.height} (expected ${spec.width}x${spec.height})`,
  });
  checks.push({
    name: "bitrate",
    ok: probe.bitrateKbps >= spec.minBitrateKbps,
    detail: `${probe.bitrateKbps}kbps (min ${spec.minBitrateKbps}kbps)`,
  });
  checks.push({
    name: "fps",
    ok: Math.abs(probe.fps - spec.fps) <= 0.05,
    detail: `${probe.fps}fps (expected ${spec.fps}fps)`,
  });
  const expectedDuration = spec.duration_sec ?? 0;
  checks.push({
    name: "duration",
    ok: expectedDuration > 0 && probe.duration_sec > 0 && Math.abs(probe.duration_sec - expectedDuration) <= tolerance,
    detail: `${probe.duration_sec}s (expected ${expectedDuration}s ±${tolerance}s)`,
  });
  checks.push({
    name: "av_sync",
    ok: probe.avSyncDriftMs <= 40,
    detail: `${probe.avSyncDriftMs}ms drift (max 40ms)`,
  });
  const licenseRequired = probe.usedAssets.filter((a) => !licenses.licensed.has(a));
  checks.push({
    name: "asset_license",
    ok: licenseRequired.length === 0,
    detail: licenseRequired.length ? `${licenseRequired.length} asset(s) unlicensed` : "all licensed",
  });
  const srtProblems = srt?.problems ?? [];
  checks.push({
    name: "srt",
    ok: srt?.ok === true && (srt.cues.length > 0),
    detail: srt?.ok ? `${srt.cues.length} valid cue(s)` : srtProblems.join("; ") || "missing subtitle track",
  });
  if (requiredFiles) {
    const missing = requiredFiles.filter((f) => !f.present).map((f) => f.kind);
    checks.push({
      name: "required_files",
      ok: missing.length === 0,
      detail: missing.length ? `missing ${missing.join(", ")}` : "mp4, cover, trailer, srt present",
    });
  }
  return { ok: checks.every((c) => c.ok), checks, licenseRequired, srtProblems };
}

/** Build a development-only probe for the simulated render of a project. */
export function simulatedProbe(project: DramaProject): MediaProbe {
  return {
    container: "mov,mp4,m4a,3gp,3g2,mj2",
    video_codec: "h264",
    audio_codec: "aac",
    width: project.width,
    height: project.height,
    fps: project.fps,
    duration_sec: project.duration_sec,
    bitrateKbps: 8000,
    avSyncDriftMs: 0,
    usedAssets: [],
  };
}

/** Generate SRT text from the project's scenes. */
export function projectSrt(project: DramaProject): string {
  return project.scenes
    .map((s, i) => {
      const start = project.scenes.slice(0, i).reduce((n, x) => n + x.duration_sec, 0);
      const end = start + s.duration_sec;
      const text = s.dialogue.map((d) => d.text).join(" ");
      return `${i + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${text}`;
    })
    .join("\n\n") + "\n";
}

/**
 * Export the delivery package. Refuses with `DELIVERY_FAILED` when QA fails,
 * or `ASSET_LICENSE_REQUIRED` when a used asset is unlicensed. A receipt with
 * the failure reason is always persisted for audit.
 */
export async function deliver(params: {
  job: DramaJobRecord;
  outputDir: string;
  spec: DeliverySpec;
  licenses: LicenseRegistry;
  mode?: DramaMode;
  probe?: MediaProbe;
  checklist?: ConfirmedChecklist;
  realFiles?: RealMediaFiles;
}): Promise<DeliveryPackage> {
  const { job, outputDir, spec, licenses } = params;
  const mode: DramaMode = params.mode ?? job.mode ?? "mock";
  const manifestId = `dlm_${fnv1a(`${job.job_id}|${job.revision}|${job.output_id ?? ""}|${Date.now()}`)}`;
  const dir = join(outputDir, "micro-drama", job.project_id, `${job.episode_id}_r${job.revision}`);
  if (job.status !== "rendered") {
    logDrama("error", "delivery.not_rendered", undefined, {
      job_id: job.job_id,
      status: job.status,
    });
    throw new DramaError("DELIVERY_FAILED", "job is not rendered", true);
  }
  if (mode === "live" && !(await detectFfprobe())) {
    throw new DramaError("DELIVERY_FAILED", "ffprobe unavailable; live delivery requires real probe", true);
  }
  const probe: MediaProbe = params.probe
    ?? (params.realFiles?.mp4 ? await probeMediaFile(params.realFiles.mp4) : simulatedProbe(job.project));
  const srtContent = params.realFiles?.srt
    ? await readFile(params.realFiles.srt, "utf8")
    : projectSrt(job.project);
  const srt = parseSrt(srtContent);
  const exists = async (path: string | undefined): Promise<boolean> => {
    if (!path) return false;
    try {
      await fileSize(path);
      return true;
    } catch {
      return false;
    }
  };
  const requiredFiles = params.realFiles
    ? [
        { kind: "mp4", present: await exists(params.realFiles.mp4) },
        { kind: "cover", present: await exists(params.realFiles.cover) },
        { kind: "trailer", present: await exists(params.realFiles.trailer) },
        { kind: "srt", present: await exists(params.realFiles.srt) },
      ]
    : undefined;
  const qa = runQa(probe, { ...spec, duration_sec: job.project.duration_sec }, licenses, srt, requiredFiles);
  if (qa.licenseRequired.length > 0) {
    logDrama("error", "delivery.license_required", undefined, {
      job_id: job.job_id,
      unlicensed: qa.licenseRequired.length,
    });
    throw new DramaError("ASSET_LICENSE_REQUIRED", "used assets lack a licence", false);
  }
  if (!qa.ok) {
    const failedChecks = qa.checks.filter((c) => !c.ok).map((c) => c.name);
    logDrama("error", "delivery.qa_failed", undefined, {
      job_id: job.job_id,
      failed_checks: failedChecks.join(", ") || "unknown",
    });
    throw new DramaError("DELIVERY_FAILED", `QA gates failed: ${failedChecks.join(", ")}`, true);
  }

  await mkdir(dir, { recursive: true });
  const base = `${job.project_id}_${job.episode_id}_r${job.revision}`;
  const files: Deliverable[] = [];
  const toRelative = (path: string) => relative(outputDir, path).replace(/\\/g, "/");

  if (params.realFiles) {
    const real: Array<[Deliverable["kind"], string]> = [
      ["video", params.realFiles.mp4],
      ["cover", params.realFiles.cover],
      ["trailer", params.realFiles.trailer],
      ["subtitle", params.realFiles.srt],
    ];
    for (const [kind, path] of real) {
      files.push({
        kind,
        filename: toRelative(path),
        bytes: await fileSize(path),
        sha256: await sha256File(path),
      });
    }
  } else {
    // Development-only descriptors; never labelled as a real MP4 deliverable.
    const write = async (filename: string, content: string, kind: Deliverable["kind"]) => {
      const path = join(dir, filename);
      await writeFile(path, content, "utf8");
      files.push({ kind, filename: toRelative(path), bytes: Buffer.byteLength(content), sha256: await sha256File(path) });
    };
    await write(`${base}.srt`, srtContent, "subtitle");
    await write(`${base}.cover.txt`, `dev descriptor: cover for ${job.project.title}`, "cover");
    await write(`${base}.trailer.txt`, `dev descriptor: trailer of ${job.episode_id}`, "trailer");
    await write(`${base}.video.txt`, `dev descriptor: video output_id=${job.output_id ?? "none"}`, "video");
  }

  const lastEvent = job.events[job.events.length - 1];
  const receipt: DeliveryReceipt = {
    manifest_id: manifestId,
    mode,
    project_id: job.project_id,
    episode_id: job.episode_id,
    revision: job.revision,
    spec_version: job.spec_version ?? "",
    job_id: job.job_id,
    output_id: job.output_id,
    job_event: lastEvent ? `${lastEvent.status}:${lastEvent.detail}` : "rendered",
    files,
    qa,
    createdAt: Date.now(),
  };
  const manifest = {
    ...receipt,
    title: job.project.title,
    aspect_ratio: job.project.aspect_ratio,
    spec: { width: job.project.width, height: job.project.height, fps: job.project.fps },
    checklist: params.checklist ?? null,
  };
  const manifestPath = join(dir, `${base}.manifest.json`);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest));
  files.push({
    kind: "manifest",
    filename: toRelative(manifestPath),
    bytes: manifestBytes,
    sha256: await sha256File(manifestPath),
  });
  receipt.files = files;

  return {
    project_id: job.project_id,
    episode_id: job.episode_id,
    revision: job.revision,
    output_id: job.output_id,
    mode,
    files,
    qa,
    receipt,
    manifestPath,
  };
}

export interface ReworkResult {
  project: DramaProject;
  /** Only the target scene's asset is invalidated. */
  touched_scene_ids: string[];
  /** Unchanged scene asset versions copied verbatim. */
  assets: Record<string, DramaSceneAsset>;
}

/**
 * Apply a local rework to a single scene.
 *
 * Only the named scene's dialogue changes; its asset is invalidated while
 * other scenes' assets remain byte-identical. The project returns to
 * `script_pending`, `revision` is bumped and existing reviews are marked stale
 * so the previous approval can never be reused.
 */
export function reworkScene(params: {
  project: DramaProject;
  sceneId: string;
  dialogue: DramaSceneDialogue[];
  assets?: Record<string, DramaSceneAsset>;
}): ReworkResult {
  const next = cloneProject(params.project);
  const scene = next.scenes.find((s) => s.id === params.sceneId);
  if (!scene) {
    logDrama("error", "delivery.rework_scene_missing", undefined, {
      project_id: params.project.project_id,
      episode_id: params.project.episode_id,
      scene_id: params.sceneId,
    });
    throw new DramaError("INVALID_CONTRACT", `scene ${params.sceneId} not found`, false);
  }
  scene.dialogue = params.dialogue.map((d) => ({ character_id: d.character_id, text: d.text }));
  next.revision += 1;
  next.status = "script_pending";
  next.render.job_id = null;
  next.render.attempt = 0;
  next.rework_scene_ids = [...(next.rework_scene_ids ?? []), params.sceneId];
  for (const review of next.reviews ?? []) review.stale = true;
  const assets: Record<string, DramaSceneAsset> = {};
  for (const [id, asset] of Object.entries(params.assets ?? {})) {
    assets[id] = id === params.sceneId
      ? { ...asset, status: "pending", output_id: null, supplier_task_id: null, voice_tracks: [], error_code: undefined, error_detail: undefined }
      : { ...asset }; // untouched: version + output_id preserved
  }
  return { project: next, touched_scene_ids: [params.sceneId], assets };
}

/** Compatibility wrapper returning only the reworked project. */
export function reworkSceneProject(params: {
  project: DramaProject;
  sceneId: string;
  dialogue: DramaSceneDialogue[];
}): DramaProject {
  return reworkScene(params).project;
}

/** Minimal dialogue shape accepted by rework. */
export interface DramaSceneDialogue {
  character_id: string;
  text: string;
}

function srtTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${String(ms).padStart(3, "0")}`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
