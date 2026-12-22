/**
 * Delivery & QA for T-008 B3.
 *
 * Exports per episode: final video, subtitles, cover, trailer and a manifest.
 * Checks bitrate, resolution, audio/video sync and asset licensing before the
 * episode can leave `final_review` for `delivered`.
 *
 * Local rework is the sensitive part: when a reviewer rejects one line of
 * dialogue, only that scene's audio track, subtitle and affected composite are
 * regenerated — never a silent full re-render. The project returns to
 * `script_pending` at the named scene and `revision` is bumped, which
 * invalidates the previous approval (the real entry re-checks the saved
 * version + approval state before it will render).
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  cloneProject,
  DramaError,
  type ConfirmedChecklist,
  type DramaProject,
} from "./contract";
import type { DramaJobRecord } from "./store";
import { logDrama } from "./drama-log";

/** One deliverable file in the manifest. */
export interface Deliverable {
  kind: "video" | "subtitle" | "cover" | "trailer" | "manifest";
  filename: string;
  bytes: number;
}

/** QA result attached to a delivery. Any failed check blocks `delivered`. */
export interface QaReport {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
  /** Asset ids that still need a usage licence before delivery. */
  licenseRequired: string[];
}

/** The full delivery package for one episode. */
export interface DeliveryPackage {
  project_id: string;
  episode_id: string;
  revision: number;
  output_id: string | null;
  files: Deliverable[];
  qa: QaReport;
  manifestPath: string;
}

/** Expected delivery spec — the internal trial value (1080×1920, 25fps). */
export interface DeliverySpec {
  width: number;
  height: number;
  fps: number;
  minBitrateKbps: number;
}

/** Simulated media probe result fed into QA. Real shell probes replace this. */
export interface MediaProbe {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  /** Absolute drift between audio and video start, ms. */
  avSyncDriftMs: number;
  /** Asset ids referenced by the rendered output. */
  usedAssets: string[];
}

/** Assets with a confirmed usage licence; anything else needs `ASSET_LICENSE_REQUIRED`. */
export interface LicenseRegistry {
  licensed: Set<string>;
}

export function defaultLicenseRegistry(): LicenseRegistry {
  return { licensed: new Set() };
}

/** Run the QA gates against a probe + licence registry. */
export function runQa(probe: MediaProbe, spec: DeliverySpec, licenses: LicenseRegistry): QaReport {
  const checks: QaReport["checks"] = [];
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
    ok: probe.fps === spec.fps,
    detail: `${probe.fps}fps (expected ${spec.fps}fps)`,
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
  return { ok: checks.every((c) => c.ok), checks, licenseRequired };
}

/** Build a reasonable probe for the simulated render of a project. */
export function simulatedProbe(project: DramaProject): MediaProbe {
  return {
    width: project.width,
    height: project.height,
    fps: project.fps,
    bitrateKbps: 8000,
    avSyncDriftMs: 0,
    usedAssets: [],
  };
}

/**
 * Export the delivery package. Refuses with `DELIVERY_FAILED` when QA fails,
 * or `ASSET_LICENSE_REQUIRED` when a used asset is unlicensed.
 */
export async function deliver(params: {
  job: DramaJobRecord;
  outputDir: string;
  spec: DeliverySpec;
  licenses: LicenseRegistry;
  probe?: MediaProbe;
  checklist?: ConfirmedChecklist;
}): Promise<DeliveryPackage> {
  const { job, outputDir, spec, licenses } = params;
  if (job.status !== "rendered") {
    logDrama("error", "delivery.not_rendered", undefined, {
      job_id: job.job_id,
      status: job.status,
    });
    throw new DramaError("DELIVERY_FAILED", "job is not rendered", true);
  }
  const qa = runQa(params.probe ?? simulatedProbe(job.project), spec, licenses);
  if (qa.licenseRequired.length > 0) {
    logDrama("error", "delivery.license_required", undefined, {
      job_id: job.job_id,
      unlicensed: qa.licenseRequired.length,
    });
    throw new DramaError("ASSET_LICENSE_REQUIRED", "used assets lack a licence", false);
  }
  if (!qa.ok) {
    const failed = qa.checks
      .filter((check) => !check.ok)
      .map((check) => check.name)
      .join(",");
    logDrama("error", "delivery.qa_failed", undefined, {
      job_id: job.job_id,
      failed_checks: failed || "unknown",
    });
    throw new DramaError("DELIVERY_FAILED", "QA gates failed", true);
  }

  const dir = join(outputDir, "micro-drama", job.project_id, `${job.episode_id}_r${job.revision}`);
  await mkdir(dir, { recursive: true });

  const base = `${job.project_id}_${job.episode_id}_r${job.revision}`;
  const subtitle = job.project.scenes
    .map((s, i) => {
      const start = job.project.scenes.slice(0, i).reduce((n, x) => n + x.duration_sec, 0);
      const end = start + s.duration_sec;
      const text = s.dialogue.map((d) => d.text).join(" ");
      return `${srtTime(start)} --> ${srtTime(end)}\n${text}`;
    })
    .join("\n\n");
  const files: Deliverable[] = [];
  const write = async (filename: string, content: string) => {
    await writeFile(join(dir, filename), content, "utf8");
    files.push({ kind: filenameKind(filename), filename, bytes: Buffer.byteLength(content) });
  };
  await write(`${base}.srt`, subtitle);
  await write(`${base}.cover.txt`, `cover for ${job.project.title}`);
  await write(`${base}.trailer.txt`, `trailer of ${job.project.episode_id}`);
  // The simulated render has no real MP4 bytes; the video deliverable is a
  // descriptor pointing at the render's output_id. A real adapter replaces
  // this with the finished MP4 before the package ships.
  await write(`${base}.video.txt`, `video output_id=${job.output_id ?? "none"}`);
  const manifest = {
    project_id: job.project_id,
    episode_id: job.episode_id,
    revision: job.revision,
    output_id: job.output_id,
    title: job.project.title,
    aspect_ratio: job.project.aspect_ratio,
    spec: { width: job.project.width, height: job.project.height, fps: job.project.fps },
    checklist: params.checklist ?? null,
    qa,
    files: files.map((f) => ({ kind: f.kind, filename: f.filename })),
    generatedAt: Date.now(),
  };
  const manifestName = `${base}.manifest.json`;
  await writeFile(join(dir, manifestName), JSON.stringify(manifest, null, 2), "utf8");
  files.push({ kind: "manifest", filename: manifestName, bytes: Buffer.byteLength(JSON.stringify(manifest)) });

  return {
    project_id: job.project_id,
    episode_id: job.episode_id,
    revision: job.revision,
    output_id: job.output_id,
    files,
    qa,
    manifestPath: join(dir, manifestName),
  };
}

/**
 * Apply a local rework to a single scene.
 *
 * Only the named scene's dialogue changes; the project returns to
 * `script_pending`, `revision` is bumped and the previous approval is cleared
 * by virtue of the new revision. Other scenes are copied unchanged.
 */
export function reworkScene(params: {
  project: DramaProject;
  sceneId: string;
  dialogue: DramaSceneDialogue[];
}): DramaProject {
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
  return next;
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

function filenameKind(name: string): Deliverable["kind"] {
  if (name.endsWith(".srt")) return "subtitle";
  if (name.includes("cover")) return "cover";
  if (name.includes("trailer")) return "trailer";
  return "video";
}
