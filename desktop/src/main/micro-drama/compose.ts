/**
 * Capsule full-episode composite and single-scene rework (R2 B7).
 *
 * Before any composite the material set is validated for per-scene version,
 * input hash, licence, audio/video duration and subtitle track. A failed
 * composite keeps its intermediate artifact list and retryable info so the
 * job can resume without silently re-rendering approved scenes.
 *
 * Local rework touches only the target scene's asset and its dependent
 * subtitle/composite; other scenes' asset versions and other revisions'
 * outputs are never modified.
 */

import { createHash } from "node:crypto";

import {
  DramaError,
  redactErrorText,
  redactIdentifier,
  sceneInputVersion,
  type DramaMode,
  type DramaProject,
} from "./contract";
import type { DubTrack, ProviderRelay } from "./providers";

/** One scene's material handed to Capsule for the final composite. */
export interface ComposeMaterial {
  scene_id: string;
  /** Project revision the asset was rendered under. */
  revision: number;
  /** Input-version hash of the scene at render time. */
  version: string;
  output_id: string;
  duration_sec: number;
  audio_duration_sec: number;
  voice_tracks: DubTrack[];
  subtitle: string;
  /** Stable asset ids used by this scene (must be licensed). */
  asset_ids: string[];
}

/** Pre-composite validation result. */
export interface ComposeValidation {
  ok: boolean;
  problems: string[];
}

/** Result of a full composite or a local rework composite. */
export interface ComposeResult {
  output_id: string;
  /** Intermediate artifacts retained on both success and failure. */
  intermediates: string[];
  /** Relative or authorized path to the real composite file, when available. */
  media_path?: string | null;
  /** Scenes whose assets were touched by this operation. */
  affected_scene_ids: string[];
  /** Supplier task id (redacted) for reconciliation. */
  supplier_task_id?: string | null;
}

/** Adapter interface shared by the dev fake and the authorized live relay. */
export interface ComposeAdapter {
  readonly mode: DramaMode;
  validate(project: DramaProject, materials: ComposeMaterial[], licenses: Set<string>): ComposeValidation;
  composeFullEpisode(
    project: DramaProject,
    materials: ComposeMaterial[],
    licenses: Set<string>,
  ): Promise<ComposeResult>;
  reworkSceneAsset(
    project: DramaProject,
    sceneId: string,
    materials: ComposeMaterial[],
    licenses: Set<string>,
  ): Promise<ComposeResult>;
}

/**
 * Validate material version, licence, audio/video duration and subtitle track.
 * Returns human-safe problems; no secret or raw supplier response is included.
 */
export function validateComposeMaterials(
  project: DramaProject,
  materials: ComposeMaterial[],
  licenses: Set<string>,
): ComposeValidation {
  const problems: string[] = [];
  const voiceMap = new Map(project.characters.map((c) => [c.id, c.voice_id]));
  if (materials.length !== project.scenes.length) {
    problems.push(`material count ${materials.length} != scene count ${project.scenes.length}`);
  }
  const byId = new Map(materials.map((m) => [m.scene_id, m]));
  for (const scene of project.scenes) {
    const m = byId.get(scene.id);
    if (!m) {
      problems.push(`scene ${scene.id}: missing material`);
      continue;
    }
    const expectedVersion = `${project.revision}:${sceneInputVersion(scene, [...voiceMap.values()])}`;
    const storedVersion = m.version.includes(":") ? m.version : `${project.revision}:${m.version}`;
    if (m.revision !== project.revision || storedVersion !== expectedVersion) {
      problems.push(`scene ${scene.id}: material version/revision mismatch`);
    }
    if (!m.output_id) problems.push(`scene ${scene.id}: missing output_id`);
    if (Math.abs(m.duration_sec - scene.duration_sec) > 0.05) {
      problems.push(`scene ${scene.id}: video duration ${m.duration_sec}s != ${scene.duration_sec}s`);
    }
    if (Math.abs(m.audio_duration_sec - m.duration_sec) > 0.08) {
      problems.push(`scene ${scene.id}: audio/video duration drift`);
    }
    if (!m.subtitle.trim()) problems.push(`scene ${scene.id}: missing subtitle track`);
    const unlicensed = m.asset_ids.filter((a) => !licenses.has(a));
    if (unlicensed.length) problems.push(`scene ${scene.id}: ${unlicensed.length} unlicensed asset(s)`);
    const expectedVoices = scene.dialogue.map((d) => voiceMap.get(d.character_id)).filter(Boolean);
    if (m.voice_tracks.map((t) => t.voice_id).join("|") !== expectedVoices.join("|")) {
      problems.push(`scene ${scene.id}: voice track order mismatch`);
    }
  }
  const sum = materials.reduce((n, m) => n + m.duration_sec, 0);
  if (Math.abs(sum - project.duration_sec) > 0.05) {
    problems.push(`material duration sum ${sum}s != project duration ${project.duration_sec}s`);
  }
  return { ok: problems.length === 0, problems };
}

/** Deterministic intermediate name for a scene. */
function intermediateFor(project: DramaProject, sceneId: string): string {
  return `intermediates/${project.project_id}/${project.episode_id}_r${project.revision}/${sceneId}.json`;
}

/** Build a ComposeMaterial from a persisted scene asset (used by the scheduler). */
export function materialFromAsset(params: {
  project: DramaProject;
  sceneId: string;
  outputId: string;
  version: string;
  durationSec: number;
  audioDurationSec: number;
  voiceTracks: DubTrack[];
  subtitle: string;
}): ComposeMaterial {
  return {
    scene_id: params.sceneId,
    revision: params.project.revision,
    version: params.version,
    output_id: params.outputId,
    duration_sec: params.durationSec,
    audio_duration_sec: params.audioDurationSec,
    voice_tracks: params.voiceTracks,
    subtitle: params.subtitle,
    asset_ids: [],
  };
}

