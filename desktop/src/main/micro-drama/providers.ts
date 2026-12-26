/**
 * Supplier adapters for T-008 B2 / R2 B6 — simulated MiniMax / Capsule plus
 * the authorized live relay entry point.
 *
 * No real paid call is made from the desktop shell directly: live adapters talk
 * only through an injected relay that is authorized in the main process
 * (`octop_blender` session). Credentials, endpoints and raw response bodies
 * never enter this module, the job record, or the log. When no relay or
 * authorization is present, `ADAPTER_UNAVAILABLE` is returned — there is no
 * accidental billing and no claim of a live integration.
 *
 * Guards implemented here:
 * - first-frame aspect-ratio check before image-to-video;
 * - image-to-video, multi-voice dubbing and Capsule storyboard handoff;
 * - character, voice, fragment order, duration and supplier job id preserved;
 * - per-provider rate limiting (serialised through the render slot + floor delay);
 * - deterministic reconciliation (`unknown` / `failed` / `completed` / `retryable`).
 */

import { createHash } from "node:crypto";

import {
  DramaError,
  redactErrorText,
  redactIdentifier,
  type DramaMode,
  type DramaReconcileOutcome,
  type DramaScene,
} from "./contract";
import { logDrama } from "./drama-log";

/** The provider name carried in the project's `render.provider`. */
export type DramaProvider = "minimax" | "capsule" | "fake";

/** Authorized relay supplied by the main process; never embeds credentials. */
export interface ProviderRelay {
  (
    kind: "video.create" | "video.reconcile" | "tts.create" | "capsule.compose",
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}

/** One ordered voice track for a character in a scene. */
export interface DubTrack {
  character_id: string;
  voice_id: string;
  /** Redacted supplier task id for this dubbing step. */
  supplier_task_id: string | null;
}

/** What one scene video render produces. */
export interface SceneRenderOutput {
  output_id: string;
  /** Redacted supplier job/task id, used for reconciliation. */
  supplier_task_id: string;
  /** Simulated or relayed billed units (e.g. seconds or generations). */
  units: number;
  /** Amount in CNY; `null` when unknown (never interpreted as free). */
  amount: number | null;
  /** Which provider actually handled it. */
  provider: DramaProvider;
  /** Stable hash of the exact inputs, used for cache reuse. */
  inputHash: string;
  /** Exact duration and voice/character order preserved for the composite. */
  duration_sec: number;
  character_ids: string[];
  voice_ids: string[];
}

/** Reconciliation result for one supplier task. */
export interface ReconcileResult {
  outcome: DramaReconcileOutcome;
  output_id?: string | null;
  amount?: number | null;
  /** Redacted error detail; never a raw supplier response. */
  error?: string;
}

/** Capabilities shared by both adapters. */
export interface ProviderAdapter {
  readonly name: DramaProvider;
  readonly mode: DramaMode;
  /** Validate the first frame against the project's aspect ratio and pixel spec. */
  checkFirstFrame(input: FirstFrameInput): void;
  /** Image-to-video for one scene. */
  imageToVideo(input: SceneRenderInput): Promise<SceneRenderOutput>;
  /** Multi-voice dubbing plan: one voice per character in dialogue order. */
  dub(input: SceneRenderInput): Promise<{ tracks: DubTrack[] }>;
  /** Capsule storyboard handoff + composite (no-op for MiniMax). */
  handoff(input: SceneRenderInput): Promise<{ storyboardRef: string; composite: boolean }>;
  /** Query a supplier task by its redacted id without issuing a new charge. */
  reconcile(supplierTaskId: string): Promise<ReconcileResult>;
  /** Deterministic task id for an aborted in-flight call, when knowable. */
  taskIdFor?(input: SceneRenderInput): string | null;
}

export interface FirstFrameInput {
  width: number;
  height: number;
  aspectRatio: string;
}

export interface SceneRenderInput {
  projectId: string;
  episodeId: string;
  scene: DramaScene;
  revision: number;
  voices: Record<string, string>;
  width: number;
  height: number;
}

/**
 * Check that the declared pixel size matches the declared aspect ratio.
 * A mismatch here is the "画幅和首帧像素" P0 gate — rendering it would produce
 * stretched or letterboxed frames, so we refuse before any charge.
 */
export function checkAspectRatio(input: FirstFrameInput): void {
  const [w, h] = input.aspectRatio.split(":").map((n) => Number(n));
  if (!w || !h || w <= 0 || h <= 0) {
    logDrama("error", "providers.aspect_ratio_invalid", undefined, {
      aspect_ratio: input.aspectRatio,
      width: input.width,
      height: input.height,
    });
    throw new DramaError("INVALID_CONTRACT", `aspect_ratio "${input.aspectRatio}" is invalid`, false);
  }
  const declared = w / h;
  const actual = input.width / input.height;
  const tolerance = 0.02;
  if (Math.abs(declared - actual) / declared > tolerance) {
    logDrama("error", "providers.aspect_ratio_mismatch", undefined, {
      aspect_ratio: input.aspectRatio,
      width: input.width,
      height: input.height,
    });
    throw new DramaError(
      "INVALID_CONTRACT",
      `first frame ${input.width}x${input.height} does not match ${input.aspectRatio}`,
      false,
    );
  }
}

/** Ordered speaking characters and their voices for one scene. */
export function orderedVoices(input: SceneRenderInput): DubTrack[] {
  const seen = new Set<string>();
  const tracks: DubTrack[] = [];
  for (const line of input.scene.dialogue) {
    if (seen.has(line.character_id)) continue;
    seen.add(line.character_id);
    const voiceId = input.voices[line.character_id];
    if (!voiceId) {
      logDrama("error", "providers.voice_missing", undefined, {
        scene_id: input.scene.id,
        character_id: line.character_id,
      });
      throw new DramaError(
        "INVALID_CONTRACT",
        `scene ${input.scene.id}: no voice for character ${line.character_id}`,
        false,
      );
    }
    tracks.push({ character_id: line.character_id, voice_id: voiceId, supplier_task_id: null });
  }
  return tracks;
}

/** Shared simulation base for both adapters. */
abstract class FakeAdapter implements ProviderAdapter {
  abstract readonly name: DramaProvider;
  readonly mode: DramaMode = "mock";

