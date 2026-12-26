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
  /** R2: sample (single approved episode) vs production (series batch). */
  purpose?: DramaPurpose;
  /** R2: signed sample job required for same-series production. */
  sample_job_id?: string | null;
  /** R2: runtime version this project was authored against; checked on submit. */
  runtime_version?: string;
  /** Spec version computed by B when saving a signed sample. */
  spec_version?: string;
}

/** R2 capability mode. `live` means an authorized real adapter is configured. */
export type DramaMode = "live" | "mock" | "unavailable";

/** R2 submission purpose. Older clients omit `purpose` and may only make samples. */
export type DramaPurpose = "sample" | "production";

/** R2 reconciliation outcome — the four states must stay distinguishable. */
export type DramaReconcileOutcome = "unknown" | "failed" | "completed" | "retryable";

/** R2 `capabilities()` result: connection mode and real abilities, separately. */
export interface DramaCapabilities {
  mode: DramaMode;
  /** Stable identifier without credentials; empty when unauthenticated. */
  account_scope: string;
  story: boolean;
  video: boolean;
  tts: boolean;
  compose: boolean;
  probe: boolean;
}

/** One story scene with linked policy fact ids (R2 `generateStory`). */
export interface DramaStoryScene extends DramaScene {
  fact_ids: string[];
}

/** R2 `generateStory` response. */
export interface DramaStoryDraft {
  revision: number;
  outline: DramaOutline;
  scenes: DramaStoryScene[];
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
  /** R2 A4: the sample job / final output this sign-off is bound to. */
  sample_job_id?: string;
  sample_output_id?: string;
  output_id?: string;
  target_revision?: number;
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
  | "paused"
  | "reconciling"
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
  "queued" | "rendering" | "paused" | "reconciling" | "rendered" | "cancelled" | "failed"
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
  /** R2: which adapter mode produced this job. */
  mode: DramaMode;
  /** R2: scene ids whose render failed (episode fails if non-empty). */
  failed_scene_ids: string[];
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
  | "capabilities"
  | "generateStory"
  | "save"
  | "load"
  | "submit"
  | "getJob"
  | "cancel"
  | "pause"
  | "resume"
  | "preview"
  | "deliver"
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

/** FNV-1a hex hash; shared by spec/dedup helpers (stable across processes). */
export function fnv1a(raw: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/**
 * Version of the render specification that a signed sample is bound to.
 * Same-series production must use the identical spec version as the sample.
 */
export function specVersion(project: DramaProject): string {
  const voices = [...project.characters]
    .map((c) => [c.id, c.voice_id] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
  return fnv1a(JSON.stringify({
    a: project.aspect_ratio,
    w: project.width,
    h: project.height,
    f: project.fps,
    d: project.duration_sec,
    v: voices,
  }));
}

/** Voice ids referenced by one scene, in character order. */
export function sceneVoiceIds(scene: DramaScene, project: DramaProject): string[] {
  const voices = new Map(project.characters.map((c) => [c.id, c.voice_id]));
  return scene.dialogue.map((d) => voices.get(d.character_id) ?? "").filter(Boolean);
}

/** Find a valid, non-stale sign-off for the requested stage and revision. */
export function findSignOff(
  project: DramaProject,
  stage: DramaReviewRecord["stage"],
  revision: number,
  expect?: { sample_job_id?: string; sample_output_id?: string; output_id?: string },
): DramaReviewRecord | undefined {
  return project.reviews?.find((r) =>
    r.stage === stage &&
    r.decision === "approved" &&
    !r.stale &&
    (r.target_revision ?? r.revision) === revision &&
    (!expect?.sample_job_id || r.sample_job_id === expect.sample_job_id) &&
    (!expect?.sample_output_id || r.sample_output_id === expect.sample_output_id) &&
    (!expect?.output_id || (r.output_id ?? r.sample_output_id) === expect.output_id),
  );
}

/**
 * Production-entry approval chain check (R2 A4 + common gates).
 *
 * - sample: script sign-off for the current revision is required; a legacy
 *   client without `purpose` may only submit a sample.
 * - production: requires a signed sample job in the same series with the same
 *   spec version, plus a sample sign-off bound to that job and its output.
 * - release: requires a release sign-off bound to the final sample + revision.
 */
export function validateApprovalChain(params: {
  project: DramaProject;
  purpose: DramaPurpose;
  sample?: { job_id: string; output_id: string | null; revision: number; series_id: string; spec_version: string } | null;
  stage?: "sample" | "release";
  /** Final sample output for a standalone sample release sign-off. */
  finalOutputId?: string | null;
}): string[] {
  const { project, purpose, sample } = params;
  const problems: string[] = [];
  if (project.status !== "approved") problems.push("project is not approved");
  if (project.policy_facts?.some((f) => f.status !== "verified")) {
    problems.push("a policy fact is not verified");
  }
  if (!findSignOff(project, "script", project.revision)) {
    problems.push("script sign-off is missing for this revision");
  }
  if (purpose === "production") {
    if (!sample) problems.push("signed sample_job_id is required for production");
    else {
      if (sample.series_id !== project.series_id) problems.push("sample belongs to a different series");
      if (sample.spec_version !== specVersion(project)) problems.push("sample spec version differs");
      if (!sample.output_id) problems.push("sample has no rendered output");
      if (!project.sample_job_id || project.sample_job_id !== sample.job_id) {
        problems.push("project.sample_job_id does not match the signed sample");
      }
      if (!findSignOff(project, "sample", sample.revision, {
        sample_job_id: sample.job_id,
        sample_output_id: sample.output_id ?? undefined,
      })) {
        problems.push("sample sign-off does not bind to the final sample output");
      }
    }
  }
  if (params.stage === "release") {
    const finalOutput = sample?.output_id ?? params.finalOutputId;
    if (!finalOutput) problems.push("final sample output is required for release");
    else if (!findSignOff(project, "release", project.revision, {
      ...(sample ? { sample_job_id: sample.job_id, sample_output_id: finalOutput } : {}),
      output_id: finalOutput,
    })) {
      problems.push("release sign-off does not bind to the final sample and revision");
    }
  }
  return problems;
}

/**
 * Redact a supplier task / job identifier before logging or persisting.
 * Credentials, URLs, query strings and raw response bodies are never kept.
 */
export function redactIdentifier(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/[^\w.:-]/g, "_").slice(0, 64);
  return cleaned || null;
}

/** Strip anything that looks like a token, secret, URL or key from error text. */
export function redactErrorText(text: string): string {
  return text
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, "[redacted]")
    .replace(/(Bearer\s+)[^\s,;]+/gi, "$1[redacted]")
    .replace(/((?:token|secret|api[_-]?key|password)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]")
    .replace(/https?:\/\/[^\s"']+/g, "[url]")
    .slice(0, 240);
}