/** Composite used for development and deterministic contract tests. */
export class FakeComposeAdapter implements ComposeAdapter {
  readonly mode: DramaMode = "mock";

  validate(project: DramaProject, materials: ComposeMaterial[], licenses: Set<string>): ComposeValidation {
    return validateComposeMaterials(project, materials, licenses);
  }

  async composeFullEpisode(
    project: DramaProject,
    materials: ComposeMaterial[],
    licenses: Set<string>,
  ): Promise<ComposeResult> {
    const intermediates = materials.map((m) => intermediateFor(project, m.scene_id));
    const check = this.validate(project, materials, licenses);
    if (!check.ok) {
      throw new DramaError("RENDER_FAILED", `composite validation failed: ${check.problems.join("; ")}`, false);
    }
    if (project.scenes.some((s) => s.location.toLowerCase().includes("__compose_fail__"))) {
      throw new DramaError(
        "RENDER_FAILED",
        "simulated composite failure; intermediates retained for retry",
        true,
      );
    }
    const raw = JSON.stringify({
      p: project.project_id,
      e: project.episode_id,
      r: project.revision,
      m: materials.map((m) => [m.scene_id, m.output_id, m.version]),
    });
    const hash = createHash("sha256").update(raw, "utf8").digest("hex");
    return {
      output_id: `cmp_${hash.slice(0, 16)}`,
      intermediates,
      affected_scene_ids: project.scenes.map((s) => s.id),
      supplier_task_id: `task_cmp_${hash.slice(0, 12)}`,
    };
  }

  async reworkSceneAsset(
    project: DramaProject,
    sceneId: string,
    materials: ComposeMaterial[],
    licenses: Set<string>,
  ): Promise<ComposeResult> {
    const check = this.validate(project, materials, licenses);
    if (!check.ok) {
      throw new DramaError("RENDER_FAILED", `rework composite validation failed: ${check.problems.join("; ")}`, false);
    }
    if (!materials.some((m) => m.scene_id === sceneId)) {
      throw new DramaError("INVALID_CONTRACT", `scene ${sceneId}: missing material for rework`, false);
    }
    const raw = JSON.stringify({
      p: project.project_id,
      e: project.episode_id,
      r: project.revision,
      s: sceneId,
      m: materials.map((m) => [m.scene_id, m.output_id, m.version]),
    });
    const hash = createHash("sha256").update(raw, "utf8").digest("hex");
    return {
      output_id: `cmp_rework_${hash.slice(0, 16)}`,
      intermediates: materials.map((m) => intermediateFor(project, m.scene_id)),
      affected_scene_ids: [sceneId],
    };
  }
}

/** Composite through the authorized main-process relay (no credentials here). */
export class LiveRelayComposeAdapter implements ComposeAdapter {
  readonly mode: DramaMode = "live";
  private readonly relay: ProviderRelay;

  constructor(relay: ProviderRelay) {
    this.relay = relay;
  }

  validate(project: DramaProject, materials: ComposeMaterial[], licenses: Set<string>): ComposeValidation {
    return validateComposeMaterials(project, materials, licenses);
  }

  async composeFullEpisode(
    project: DramaProject,
    materials: ComposeMaterial[],
    licenses: Set<string>,
  ): Promise<ComposeResult> {
    const check = this.validate(project, materials, licenses);
    if (!check.ok) {
      throw new DramaError("RENDER_FAILED", `composite validation failed: ${check.problems.join("; ")}`, false);
    }
    let raw: Record<string, unknown>;
    try {
      raw = await this.relay("capsule.compose", {
        project_id: project.project_id,
        episode_id: project.episode_id,
        revision: project.revision,
        scenes: materials.map((m) => ({
          scene_id: m.scene_id,
          output_id: m.output_id,
          duration_sec: m.duration_sec,
          voice_tracks: m.voice_tracks.map((t) => ({ character_id: t.character_id, voice_id: t.voice_id })),
        })),
      });
    } catch (error) {
      throw new DramaError(
        "RENDER_FAILED",
        `composite relay failed: ${redactErrorText(String(error))}`,
        true,
      );
    }
    const outputId = typeof raw["output_id"] === "string" ? raw["output_id"] : null;
    if (!outputId) {
      throw new DramaError("RENDER_FAILED", "composite relay returned no output_id", true);
    }
    return {
      output_id: outputId,
      intermediates: materials.map((m) => intermediateFor(project, m.scene_id)),
      affected_scene_ids: project.scenes.map((s) => s.id),
      supplier_task_id: redactIdentifier(typeof raw["task_id"] === "string" ? raw["task_id"] : null),
    };
  }

  async reworkSceneAsset(
    project: DramaProject,
    sceneId: string,
    materials: ComposeMaterial[],
    licenses: Set<string>,
  ): Promise<ComposeResult> {
    const check = this.validate(project, materials, licenses);
    if (!check.ok) {
      throw new DramaError("RENDER_FAILED", `rework composite validation failed: ${check.problems.join("; ")}`, false);
    }
    const result = await this.composeFullEpisode(project, materials, licenses);
    return { ...result, affected_scene_ids: [sceneId] };
  }
}

export function composeAdapterFor(options: {
  mode?: DramaMode;
  relay?: ProviderRelay;
} = {}): ComposeAdapter {
  const mode = options.mode ?? "mock";
  if (mode === "live") {
    if (!options.relay) throw new DramaError("ADAPTER_UNAVAILABLE", "live compose has no authorized relay", true);
    return new LiveRelayComposeAdapter(options.relay);
  }
  return new FakeComposeAdapter();
}