  checkFirstFrame(input: FirstFrameInput): void {
    checkAspectRatio(input);
  }

  async imageToVideo(input: SceneRenderInput): Promise<SceneRenderOutput> {
    const inputHash = hashScene(input);
    const tracks = orderedVoices(input);
    const sceneFailure = input.scene.location.toLowerCase().includes("__fail__");
    if (sceneFailure) {
      throw new DramaError(
        "RENDER_FAILED",
        `scene ${input.scene.id}: simulated supplier failure`,
        true,
      );
    }
    return {
      output_id: `out_${this.name}_${inputHash.slice(0, 12)}`,
      supplier_task_id: `task_${inputHash.slice(0, 16)}`,
      units: input.scene.duration_sec,
      amount: null, // no real charge in simulation; null != free
      provider: this.name,
      inputHash,
      duration_sec: input.scene.duration_sec,
      character_ids: tracks.map((t) => t.character_id),
      voice_ids: tracks.map((t) => t.voice_id),
    };
  }

  async dub(input: SceneRenderInput): Promise<{ tracks: DubTrack[] }> {
    const tracks = orderedVoices(input);
    for (const track of tracks) {
      const h = createHash("sha256")
        .update(`${input.scene.id}|${track.character_id}|${track.voice_id}|${input.revision}`)
        .digest("hex");
      track.supplier_task_id = `tts_${h.slice(0, 12)}`;
    }
    return { tracks };
  }

  async handoff(_input: SceneRenderInput): Promise<{ storyboardRef: string; composite: boolean }> {
    // MiniMax has no storyboard handoff; Capsule overrides this.
    return { storyboardRef: "", composite: false };
  }

  taskIdFor(input: SceneRenderInput): string | null {
    return `task_${hashScene(input).slice(0, 16)}`;
  }

