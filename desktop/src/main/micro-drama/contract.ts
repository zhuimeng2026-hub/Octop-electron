/**
 * Frozen v1 contract for the政务 AI micro-drama (T-008), desktop side.
 *
 * This is the B-side TypeScript mirror of the JSON contract in `docs/todo.md`
 * §T-008. Both machines code against the same shape: A owns the page-side
 * definition, B owns the desktop types and implementation. The shape here must
 * stay byte-compatible with the agreed sample — the renderer passes these
 * objects across the bridge unchanged.
 *
 * Two rules shape the whole module:
 *
 * - A draft must never reach a paid renderer. Submission from anything other
 *   than `approved` is refused with `REVIEW_REQUIRED`.
 * - Local rework returns to a *specific scene* at `script_pending` and bumps
 *   `revision`, invalidating the old review. A silent full re-render is not
 *   allowed.
 */

/** One speaking character. `voice_id` selects a dubbing timbre at render time. */
export interface DramaCharacter {
  id: string;
  name: string;
  voice_id: string;
  reference_image?: string;
  costume?: string;
  locked?: { reference_image?: boolean; costume?: boolean; voice_id?: boolean };
}

/** One line spoken by a character inside a scene. */
export interface DramaDialogue {
  character_id: string;
  text: string;
}

/** One shot/scene of an episode. Durations within an episode must sum to the total. */
export interface DramaScene {
  id: string;
  duration_sec: number;
  location: string;
  dialogue: DramaDialogue[];
  action?: string;
  camera?: string;
  subtitle?: string;
}

/** Renderer assignment. `attempt` increments on every (re)submit. */
export interface DramaRenderState {
  provider: string;
  job_id: string | null;
  attempt: number;
  status?: DramaJobStatus;
  progress?: number;
  output_id?: string | null;
}

/**
 * Cost ledger. `quoted`/`actual` are `null` until a price is known — `null`
 * explicitly does NOT mean free, and must never be rendered as "0元".
 */
export interface DramaCost {
  currency: string;
  quoted: number | null;
  actual: number | null;
}

/** The project object that crosses the bridge. */
export interface DramaProject {
  project_id: string;
  /** Empty for a standalone short; shared character library for a series. */
  series_id: string;
  episode_id: string;
  kind: "episode" | "standalone";
  title: string;
  aspect_ratio: string;
  /** Sum of all scene durations. */
  duration_sec: number;
  characters: DramaCharacter[];
  scenes: DramaScene[];
  status: DramaStatus;
  render: DramaRenderState;
  cost: DramaCost;
  /** Bumped on every local rework; invalidates the previous review. */
  revision: number;
  width: number;
  height: number;
  fps: number;
  /**
   * A2/A3 optional workflow fields. B does not act on them, but preserves them
   * verbatim through save/load/rework so A's policy facts, reviews, checklist
   * and packaging survive a round-trip through the desktop bridge.
   */
  policy_facts?: DramaPolicyFact[];
  outline?: DramaOutline;
  reviews?: DramaReviewRecord[];
  confirmed_checklist?: DramaChecklistItem[];
  rework_scene_ids?: string[];
  packaging?: DramaPackaging;
}

/** Optional policy-fact card from A2 (source/provenance carried through). */
export interface DramaPolicyFact {
  id: string;
  assertion: string;
  source_url?: string;
  source_fingerprint?: string;
  quote: string;
  scope: string;
  effective_date: string;
  status: "unverified" | "verified" | "rejected";
  verified_by?: string;
  verified_at?: string;
}

/** Optional story outline from A2. */
export interface DramaOutline {
  source_question: string;
  logline: string;
  beats: string[];
}

/** Optional review sign-off record from A3. */
export interface DramaReviewRecord {
  id: string;
  stage: "business" | "script" | "sample" | "release";
  decision: "approved" | "rejected" | "changes_requested";
  revision: number;
  round: number;
  comment: string;
  signed_by: string;
  signed_at: string;
  stale?: boolean;
  scene_ids?: string[];
}

/** Optional P0/P1 confirmed-checklist item from A3. */
export interface DramaChecklistItem {
  key: string;
  label: string;
  value: string;
  confirmed_by: string;
  confirmed_at: string;
  not_applicable?: boolean;
}

/** Optional packaging spec from A2/A3. */
export interface DramaPackaging {
  opening: string;
  ending: string;
  watermark: string;
  subtitle_font: string;
}

/**
 * Lifecycle. The happy path runs left to right; local rework jumps back to
 * `script_pending` at a single scene (see {@link reworkScene}).
 */
export type DramaStatus =
  | "draft"
  | "fact_pending"
  | "script_pending"
  | "review_pending"
  | "approved"
  | "queued"
  | "rendering"
  | "rendered"
  | "final_review"
  | "delivered"
  | "rejected"
  | "cancelled"
  | "failed";

/**
 * The stable error codes frozen in the contract — exactly the nine codes A
 * owns in `dashboard/src/utils/desktopBridge.ts`. Do not add a code here
 * without A updating the shared definition; internal-only conditions are
 * mapped onto one of these (e.g. a missing job is `INVALID_CONTRACT`).
 */
export type DramaErrorCode =
  | "INVALID_CONTRACT"
  | "FACT_UNVERIFIED"
  | "REVIEW_REQUIRED"
  | "ADAPTER_UNAVAILABLE"
  | "QUEUE_BUSY"
  | "DUPLICATE_CHARGE_GUARD"
  | "RENDER_FAILED"
  | "ASSET_LICENSE_REQUIRED"
  | "DELIVERY_FAILED";

