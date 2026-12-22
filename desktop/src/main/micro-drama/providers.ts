/**
 * Supplier adapters for T-008 B2 — simulated MiniMax / Capsule.
 *
 * No real paid call is made here. Every adapter is a deterministic fake that
 * records what it WOULD charge and returns an output id. The real entry points
 * are deliberately absent: the contractual `ADAPTER_UNAVAILABLE` code is used
 * when a caller asks for a live provider, so there is no accidental billing.
 *
 * Guards implemented here (all contract requirements):
 * - first-frame aspect-ratio check before image-to-video;
 * - image-to-video, multi-voice dubbing and Capsule storyboard handoff;
 * - per-provider rate limiting (serialised through the render slot + a floor delay);
 * - one failing scene never drags the other scenes/episodes down;
 * - a stable dedup key persisted before the request (see `BillingLedger`).
 */

import { createHash } from "node:crypto";

import { DramaError, type DramaScene } from "./contract";
import { logDrama } from "./drama-log";

/** The provider name carried in the project's `render.provider`. */
export type DramaProvider = "minimax" | "capsule" | "fake";

/** What one scene render produces in the simulation. */
export interface SceneRenderOutput {
  output_id: string;
  /** Simulated billed units (e.g. seconds or generations). */
  units: number;
  /** Which provider actually handled it. */
  provider: DramaProvider;
  /** Stable hash of the exact inputs, used for cache reuse. */
  inputHash: string;
}

/** Capabilities shared by both adapters. */
export interface ProviderAdapter {
  readonly name: DramaProvider;
  /** Validate the first frame against the project's aspect ratio and pixel spec. */
  checkFirstFrame(input: FirstFrameInput): void;
  /** Image-to-video for one scene. */
  imageToVideo(input: SceneRenderInput): Promise<SceneRenderOutput>;
  /** Multi-voice dubbing plan: one voice per character referenced in the scene. */
  dub(input: SceneRenderInput): Promise<{ tracks: Array<{ character_id: string; voice_id: string }> }>;
  /** Capsule storyboard handoff + composite (no-op for MiniMax). */
  handoff(input: SceneRenderInput): Promise<{ storyboardRef: string; composite: boolean }>;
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

/** Shared simulation base for both adapters. */
abstract class FakeAdapter implements ProviderAdapter {
  abstract readonly name: DramaProvider;

  checkFirstFrame(input: FirstFrameInput): void {
    checkAspectRatio(input);
  }

  async imageToVideo(input: SceneRenderInput): Promise<SceneRenderOutput> {
    const inputHash = hashScene(input);
    const outputId = `out_${this.name}_${inputHash.slice(0, 12)}`;
    return {
      output_id: outputId,
      units: input.scene.duration_sec,
      provider: this.name,
      inputHash,
    };
  }

  async dub(input: SceneRenderInput): Promise<{ tracks: Array<{ character_id: string; voice_id: string }> }> {
    const seen = new Set<string>();
    const tracks: Array<{ character_id: string; voice_id: string }> = [];
    for (const line of input.scene.dialogue) {
      if (seen.has(line.character_id)) continue;
      seen.add(line.character_id);
      const voiceId = input.voices[line.character_id];
      if (!voiceId) {
        logDrama("error", "providers.voice_missing", undefined, {
          scene_id: input.scene.id,
          character_id: line.character_id,
        });
        throw new DramaError("INVALID_CONTRACT", `no voice for character ${line.character_id}`, false);
      }
      tracks.push({ character_id: line.character_id, voice_id: voiceId });
    }
    return { tracks };
  }

  async handoff(_input: SceneRenderInput): Promise<{ storyboardRef: string; composite: boolean }> {
    // MiniMax has no storyboard handoff; Capsule overrides this.
    return { storyboardRef: "", composite: false };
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

/** Resolve an adapter by name. `live` providers are intentionally unavailable. */
export function adapterFor(name: string): ProviderAdapter {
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