  /** Deterministic reconciliation for the four contract outcomes. */
  async reconcile(supplierTaskId: string): Promise<ReconcileResult> {
    const id = redactIdentifier(supplierTaskId) ?? "";
    if (id.includes("unknown")) return { outcome: "unknown" };
    if (id.includes("fail")) return { outcome: "failed", error: "simulated supplier task failed" };
    if (id.includes("retry")) return { outcome: "retryable", error: "simulated supplier task retryable" };
    if (!id.startsWith("task_")) return { outcome: "unknown" };
    return { outcome: "completed", output_id: `out_reconciled_${id.slice(5, 17)}`, amount: null };
  }
}

/** Simulated MiniMax adapter. */
export class FakeMiniMaxAdapter extends FakeAdapter {
  readonly name: DramaProvider = "minimax";
}

/** Simulated Capsule adapter: adds storyboard handoff + composite. */
export class FakeCapsuleAdapter extends FakeAdapter {
  readonly name: DramaProvider = "capsule";

  async handoff(input: SceneRenderInput): Promise<{ storyboardRef: string; composite: boolean }> {
    const ref = `sb_${hashScene(input).slice(0, 12)}`;
    return { storyboardRef: ref, composite: true };
  }
}

/**
 * Live adapter backed by an authorized main-process relay.
 *
 * The relay owns the endpoint, session and credentials. This adapter only
 * sends non-sensitive contract fields and stores redacted supplier task ids,
 * amounts and errors. Nothing here can claim a live integration when no relay
 * is configured — {@link adapterFor} refuses with `ADAPTER_UNAVAILABLE`.
 */
export class LiveRelayAdapter implements ProviderAdapter {
  readonly mode: DramaMode = "live";
  readonly name: DramaProvider;
  private readonly relay: ProviderRelay;

  constructor(name: DramaProvider, relay: ProviderRelay) {
    this.name = name;
    this.relay = relay;
  }

  checkFirstFrame(input: FirstFrameInput): void {
    checkAspectRatio(input);
  }

  async imageToVideo(input: SceneRenderInput): Promise<SceneRenderOutput> {
    const tracks = orderedVoices(input);
    const inputHash = hashScene(input);
    let raw: Record<string, unknown>;
    try {
      raw = await this.relay("video.create", {
        provider: this.name === "fake" ? "minimax" : this.name,
        project_id: input.projectId,
        episode_id: input.episodeId,
        scene_id: input.scene.id,
        revision: input.revision,
        duration_sec: input.scene.duration_sec,
        width: input.width,
        height: input.height,
        characters: tracks.map((t) => ({ character_id: t.character_id, voice_id: t.voice_id })),
        input_hash: inputHash,
      });
    } catch (error) {
      throw new DramaError(
        "ADAPTER_UNAVAILABLE",
        `scene ${input.scene.id}: authorized relay failed (${redactErrorText(String(error))})`,
        true,
      );
    }
    const outputId = asNonEmptyString(raw["output_id"]);
    const supplierTaskId = redactIdentifier(asNonEmptyString(raw["task_id"]));
    if (!outputId || !supplierTaskId) {
      throw new DramaError("ADAPTER_UNAVAILABLE", `scene ${input.scene.id}: relay returned no task id`, true);
    }
    return {
      output_id: outputId,
      supplier_task_id: supplierTaskId,
      units: input.scene.duration_sec,
      amount: asAmount(raw["amount"]),
      provider: this.name === "fake" ? "minimax" : this.name,
      inputHash,
      duration_sec: input.scene.duration_sec,
      character_ids: tracks.map((t) => t.character_id),
      voice_ids: tracks.map((t) => t.voice_id),
    };
  }

  async dub(input: SceneRenderInput): Promise<{ tracks: DubTrack[] }> {
    const tracks = orderedVoices(input);
    let raw: Record<string, unknown>;
    try {
      raw = await this.relay("tts.create", {
        provider: this.name === "fake" ? "minimax" : this.name,
        project_id: input.projectId,
        episode_id: input.episodeId,
        scene_id: input.scene.id,
        revision: input.revision,
        tracks: tracks.map((t) => ({ character_id: t.character_id, voice_id: t.voice_id })),
      });
    } catch (error) {
      throw new DramaError(
        "ADAPTER_UNAVAILABLE",
        `scene ${input.scene.id}: dubbing relay failed (${redactErrorText(String(error))})`,
        true,
      );
    }
    const returned = Array.isArray(raw["tracks"]) ? raw["tracks"] : [];
    return {
      tracks: tracks.map((track, i) => ({
        ...track,
        supplier_task_id: redactIdentifier(
          asNonEmptyString((returned[i] as Record<string, unknown> | undefined)?.["task_id"]),
        ),
      })),
    };
  }