/** The subset of {@link DramaStatus} a render job may report to the page. */
export type DramaJobStatus = Extract<
  DramaStatus,
  "queued" | "rendering" | "rendered" | "cancelled" | "failed"
>;

/** Success payload or a uniform error envelope (the A-owned `DramaResponse<T>`). */
export type DramaResponse<T> = T | { error: DramaErrorBody };

/** Whether a dramaV1 response is the error envelope. */
export function isDramaError<T>(value: DramaResponse<T>): value is { error: DramaErrorBody } {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof (value as { error?: unknown }).error === "object" &&
    (value as { error: unknown }).error !== null
  );
}

/**
 * Uniform failure envelope. `trace_id` is stable per failure and correlates
 * the log line; it never carries a token, secret or customer data.
 */
export interface DramaErrorBody {
  code: DramaErrorCode;
  message: string;
  retryable: boolean;
  trace_id: string;
}

/** Result of a render-job bridge call — the A-owned `DramaJob` shape. */
export interface DramaJobResult {
  job_id: string;
  status: DramaJobStatus;
  revision: number;
  progress: number;
  output_id: string | null;
}

/** Error thrown inside the module; carried to the page as {@link DramaErrorBody}. */
export class DramaError extends Error {
  readonly code: DramaErrorCode;
  readonly retryable: boolean;
  /** Stable per-failure id, safe to log. */
  readonly trace_id: string;

  constructor(code: DramaErrorCode, message: string, retryable: boolean, traceId?: string) {
    super(message);
    this.name = "DramaError";
    this.code = code;
    this.retryable = retryable;
    this.trace_id = traceId ?? newTraceId();
  }

  toBody(): DramaErrorBody {
    return { code: this.code, message: this.message, retryable: this.retryable, trace_id: this.trace_id };
  }
}

/** Short, opaque, non-sensitive correlation id. */
export function newTraceId(): string {
  return `tr_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** Actions the `dramaV1` desktop bridge exposes. */
export type DramaV1Action =
  | "save"
  | "load"
  | "submit"
  | "getJob"
  | "cancel"
  | "rework"
  | "delivery";

/**
 * Stable dedup key for a paid step.
 *
 * Account, project, episode, scene, step and input version together identify
 * one chargeable action. The key is persisted BEFORE the request is sent; a
 * crash between the two is therefore recoverable as "already attempted" and
 * never becomes a blind double charge.
 */
export interface DedupKeyParts {
  account: string;
  projectId: string;
  episodeId: string;
  sceneId: string;
  step: string;
  inputVersion: string;
}

/** Deterministic, path-safe dedup key. Order of parts is fixed. */
export function dedupKey(p: DedupKeyParts): string {
  const raw = [p.account, p.projectId, p.episodeId, p.sceneId, p.step, p.inputVersion].join("|");
  // FNV-1a: stable across processes, dependency-free, hex only (safe as a filename).
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${h >>> 0}.${raw.length}`;
}

/**
 * Hash of the render-relevant input for a scene. Changing wording, voice or
 * duration changes the hash and therefore permits a new charge; anything else
 * reuses the cached result.
 */
export function sceneInputVersion(scene: DramaScene, voiceIds: string[]): string {
  const raw = JSON.stringify({
    d: scene.duration_sec,
    l: scene.location,
    v: voiceIds,
    t: scene.dialogue.map((d) => [d.character_id, d.text]),
  });
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** Approved checklist attached to the simulated sample, with review records. */
export interface ConfirmedChecklist {
  aspectRatio: string;
  durationSec: number;
  sceneCount: number;
  language: string;
  deliverySpec: { width: number; height: number; fps: number };
  /** Every P0 gate that was confirmed before approval. */
  confirmed: string[];
  reviews: Array<{ role: string; decision: "approve" | "reject"; at: number; version: number }>;
}

/**
 * Validate the structural invariants of a project. Returns a list of human
 * readable problems; empty means the contract is sound.
 */
export function validateProject(project: DramaProject): string[] {
  const problems: string[] = [];
  if (!project.project_id) problems.push("project_id is empty");
  if (!project.episode_id) problems.push("episode_id is empty");
  if (project.kind !== "episode" && project.kind !== "standalone") problems.push("kind is invalid");
  if (project.kind === "standalone" && project.series_id !== "") problems.push("standalone requires empty series_id");
  if (project.kind === "episode" && !project.series_id) problems.push("episode requires series_id");
  if (!Array.isArray(project.scenes) || project.scenes.length === 0) problems.push("scenes is empty");
  const sum = project.scenes.reduce((n, s) => n + s.duration_sec, 0);
  if (sum !== project.duration_sec) problems.push(`scene durations sum to ${sum}, expected ${project.duration_sec}`);
  if (project.width <= 0 || project.height <= 0 || project.fps <= 0) problems.push("invalid video spec");
  if (project.cost.quoted === null && project.cost.actual !== null) problems.push("actual cost without a quote");
  const charIds = new Set(project.characters.map((c) => c.id));
  for (const s of project.scenes) {
    for (const d of s.dialogue) {
      if (!charIds.has(d.character_id)) problems.push(`scene ${s.id} references unknown character ${d.character_id}`);
    }
  }
  return problems;
}

/** Clone a project so callers cannot mutate the stored copy through a reference. */
export function cloneProject(project: DramaProject): DramaProject {
  return JSON.parse(JSON.stringify(project)) as DramaProject;
}