  async handoff(input: SceneRenderInput): Promise<{ storyboardRef: string; composite: boolean }> {
    if (this.name !== "capsule") return { storyboardRef: "", composite: false };
    const raw = await this.relay("capsule.compose", {
      project_id: input.projectId,
      episode_id: input.episodeId,
      scene_id: input.scene.id,
      revision: input.revision,
    });
    return {
      storyboardRef: redactIdentifier(asNonEmptyString(raw["storyboard_ref"])) ?? "",
      composite: true,
    };
  }

  async reconcile(supplierTaskId: string): Promise<ReconcileResult> {
    const id = redactIdentifier(supplierTaskId);
    if (!id) return { outcome: "unknown" };
    let raw: Record<string, unknown>;
    try {
      raw = await this.relay("video.reconcile", { task_id: id });
    } catch (error) {
      return { outcome: "unknown", error: redactErrorText(String(error)) };
    }
    const outcome = asNonEmptyString(raw["outcome"]);
    if (outcome === "completed" || outcome === "failed" || outcome === "retryable" || outcome === "unknown") {
      return {
        outcome,
        output_id: asNonEmptyString(raw["output_id"]) ?? null,
        amount: asAmount(raw["amount"]),
        error: raw["error"] ? redactErrorText(String(raw["error"])) : undefined,
      };
    }
    return { outcome: "unknown" };
  }
}

export interface AdapterOptions {
  mode?: DramaMode;
  relay?: ProviderRelay;
}

/** Resolve an adapter by name and authorization mode. */
export function adapterFor(name: string, options: AdapterOptions = {}): ProviderAdapter {
  const mode = options.mode ?? "mock";
  if (mode === "live") {
    if (!options.relay) {
      throw new DramaError("ADAPTER_UNAVAILABLE", "live provider has no authorized relay", true);
    }
    if (name === "minimax" || name === "capsule" || name === "fake") {
      return new LiveRelayAdapter(name === "fake" ? "minimax" : name, options.relay);
    }
    logDrama("error", "providers.adapter_unavailable", undefined, {
      provider: name,
      mode,
    });
    throw new DramaError("ADAPTER_UNAVAILABLE", `provider "${name}" is not available`, true);
  }
  switch (name) {
    case "minimax":
      return new FakeMiniMaxAdapter();
    case "capsule":
      return new FakeCapsuleAdapter();
    case "fake":
      return new FakeMiniMaxAdapter();
    default:
      logDrama("error", "providers.adapter_unavailable", undefined, {
        provider: name,
      });
      throw new DramaError("ADAPTER_UNAVAILABLE", `provider "${name}" is not available`, true);
  }
}

/** Deterministic hash of the exact render inputs for one scene. */
export function hashScene(input: SceneRenderInput): string {
  const raw = JSON.stringify({
    p: input.projectId,
    e: input.episodeId,
    s: input.scene.id,
    d: input.scene.duration_sec,
    l: input.scene.location,
    t: input.scene.dialogue,
    v: input.voices,
    r: input.revision,
    w: input.width,
    h: input.height,
  });
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/**
 * Serialise renders per provider with a small floor delay so two scenes never
 * fire at the exact same millisecond (mimics supplier rate limiting). The real
 * exclusivity guarantee is the single render slot in the scheduler.
 */
export class RateLimiter {
  private readonly lastAt = new Map<string, number>();
  private readonly floorMs: number;

  constructor(floorMs = 20) {
    this.floorMs = floorMs;
  }

  async wait(provider: string): Promise<void> {
    const last = this.lastAt.get(provider) ?? 0;
    const wait = Math.max(0, last + this.floorMs - Date.now());
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastAt.set(provider, Date.now());
  }
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
