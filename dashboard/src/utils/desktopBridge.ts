/**
 * Typed access to the Electron shell bridge injected by the desktop preload as
 * ``window.octopDesktop``. In a browser (server mode) this is absent, so the
 * Dashboard falls back to its existing Python self-update flow.
 */

export interface DesktopClientSettings {
  launchAtLogin: boolean;
  closeBehavior: "quit" | "tray";
  themeBackground: "system" | "light" | "dark";
  stableOnly: boolean;
  /** Background check for a new Dashboard bundle (front-end only). */
  dashboardAutoUpdate: boolean;
}

/**
 * How the shell reports the state of the video-tools output directory.
 *
 * The codes are stable so the page can branch on them; the message is for
 * the user and stays in the shell's language.
 */
export type DesktopOutputDirectoryCode =
  | "OK"
  | "EMPTY"
  | "NOT_ABSOLUTE"
  | "NOT_FOUND"
  | "NOT_A_DIRECTORY"
  | "NOT_WRITABLE";

/** The outcome of checking one output directory. */
export interface DesktopOutputDirectoryValidation {
  /** Whether the directory can be used as the output root. */
  ok: boolean;
  /** Machine-readable reason; `"OK"` when {@link ok}. */
  code: DesktopOutputDirectoryCode;
  /** Human-readable detail for the UI. */
  message: string;
  /** The absolute path that was checked. */
  path: string;
}

/**
 * The directory the video tools write their results into.
 *
 * Empty means "not configured": the tools then use their own default and the
 * UI asks the user to pick a directory.
 */
export interface DesktopOutputDirectorySettings {
  /** Absolute directory the video tools write into. */
  outputRoot: string;
}

export interface DesktopUpdateCheckResult {
  status: "update-available" | "up-to-date" | "error";
  currentVersion: string;
  latestVersion: string | null;
  error: string | null;
}

/**
 * Outcome of one Dashboard-bundle (front-end only) update check.
 *
 * `contract-mismatch` is not a failure: the published bundle is fine, this
 * client is too old to run it. The page has to say so, otherwise the feature
 * just looks broken.
 */
export interface DesktopDashboardUpdateResult {
  status:
    | "updated"
    | "up-to-date"
    | "contract-mismatch"
    | "suspended"
    | "failed";
  version: string | null;
  current: string | null;
  detail: string;
}

export interface DesktopPlatformInfo {
  platform: "darwin" | "win32" | "linux";
  arch: string;
  isDesktop: true;
}

/**
 * Theme for the *native* window controls the shell keeps (macOS traffic lights,
 * Windows caption buttons). `scheme` is the user's preference, so "system" keeps
 * following the OS instead of pinning today's answer.
 */
export interface DesktopWindowChromeTheme {
  mode: "light" | "dark";
  scheme?: "system" | "light" | "dark";
}

export interface WindowsMenuCommand {
  kind: "command";
  id: string;
  label: string;
  accelerator: string | null;
}

export interface WindowsMenuSeparator {
  kind: "separator";
}

export type WindowsMenuEntry = WindowsMenuCommand | WindowsMenuSeparator;

export interface WindowsMenuModel {
  titles: string[];
  menus: WindowsMenuEntry[][];
}

/**
 * A JWT minted by the shell from its stored device credential. The credential
 * itself never crosses the bridge.
 */
export interface DesktopIssuedSession {
  access_token: string;
  expires_in: number;
}

export interface DesktopSessionBridge {
  /** Bind the credential to the signed-in user; false when the shell refused. */
  register(accessToken: string): Promise<boolean>;
  /** Mint a fresh JWT, or null when this install has no usable credential. */
  renew(): Promise<DesktopIssuedSession | null>;
  /** Forget this install's credential. */
  revoke(accessToken: string): Promise<boolean>;
}

/**
 * How an external application is reached: a local CLI, or an MCP server over
 * stdio.
 */
export type ExternalAppKind = "cli" | "mcp";

/** A configured external application. */
export interface ExternalAppConfig {
  id: string;
  name: string;
  kind: ExternalAppKind;
  /** Absolute path to the application directory. */
  path: string;
  /** Command used to launch the app or its MCP server. */
  command: string;
  args: string[];
  cwd?: string | null;
  description?: string | null;
  enabled: boolean;
  /** MCP transport from a manifest; legacy entries omit it and use stdio. */
  transport?: "stdio" | "streamable_http";
  /** Remote MCP URL, present only for `streamable_http` entries. */
  remoteUrl?: string;
  /** Remote MCP headers (values may carry `${ENV_VAR}` placeholders). */
  remoteHeaders?: Record<string, string>;
}

/** Machine-readable reason an entry could not be used. */
export type ExternalAppErrorCode =
  | "NOT_FOUND"
  | "NOT_A_DIRECTORY"
  | "PATH_EMPTY"
  | "COMMAND_MISSING"
  | "NOT_EXECUTABLE"
  | "LAUNCH_FAILED"
  | "MCP_HANDSHAKE_FAILED"
  | "MCP_TOOL_FAILED"
  | "MCP_TIMEOUT"
  | "INVALID_CONFIG"
  | "UNKNOWN_APP"
  | "INTERNAL";

/** Result of validating one configured path/command pair. */
export interface ExternalAppValidation {
  id: string;
  ok: boolean;
  code: ExternalAppErrorCode | "";
  message: string;
  resolvedPath: string;
  ready: boolean;
}

/** One check in a connection diagnostic report. */
export interface ExternalAppDiagnosisCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Structured result of the `diagnose` channel, rendered directly by the UI. */
export interface ExternalAppDiagnosis {
  ok: boolean;
  checks: ExternalAppDiagnosisCheck[];
  tools: string[];
  protocolVersion: string;
}

/** A tool exposed by an MCP-backed external application. */
export interface ExternalAppTool {
  name: string;
  description?: string | null;
  inputSchema?: Record<string, unknown> | null;
}

/** How one external application is invoked. */
export interface ExternalAppInvokeOptions {
  /** MCP tool to call. Required for MCP-backed entries. */
  tool?: string;
  /** Tool arguments, passed to the server as-is. */
  payload?: Record<string, unknown>;
  /**
   * Budget for the call, in milliseconds.
   *
   * A tool that renders media needs minutes, so the caller may raise the
   * default one.
   */
  timeoutMs?: number;
  /**
   * The caller's access token.
   *
   * The shell uses it to read the server's active model and hand the
   * credentials to a local tool that calls the model itself. The token never
   * reaches the tool.
   */
  token?: string;
}

/** Outcome of invoking an external application. */
export interface ExternalAppInvokeResult {
  ok: boolean;
  code: ExternalAppErrorCode | "";
  message: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  data?: unknown;
}

/** A configured entry together with its live validation state. */
export interface ExternalAppEntry extends ExternalAppConfig {
  validation: ExternalAppValidation;
}

/**
 * A known application the shell can configure on this machine.
 *
 * The renderer has no filesystem access, so the shell resolves where each
 * known application lives instead of the page naming a directory.
 */
export interface ExternalAppPresetInfo {
  /** Stable id used as the external-application entry id. */
  id: string;
  /** Display name. */
  name: string;
  /** Where the application was found; empty when it is not installed. */
  path: string;
  /** The absolute interpreter that runs the server script. */
  command: string;
  /** The server script, relative to {@link path}. */
  script: string;
  /** What the application does. */
  description: string;
  /** False when the application is not installed on this machine. */
  available: boolean;
}

/**
 * The external-application surface of the desktop bridge.
 *
 * Absent on an older shell and in a browser — feature detection gates every
 * call, so the sidebar can hide the group entirely.
 */
export interface ExternalAppsBridge {
  /** Drive the studio's own edit workflow over its MCP server. */
  capsuleEdit?(
    appId: string,
    workspaceDir: string,
    request: CapsuleEditRequest,
  ): Promise<CapsuleEditResult>;
  /** Read-only intent planning; never triggers preview/render or a paid call. */
  capsuleAgentPlan?(
    appId: string,
    workspaceDir: string,
    intent: string,
    selectedShotId?: string,
    token?: string,
    billing?: CapsuleBillingAck,
  ): Promise<CapsuleAgentPlanResult>;
  /**
   * Read-only multi-shot change-card planning.
   *
   * Never triggers preview/render or a paid call: it only reads the project
   * and asks the model what should change.
   */
  capsuleAgentChangeCards?(
    appId: string,
    workspaceDir: string,
    intent: string,
    token?: string,
    billing?: CapsuleBillingAck,
  ): Promise<CapsuleChangeCardsResult>;
  /** What the studio can do on this machine; read-only and free. */
  capsuleStudioProfile?(appId: string): Promise<CapsuleStudioProfile>;
  list(): Promise<ExternalAppEntry[]>;
  save(entry: ExternalAppConfig): Promise<ExternalAppEntry[]>;
  remove(id: string): Promise<ExternalAppEntry[]>;
  /** Check a directory the user picked, before it is saved. */
  validate(path: string): Promise<ExternalAppValidation>;
  invoke(
    id: string,
    options?: ExternalAppInvokeOptions,
  ): Promise<ExternalAppInvokeResult>;
  /**
   * Close the live MCP session of one entry.
   *
   * Sessions are reused between calls, so a server process started before a
   * component upgrade keeps serving the old code. Closing it makes the next
   * call start the freshly installed version. Optional: a shell from before
   * this channel existed keeps its session, and the caller then reports a
   * stale capability probe instead of crashing.
   */
  closeSession?(id: string): Promise<boolean>;
  /** Tools exposed by an MCP-backed entry. */
  tools(id: string): Promise<ExternalAppTool[]>;
  /** Connection diagnostics: handshake + tool capability probe. */
  diagnose?(id: string): Promise<ExternalAppDiagnosis>;
  /** Where the known applications live on this machine. */
  presets?(): Promise<ExternalAppPresetInfo[]>;
  /**
   * The components the shell manages itself (the studio, the video
   * breakdown tool). They live in their own channel because they are
   * registered, versioned and rolled back by the shell rather than
   * configured by the user — so they are *not* part of `list()`.
   */
  managed?(): Promise<ManagedComponentInfo[]>;
  /**
   * Fetch a managed component from the distribution repository.
   *
   * The components are too large to ship inside the package, so the shell
   * downloads them on demand. Absent on a shell from before this channel
   * existed — the page then tells the user to configure the application by
   * hand instead of offering an install button that cannot work.
   */
  installManaged?(
    id: string,
    token?: string,
  ): Promise<ManagedComponentInstallState>;
  /** The installation state of the managed components, for progress. */
  managedInstallStatus?(): Promise<ManagedComponentInstallState[]>;
  /**
   * Install rea-video's OCR/ASR extras from the distribution point using the
   * server-provided read-only token. Optional: older shells keep the MCP
   * `install_extras` fallback.
   */
  installReaVideoExtras?(token?: string): Promise<ReaVideoExtrasInstallResult>;
}

/** One edit action the studio understands. */
export type CapsuleEditRequest =
  | { action: "read" }
  | {
      action: "preview";
      revision: string;
      request_id: string;
      edit: CapsuleEdit;
    }
  | { action: "status"; job_id: string }
  | {
      action: "render";
      revision: string;
      request_id: string;
      preview_ids: string[];
    }
  | { action: "pickReference" };
/** One edit to apply, discriminated by kind. */
export type CapsuleEdit =
  | {
      kind: "image_region";
      shot_id: string;
      prompt: string;
      rect: { x: number; y: number; width: number; height: number };
      reference_path?: string;
    }
  | {
      kind: "voice" | "voice_captions";
      language: "zh" | "en";
      voice_id: string;
      dialogue: Array<{ id: string; text: string }>;
      erase_rect?: { x: number; y: number; width: number; height: number };
      burned_in?: boolean;
    }
  | {
      kind: "video";
      shot_id: string;
      mode: "image" | "text";
      prompt: string;
      image_preview_id?: string;
    };
/** The studio's answer to one edit action. */
export interface CapsuleEditResult {
  ok: boolean;
  status: string;
  data?: unknown;
  issues: string[];
}

/** A read-only plan produced by the Agent; nothing has been executed. */
export interface CapsuleAgentPlanResult {
  ok: boolean;
  status:
    | "ready"
    | "needs_disambiguation"
    | "invalid_request"
    | "failed"
    | string;
  data?: {
    revision: string;
    proposal?: {
      kind: "image_region" | "video" | "voice" | "voice_captions";
      shot_id?: string;
      shot_label?: string;
      prompt?: string;
      rect?: { x: number; y: number; width: number; height: number };
      voice_id?: string;
      language?: "en" | "zh";
      dialogue?: Record<string, string>;
      burned_in?: boolean;
      mode?: "image" | "text";
      paid: boolean;
      provider?: string;
      rationale: string;
      scope?: "workspace";
      route?: string;
    };
    candidates?: {
      shot_id: string;
      label: string;
      start_ms: number;
      end_ms: number;
    }[];
    /**
     * Which planner produced this plan.
     *
     * "model" is the relay-backed planner; "rules" is the local matcher. The
     * user is told which one ran, because a rule-based plan is a guess and a
     * model plan is a reading of what they asked for.
     */
    source?: "model" | "rules";
  };
  issues: string[];
  /** Billing outcome of the planner call, independent from the plan itself. */
  billing?: BillingCallInfo;
}

/**
 * The field of a shot a change card touches.
 *
 * The names are told apart because they do not end up in the same place: the
 * caption is burned into the picture, the dialogue is the wording of the
 * voice track.
 */
export type CapsuleChangeFieldName =
  | "caption"
  | "dialogue"
  | "image_prompt"
  | "video";

/** One field's before / after pair on a change card. */
export interface CapsuleChangeField {
  field: CapsuleChangeFieldName;
  /**
   * What the shot carries now.
   *
   * Always taken from the workspace, never from the model. Empty for
   * `image_prompt`: the studio keeps the frame, not the prompt that made it.
   */
  before: string;
  /** What the change would write. */
  after: string;
}

/** One shot's proposed change. */
export interface CapsuleChangeCard {
  shotId: string;
  shotLabel: string;
  /** The fields this shot's change touches. */
  changes: CapsuleChangeField[];
  /** Why the agent proposes this change. */
  rationale: string;
  /** The voice that would speak the new wording. */
  voiceId?: string;
  /** The language of the new wording. */
  language?: "en" | "zh";
  /** Whether adopting this card may spend money. */
  paid?: boolean;
  /** Which provider would be called. */
  provider?: string;
}

/** A read-only set of change cards produced by the Agent. */
export interface CapsuleChangeCardsResult {
  ok: boolean;
  status:
    | "ready"
    | "needs_disambiguation"
    | "invalid_request"
    | "failed"
    | string;
  /** The planned cards, one per shot. */
  cards: CapsuleChangeCard[];
  /** Why the plan is not usable, when it is not. */
  issues: string[];
  /**
   * Which planner produced the cards.
   *
   * Absent when no plan ran at all — a workspace that could not be read is
   * not the rules' doing.
   */
  source?: "model" | "rules";
  /** Billing outcome of the planner call, independent from the cards. */
  billing?: BillingCallInfo;
}

/** One recipe the studio can run. */
export interface CapsuleRecipe {
  /** The recipe's directory name, as the studio knows it. */
  name: string;
  /** The human-readable name. */
  displayName?: string;
  /** One line describing what the recipe makes. */
  summary?: string;
  /** The category the recipe belongs to. */
  category?: string;
  /** When the recipe is the right choice. */
  whenToUse?: string;
  /** When the recipe is the wrong choice. */
  whenNotToUse?: string;
  /** The inputs the recipe requires. */
  requiredInputs?: string[];
}

/** One provider capability the studio can unlock. */
export interface CapsuleProviderCapability {
  /** The kind of media the capability produces. */
  category: string;
  /** The providers that already work. */
  ready: string[];
  /** The providers that could work with more configuration. */
  unlock: string[];
}

/**
 * The studio's own report about itself.
 *
 * The re-render screen shows this so the agent's capabilities are visible
 * before something fails. Every tool behind it is read-only and free.
 */
export interface CapsuleStudioProfile {
  /** Whether the studio answered at all. */
  ok: boolean;
  /** True when the studio's planner has a model to call. */
  planningModelConfigured: boolean;
  /** Whether the machine can render at all. */
  ffmpegOk: boolean;
  /** How many recipes the studio ships. */
  recipeCount: number;
  /** The recipes, ready to render. */
  recipes: CapsuleRecipe[];
  /** The provider capabilities, ready and unlockable. */
  capabilities: CapsuleProviderCapability[];
  /** Why the report is missing, when it is. */
  error?: string;
}

/** One shell-managed component, as the shell reports it. */
export interface ManagedComponentInfo {
  id: string;
  version: string;
  state: "ready" | "missing" | "invalid" | "unregistered";
  message: string;
  /** Id of the user-configured entry this component is bound to, if any. */
  entryId: string | null;
  missingPaths: string[];
  /**
   * The version the shell requires (the manifest's version lock).
   *
   * `version` is what is installed; the two differ when the distribution
   * never delivered the locked build, which is exactly the state where the
   * component is too old to know the tool the page calls.
   */
  expectedVersion?: string;
  /** True when a developer source checkout shadows the downloaded component. */
  developerOverride?: boolean;
}

/**
 * The installation state of one managed component.
 *
 * The components are downloaded on demand, so the page has to be able to
 * show that a download is running and how far it got.
 */
export interface ManagedComponentInstallState {
  id: string;
  state: "ready" | "missing" | "installing" | "failed";
  progress: number | null;
  partId: string | null;
  errorCode: string | null;
  message: string;
}

/** Result of filling rea-video's OCR/ASR extras from the distribution point. */
export interface ReaVideoExtrasInstallResult {
  ok: boolean;
  /** The extra names actually installed, e.g. "ocr,asr". */
  installed?: string;
  /** Machine-readable failure reason when `ok` is false. */
  errorCode?:
    | "NO_COMPONENT"
    | "NO_COORDINATES"
    | "DOWNLOAD_FAILED"
    | "HASH_MISMATCH"
    | "EXTRACT_FAILED"
    | "UNKNOWN";
  message?: string;
}

/**
 * One Capsule Cinema workspace that can be re-rendered.
 *
 * The studio only accepts directories under its own `output/` tree, and
 * `run_concat.py` reads the shot order from `<workspace>/storyboard.json`.
 * A directory without that file is not a workspace, so the shell lists only
 * the ones a re-render can actually use.
 */
export interface CapsuleWorkspaceInfo {
  /** Absolute path of the workspace directory. */
  path: string;
  /** Directory name, e.g. `run_20260101_120000`. */
  name: string;
  /** Whether the workspace already holds a rendered final video. */
  hasVideo: boolean;
  /** When the workspace was last written, in epoch milliseconds. */
  modifiedAt: number;
}

/**
 * One scene of a Capsule Cinema storyboard.
 *
 * The studio keeps the canonical shot list in `<workspace>/storyboard.json`.
 * The renderer cannot read files, so the shell reports the shots — this is
 * what lets the user review the plan before anything is paid for.
 */
export interface CapsuleSceneInfo {
  /**
   * The id the studio's `repair_scene` expects.
   *
   * A scene that carries an `index` is addressed by it, and one without is
   * addressed by its 1-based position. The id shown in the UI has to be the
   * one the studio accepts, so the rule is applied when the file is read.
   */
  sceneId: number;
  /** What the scene shows, in the studio's own words. */
  description: string;
  /** Planned length of the scene, in seconds. */
  duration: number;
  /** The image prompt the studio would send to the model. */
  imagePrompt: string;
  /** The video prompt the studio would send to the model. */
  videoPrompt: string;
  /** Whether the studio already generated a still for this scene. */
  hasImage: boolean;
  /** Whether the studio already generated a clip for this scene. */
  hasVideo: boolean;
}

/** The shot list of one workspace. */
export interface CapsuleStoryboardInfo {
  /** The shots, in the order the studio will render them. */
  scenes: CapsuleSceneInfo[];
  /** How many shots the storyboard holds in total. */
  total: number;
}

/**
 * One media file of a single scene.
 *
 * A "try this shot" run makes the studio write a still and a clip into the
 * workspace. The renderer cannot look at the filesystem, so the shell
 * reports what the file is and hands over a URL it can load.
 */
export interface CapsuleSceneMediaInfo {
  /** File name, e.g. `scene_01_v2.png`. */
  filename: string;
  /** Whether the file is a still or a clip. */
  kind: "image" | "video";
  /** File size in bytes. */
  size: number;
  /** When the file was last written, in epoch milliseconds. */
  modifiedAt: number;
  /** A URL the renderer can load the file from. */
  playbackUrl: string;
}

/**
 * One shot of a Capsule Cinema workspace that can be regenerated.
 *
 * The studio's `repair_scene` tool rewrites a single shot of a run
 * directory, so the page needs the shot list and the prompts the studio
 * would reuse for the shot it picked.
 */
export interface CapsuleShotInfo {
  /** The shot id the studio's `repair_scene` expects. */
  id: number;
  /** The shot's description, when the storyboard carries one. */
  label: string;
  /** Whether the shot already points at a clip that is on disk. */
  hasVideo: boolean;
  /** The image prompt the studio would reuse for this shot. */
  imagePrompt: string;
  /** The video prompt the studio would reuse for this shot. */
  videoPrompt: string;
}

/** Frozen T-008 v1 error codes (see docs/todo.md T-008 §0). */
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

export interface DramaError {
  code: DramaErrorCode;
  message: string;
  retryable: boolean;
  trace_id: string;
}

/** Every dramaV1 call resolves to the payload or a uniform error envelope. */
export type DramaResponse<T> = T | { error: DramaError };

export function isDramaError<T>(
  value: DramaResponse<T>,
): value is { error: DramaError } {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof (value as { error?: unknown }).error === "object"
  );
}

export type DramaKind = "episode" | "standalone";
export type DramaAspectRatio = "9:16" | "16:9" | "1:1";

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

export type DramaReviewStage = "business" | "script" | "sample" | "release";
export type DramaReviewDecision = "approved" | "rejected" | "changes_requested";
export type DramaJobStatus =
  | "queued"
  | "rendering"
  | "paused"
  | "reconciling"
  | "rendered"
  | "cancelled"
  | "failed";

export type DramaCapabilityMode = "live" | "mock" | "unavailable";
export type DramaPurpose = "sample" | "production";

export interface DramaCharacter {
  id: string;
  name: string;
  voice_id: string;
  /** Optional A2 editor fields (additive to the frozen sample). */
  reference_image?: string;
  costume?: string;
  locked?: {
    reference_image?: boolean;
    costume?: boolean;
    voice_id?: boolean;
  };
}

export interface DramaDialogueLine {
  character_id: string;
  text: string;
}

export interface DramaScene {
  id: string;
  duration_sec: number;
  location: string;
  dialogue: DramaDialogueLine[];
  /** Optional A2 storyboard fields (additive to the frozen sample). */
  action?: string;
  camera?: string;
  subtitle?: string;
  /** R2: policy fact ids backing this scene, returned by generateStory. */
  fact_ids?: string[];
}

export interface DramaPolicyFact {
  id: string;
  assertion: string;
  source_url?: string;
  source_fingerprint?: string;
  /** R2/A6: policy version the source belongs to. */
  source_version?: string;
  quote: string;
  scope: string;
  effective_date: string;
  status: "unverified" | "verified" | "rejected";
  verified_by?: string;
  verified_at?: string;
}

export interface DramaOutline {
  source_question: string;
  logline: string;
  beats: string[];
}

export interface DramaReviewRecord {
  id: string;
  stage: DramaReviewStage;
  decision: DramaReviewDecision;
  revision: number;
  round: number;
  comment: string;
  signed_by: string;
  signed_at: string;
  /** Set when a later revision makes this sign-off obsolete. */
  stale?: boolean;
  scene_ids?: string[];
  /** R2/A4: sample version and rendered output the sign-off is bound to. */
  sample_version?: number;
  sample_job_id?: string;
  sample_output_id?: string;
  /** R2/A4: production output bound to a release sign-off. */
  output_id?: string;
}

export interface DramaChecklistItem {
  key: string;
  label: string;
  value: string;
  confirmed_by: string;
  confirmed_at: string;
  not_applicable?: boolean;
}

export interface DramaPackaging {
  opening: string;
  ending: string;
  watermark: string;
  subtitle_font: string;
}

export interface DramaRender {
  provider: string;
  job_id: string | null;
  attempt: number;
  status?: DramaJobStatus;
  progress?: number;
  output_id?: string | null;
  failed_scene_ids?: string[];
  mode?: DramaCapabilityMode;
}

export interface DramaCost {
  currency: string;
  /** null means unknown — never treat it as free. */
  quoted: number | null;
  actual: number | null;
}

export interface DramaCapabilities {
  mode: DramaCapabilityMode;
  /** Stable non-credential account identifier; empty when unauthenticated. */
  account_scope: string;
  story: boolean;
  video: boolean;
  tts: boolean;
  compose: boolean;
  probe: boolean;
}

export interface DramaGenerateStoryInput {
  project: DramaProject;
  question: string;
}

export interface DramaGenerateStoryResult {
  revision: number;
  outline: DramaOutline;
  scenes: DramaScene[];
}

export type DramaStoryValidationResult = "valid" | "invalid";

/** R2/A6: provenance recorded for every generated policy script. */
export interface DramaStoryGeneration {
  mode: DramaCapabilityMode;
  generated_at: string;
  source_url?: string;
  source_fingerprint?: string;
  source_version: string;
  validation_result: DramaStoryValidationResult;
  validation_reason?: string;
}

/** R2/A4: rendered sample binding for the current script revision. */
export interface DramaSampleRecord {
  job_id: string;
  revision: number;
  sample_version: number;
  output_id: string;
  produced_at: string;
}

/** R2/A7: auditable job/output history for preview and failure states. */
export interface DramaOutputRecord {
  job_id: string;
  output_id: string | null;
  revision: number;
  purpose: DramaPurpose;
  sample_version?: number;
  status: DramaJobStatus;
  created_at: string;
  updated_at?: string;
  failed_scene_ids?: string[];
  error?: string;
}

/** R2/A4: traceable delivery credential back to sample, reviews and version. */
export interface DramaDeliveryReceipt {
  manifest_id: string;
  files: string[];
  job_id: string;
  output_id: string;
  revision: number;
  sample_job_id: string;
  sample_version: number;
  sample_output_id: string;
  review_record_ids: string[];
  delivered_at: string;
  receipt_hash: string;
}

export interface DramaPreviewKey {
  job_id: string;
  revision: number;
}

export interface DramaPreview {
  playback_url: string;
  output_id: string;
}

export interface DramaDeliverKey {
  job_id: string;
  revision: number;
}

export interface DramaDeliverResult {
  manifest_id: string;
  files: string[];
}

export interface DramaProject {
  project_id: string;
  series_id: string;
  episode_id: string;
  kind: DramaKind;
  title: string;
  aspect_ratio: DramaAspectRatio;
  duration_sec: number;
  characters: DramaCharacter[];
  scenes: DramaScene[];
  status: DramaStatus;
  render: DramaRender;
  cost: DramaCost;
  revision: number;
  width: number;
  height: number;
  fps: number;
  /** Optional local workflow fields (additive; B ignores unknown keys). */
  policy_facts?: DramaPolicyFact[];
  outline?: DramaOutline;
  reviews?: DramaReviewRecord[];
  confirmed_checklist?: DramaChecklistItem[];
  rework_scene_ids?: string[];
  packaging?: DramaPackaging;
  /** R2: sample or production submission purpose. */
  purpose?: DramaPurpose;
  /** R2/A4: sample generation version and rendered sample binding. */
  sample_version?: number;
  last_sample?: DramaSampleRecord;
  /** R2/A4: approved sample linked by a production submission. */
  sample_job_id?: string;
  sample_revision?: number;
  sample_output_id?: string;
  /** R2/A6: generated story provenance. */
  story_generation?: DramaStoryGeneration;
  /** R2/A7: job/output audit records. */
  outputs?: DramaOutputRecord[];
  /** R2/A4: final delivery credential. */
  delivery_receipt?: DramaDeliveryReceipt;
}

export interface DramaJob {
  job_id: string;
  status: DramaJobStatus;
  revision: number;
  progress: number;
  output_id: string | null;
  /** R2: live/mock capability mode and failed scene ids. */
  mode?: DramaCapabilityMode;
  failed_scene_ids?: string[];
  purpose?: DramaPurpose;
  sample_version?: number;
}

export interface DramaLoadKey {
  project_id: string;
  episode_id: string;
}

export interface DramaJobKey {
  job_id: string;
}

/** Frozen v1 desktop bridge name: window.octopDesktop.dramaV1. */
export interface DramaV1Bridge {
  save(project: DramaProject): Promise<DramaResponse<DramaProject>>;
  load(key: DramaLoadKey): Promise<DramaResponse<DramaProject>>;
  submit(project: DramaProject): Promise<DramaResponse<DramaJob>>;
  getJob(key: DramaJobKey): Promise<DramaResponse<DramaJob>>;
  cancel(key: DramaJobKey): Promise<DramaResponse<DramaJob>>;
  /** R2 contract additions (optional for older shells; mock implements all). */
  capabilities?(): Promise<DramaResponse<DramaCapabilities>>;
  generateStory?(
    input: DramaGenerateStoryInput,
  ): Promise<DramaResponse<DramaGenerateStoryResult>>;
  pause?(key: DramaJobKey): Promise<DramaResponse<DramaJob>>;
  resume?(key: DramaJobKey): Promise<DramaResponse<DramaJob>>;
  preview?(key: DramaPreviewKey): Promise<DramaResponse<DramaPreview>>;
  deliver?(key: DramaDeliverKey): Promise<DramaResponse<DramaDeliverResult>>;
}

export interface OctopDesktopBridge {
  session?: DesktopSessionBridge;
  /** T-008 micro-drama production bridge, provided by the desktop shell. */
  dramaV1?: DramaV1Bridge;
  externalApps?: ExternalAppsBridge;
  /**
   * The Capsule Cinema workspaces on this machine that can be re-rendered.
   *
   * Absent on a shell from before this channel existed — the page then falls
   * back to typing a path.
   */
  capsuleWorkspaces?: {
    list(appId: string): Promise<CapsuleWorkspaceInfo[]>;
    /**
     * Whether a directory is a workspace the studio can re-render.
     *
     * A handoff may report a directory that holds no storyboard; the shell
     * checks, so the page can tell a real workspace from a bare folder.
     */
    check(appId: string, workspaceDir: string): Promise<boolean>;
    /**
     * The shot list of a workspace.
     *
     * A handoff produces a storyboard but no visible plan; this is how the
     * page shows the shots before the user spends anything on a render.
     *
     * Absent on a shell from before this channel existed — the page then
     * keeps showing the workspace path only.
     */
    readStoryboard?(
      appId: string,
      workspaceDir: string,
    ): Promise<CapsuleStoryboardInfo | null>;
    /**
     * One scene's media file.
     *
     * The shell resolves the file inside the studio's output tree and hands
     * over a URL the page can load — the page never sees a path.
     */
    readSceneMedia?(
      appId: string,
      workspaceDir: string,
      path: string,
    ): Promise<CapsuleSceneMediaInfo | null>;
    /**
     * The shots of a workspace.
     *
     * The studio regenerates one shot at a time, so the page needs the shot
     * list before it can offer to repair one.
     */
    shots?(appId: string, workspaceDir: string): Promise<CapsuleShotInfo[]>;
  };
  rerenderResult?: {
    checkWorkspace?(
      appId: string,
      workspaceDir: string,
    ): Promise<
      | "ready"
      | "missingWorkspace"
      | "planningOnly"
      | "missingStoryboard"
      | "missingClips"
    >;
    resolve(
      appId: string,
      workspaceDir: string,
      outputPath: string | undefined,
      startedAt: number,
      checks?: {
        baselineFingerprint?: string;
        expectedFingerprint?: string;
        baselineOnly?: boolean;
      },
    ): Promise<{
      path: string;
      filename: string;
      size: number;
      modifiedAt: number;
      fingerprint: string;
      playbackUrl: string;
    } | null>;
    open(
      appId: string,
      workspaceDir: string,
      path: string,
      action: "play" | "reveal",
    ): Promise<boolean>;
  };
  reaVideoResult?: {
    findRemakeWorkspace?(
      appId: string,
      workspaceDir: string,
    ): Promise<{ appId: string; jobId: string; outDir: string } | null>;
    localRemake?(
      appId: string,
      jobId: string,
      outDir: string,
      request: LocalRemakeEditorAction,
      capsuleAppId?: string,
      billing?: CapsuleBillingAck,
    ): Promise<LocalRemakeEditorResult>;
    open(
      appId: string,
      jobId: string,
      outDir: string,
      reportPath: string | undefined,
      action: "report" | "folder",
    ): Promise<{ path: string; filename: string } | boolean | null>;
    remakeProject?(
      appId: string,
      jobId: string,
      outDir: string,
      action: "create" | "open",
      product?: {
        name: string;
        selling_points?: string[];
        images: string[];
      } | null,
    ): Promise<
      | { status: "ready"; directory: string }
      | { status: "capsuleMissing" | "packageMissing" | "failed" }
    >;
  };
  /**
   * Where to dial WebSockets (§5.2). Absent on an older shell, and null when the
   * relay could not bind — both mean "derive the address from the page origin".
   */
  wsEndpoint?(): { baseUrl: string; token: string } | null;
  getPlatformInfo(): Promise<DesktopPlatformInfo>;
  openDirectoryPicker(): Promise<string | null>;
  openFilePicker(): Promise<string | null>;
  onBackendReady(callback: (ready: { ok: boolean }) => void): () => void;
  /**
   * Tell the shell what the page looks like so its native window controls match.
   * macOS and Windows keep native buttons. Linux draws square ones and drives
   * them through ``windowControls``.
   */
  setWindowChrome(theme: DesktopWindowChromeTheme): void;
  /**
   * Linux caption buttons. Absent on a shell from before this handshake.
   * macOS and Windows ignore the calls.
   */
  windowControls?: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    isMaximized(): Promise<boolean>;
    onMaximizedChange(callback: (maximized: boolean) => void): () => void;
  };
  /**
   * Windows caption overlay hides the native menu bar. The page draws the
   * titles and the submenus, then asks the shell to run the chosen command.
   */
  windowsMenu?: {
    model(): Promise<WindowsMenuModel | null>;
    invoke(id: string): Promise<void>;
  };
  /**
   * macOS hides the traffic lights in full screen; the page then stops
   * reserving room for them. Fires only on change.
   */
  onWindowFullscreenChange?(
    callback: (fullscreen: boolean) => void,
  ): () => void;
  clientSettings: {
    get(): Promise<DesktopClientSettings>;
    set(patch: Partial<DesktopClientSettings>): Promise<DesktopClientSettings>;
  };
  /**
   * The output directory of the video tools.
   *
   * Absent on a shell from before this channel existed — the page then falls
   * back to typing a path and lets the shell check it when the job starts.
   */
  outputDirectory?: {
    get(): Promise<DesktopOutputDirectorySettings>;
    set(
      settings: DesktopOutputDirectorySettings,
    ): Promise<DesktopOutputDirectorySettings>;
    validate(path: string): Promise<DesktopOutputDirectoryValidation>;
  };
  /**
   * Write a line into the shell's `desktop.log`.
   *
   * Absent on a shell from before this channel existed. Fire-and-forget: the
   * page must not wait on the write, and a failure must not disturb it.
   */
  log?(level: "info" | "error", message: string): void;
  checkForUpdates(): Promise<DesktopUpdateCheckResult>;
  /**
   * Check for a new Dashboard bundle. Takes no arguments — the shell re-reads
   * the manifest, so the page cannot point the download at another host.
   */
  checkDashboardUpdate(): Promise<DesktopDashboardUpdateResult>;
  /** Start the shell install. Takes no arguments; the page confirms first. */
  installUpdate(): Promise<void>;
}

/* --------------------------------------------------------------------------
 * Capsule conversation v1 bridge (window.octopCapsuleConversation).
 *
 * The desktop build owns its own copy of this contract; the Dashboard
 * declares the shapes locally and never imports across build units. The
 * bridge is optional: older shells and browsers do not expose it, so every
 * call is feature-detected.
 * ------------------------------------------------------------------------- */

export type CapsuleConversationAspectRatio = "9:16" | "16:9";

export type CapsuleConversationShotKind = "video" | "still";

export type CapsuleConversationShot = {
  id: string;
  seconds: number;
  description: string;
  /** Present on real LLM storyboards; video = image-to-video, still = static hold. */
  kind?: CapsuleConversationShotKind;
};

export type CapsuleConversationDraft = {
  revision: number;
  brief: string;
  aspectRatio: CapsuleConversationAspectRatio;
  shots: CapsuleConversationShot[];
  /** "image" = text-to-image prompts; absent means "video" (legacy drafts). */
  mode?: "video" | "image";
};

export type CapsuleConversationRequestV1 =
  | {
      op: "draft";
      brief: string;
      aspectRatio: CapsuleConversationAspectRatio;
    }
  | {
      op: "edit";
      draft: CapsuleConversationDraft;
      expectedRevision: number;
      sceneId: string;
      text: string;
    };

export type CapsuleConversationErrorCode =
  | "INVALID_INPUT"
  | "STALE_REVISION"
  | "SCENE_NOT_FOUND";

export type CapsuleConversationReplyV1 =
  | { ok: true; simulation: true; draft: CapsuleConversationDraft }
  | { ok: false; code: CapsuleConversationErrorCode };

/** The minimal v1 preload bridge registered on the fixed IPC channel. */
export interface CapsuleConversationBridge {
  invoke(
    request: CapsuleConversationRequestV1,
  ): Promise<CapsuleConversationReplyV1>;
}

declare global {
  interface Window {
    octopDesktop?: OctopDesktopBridge;
    /**
     * Versioned OCTOP-APP-1 billing bridge (preload exposes version 1).
     * Absent in a browser and on shells before this bridge existed, so every
     * call is feature-detected.
     */
    octopDesktopBilling?: OctopDesktopBillingBridge;
    /**
     * Capsule conversation v1 bridge (preload exposes `invoke`).
     * Absent in a browser and on older shells: feature-detected.
     */
    octopCapsuleConversation?: CapsuleConversationBridge;
    /**
     * Capsule creation v2 bridge (preload exposes `invoke`). Absent in a
     * browser and on older shells: feature-detected.
     */
    octopCapsuleCreate?: CapsuleCreateBridge;
  }
}

export function isDesktopShell(): boolean {
  return (
    typeof window !== "undefined" && typeof window.octopDesktop !== "undefined"
  );
}

/**
 * Electron on Linux. The page draws square caption buttons there; macOS and
 * Windows keep the native ones. A Linux browser has no shell bridge.
 */
export function isLinuxDesktopShell(
  userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent,
): boolean {
  return (
    isDesktopShell() && /Linux/.test(userAgent) && !/Android/.test(userAgent)
  );
}

export function getDesktopBridge(): OctopDesktopBridge | null {
  return isDesktopShell() ? window.octopDesktop! : null;
}

/** The billing bridge when the shell exposes version 1; null otherwise. */
export function getBillingBridge(): OctopDesktopBillingBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.octopDesktopBilling;
  return bridge && bridge.version === 1 ? bridge : null;
}

/**
 * The capsule conversation bridge when the shell exposes v1; null otherwise.
 *
 * The renderer never talks to the fixed IPC channel directly: it only calls
 * this optional preload surface, and the page supplies a dev-only sample
 * when the bridge is missing outside production.
 */
export function getCapsuleConversationBridge(): CapsuleConversationBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.octopCapsuleConversation;
  return bridge && typeof bridge.invoke === "function" ? bridge : null;
}

/* --------------------------------------------------------------------------
 * Capsule creation v2 bridge (window.octopCapsuleCreate).
 *
 * Original-video planning/production bridge exposed by the desktop shell.
 * It is deliberately separate from the v1 simulation bridge and from the
 * reference-video remake flow. The renderer only calls this optional preload
 * surface; the main process owns auth, billing, workspaces and exports.
 * ------------------------------------------------------------------------- */

export type CapsuleCreateSelection = {
  productId: string;
  assetIds: string[];
  mainImageId: string;
};

export type CapsuleCreateJobStatus =
  | "running"
  | "unknown"
  | "completed"
  | "blocked";

export type CapsuleCreateJob = {
  id: string;
  revision: number;
  status: CapsuleCreateJobStatus;
  code?: string;
  /** Renderer-loadable URLs of verified still images (image mode). */
  imageUrls?: string[];
};

export type CapsuleCreateTurn = {
  text: string;
  draft: CapsuleConversationDraft;
  sceneId?: string;
  billing?: BillingCallInfo;
};

export type CapsuleCreateProject = {
  id: string;
  turns: CapsuleCreateTurn[];
  selection?: CapsuleCreateSelection;
  uncertain?: Record<string, unknown> | null;
  jobs: CapsuleCreateJob[];
};

export type CapsuleCreateRequest =
  | { op: "list" }
  | { op: "read"; projectId: string }
  | {
      op: "quote";
      projectId?: string;
      expectedRevision: number;
      text: string;
      aspectRatio: CapsuleConversationAspectRatio;
      selection?: CapsuleCreateSelection;
      sceneId?: string;
      mode?: "video" | "image";
    }
  | {
      op: "confirm";
      projectId: string;
      expectedRevision: number;
      quoteId: string;
      confirmed: true;
    }
  | {
      op: "produce";
      projectId: string;
      expectedRevision: number;
      confirmed: true;
      maxCredits: string;
    }
  | { op: "export"; projectId: string; jobId: string }
  | {
      op: "reconcile";
      projectId: string;
      action: "check" | "abandon";
    };

export interface CapsuleCreateBridge {
  invoke(token: string, request: CapsuleCreateRequest): Promise<unknown>;
}

export function getCapsuleCreateBridge(): CapsuleCreateBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.octopCapsuleCreate;
  return bridge && typeof bridge.invoke === "function" ? bridge : null;
}

export interface LocalRemakeDraft {
  aspect: "9:16" | "16:9" | "1:1";
  resolution: 720 | 1080;
  fit: "crop" | "pad";
  dialogueVolume: number;
  musicVolume: number;
  musicSource: "none" | "original" | "reference" | "local";
  shots: Array<{
    id: number;
    duration: number;
    caption: string;
    video: "none" | "source" | "local";
    dialogue: string;
    dialogueSource: "original" | "reference" | "local" | "none";
    /** Per-shot dialogue loudness, 0–1. Missing values inherit dialogueVolume. */
    dialogueVolume?: number;
    /** Per-shot background source. Missing values inherit musicSource. */
    musicSource?: "none" | "original" | "reference" | "local";
    /** Per-shot background loudness, 0–1. Missing values inherit musicVolume. */
    musicVolume?: number;
  }>;
}

export interface LocalRemakeOriginalShot {
  id: number;
  /** The subtitle the breakdown produced for this shot. */
  caption: string;
  /** The dialogue the breakdown produced for this shot. */
  dialogue: string;
}

/** A rendered take of the remake. Versions never move backwards. */
export interface LocalRemakeVersion {
  version: number;
  relativePath: string;
  rendered: boolean;
  size: number;
  modifiedAt: number;
}

/**
 * One shot's proposed change.
 *
 * `before` is what the project says now, `after` is what the agent proposes.
 * Only the wording moves: the picture and the audio tracks stay as they are.
 */
export interface LocalRemakeEditChange {
  shotId: number;
  captionBefore: string;
  captionAfter: string;
  dialogueBefore: string;
  dialogueAfter: string;
  rationale: string;
}

/** The result of planning an edit from a natural-language request. */
export interface LocalRemakeEditPlan {
  ok: boolean;
  changes: LocalRemakeEditChange[];
  issues: string[];
  source: "model" | "rules";
}

export type LocalRemakeEditorAction =
  | { action: "load" | "open" }
  | { action: "save" | "render"; draft: LocalRemakeDraft }
  | { action: "pick"; kind: "video" | "voice"; shotId: number }
  | { action: "pick"; kind: "music" }
  /**
   * Put the product photo in place of a shot's picture.
   *
   * The image is one of the product photos the project was built around.
   */
  | { action: "applyProduct"; shotId: number; image: string }
  /**
   * Put the product photo in every shot the breakdown says shows a product.
   *
   * The image is one of the product photos the project was built around, and
   * the shots are the ones the project names.
   */
  | { action: "applyProductAll"; image: string }
  /** Plan an edit from a natural-language request. Read-only. */
  | { action: "plan"; intent: string; token?: string }
  /** Apply planned changes and render them as a new version. */
  | { action: "applyAndRender"; draft: LocalRemakeDraft; version?: number };

/**
 * The product a commerce remake is built around.
 *
 * `shots` lists the shots whose picture is already one of the product photos.
 */
export interface LocalRemakeProductState {
  name: string;
  sellingPoints: string[];
  /** Absolute paths of the product photos on this machine. */
  images: string[];
  /** The shots that already use a product photo. */
  shots: number[];
  /**
   * The shots the breakdown says show a product, so a product photo could
   * replace what the reference video showed there.
   */
  suggestedShots: number[];
}

export interface LocalRemakeEditorState {
  draft: LocalRemakeDraft;
  sourceAvailable: boolean;
  videoIds: number[];
  voiceIds: number[];
  hasMusic: boolean;
  hasReferenceDialogue: boolean;
  hasReferenceMusic: boolean;
  /** The wording the breakdown produced, for change cards to compare against. */
  originalShots?: LocalRemakeOriginalShot[];
  /** The renders this project has produced so far. */
  versions?: LocalRemakeVersion[];
  /** The product this remake is built around, when it was made for one. */
  product?: LocalRemakeProductState;
  preview?: {
    playbackUrl: string;
    filename: string;
    /** The version this preview belongs to, when the render was versioned. */
    version?: number;
  };
}

export type LocalRemakeEditorResult =
  | {
      status: "ready";
      state: LocalRemakeEditorState;
      picked?: true;
      plan?: LocalRemakeEditPlan;
      /** Billing outcome of the planner call, independent from the plan. */
      planBilling?: BillingCallInfo;
    }
  | {
      status:
        | "missingProject"
        | "invalidDraft"
        | "missingMedia"
        | "missingRuntime"
        | "busy"
        | "failed";
      /**
       * Diagnostic detail for a failure.
       *
       * A runtime problem is only actionable when the user knows *which* tool
       * was missing and *where* the shell looked — "FFmpeg 不可用" alone reads
       * as "this machine has no FFmpeg", even when the shell simply looked in
       * the wrong place.
       */
      detail?: string;
    };

/* --------------------------------------------------------------------------
 * OCTOP-APP-1 billing types exposed to the renderer.
 *
 * These mirror the shared contract in desktop/src/shared/billing-contract.ts
 * in the dashboard bridge shape. The renderer never sees the app ticket, the
 * relay URL or any upstream credential: it submits its own JWT to the main
 * process and renders the structured answer.
 * ------------------------------------------------------------------------- */

/** Budget acknowledgement fields a user confirms before a paid model call. */
export interface CapsuleBillingAck {
  taskId: string;
  callId: string;
  quoteId: string;
  pricingVersion: number;
  ackQuota: number;
}

/** Structured failure shared by every billing IPC method. */
export interface BillingFailure {
  ok: false;
  code: string;
  status: number | null;
  message: string;
  retryable: boolean;
  /** Present on completion failures when the call may have reached billing. */
  billingUncertain?: boolean;
  taskId?: string;
  callId?: string;
  budget?: Record<string, unknown>;
  local?: BillingPendingCall | null;
}

export type BillingResponse<T extends object> =
  | ({ ok: true } & T)
  | BillingFailure;

/** Read-only budget quote (POST /api/credits/budget/quote). */
export interface BillingBudgetQuote {
  control: string;
  status: string;
  quoteId: string;
  model: string;
  effectiveMaxTokens: number | null;
  pricingVersion: number | null;
  quotaPerCredit: number | null;
  estimatedQuota: number | null;
  estimatedCredits: string | null;
  availableQuota: number | null;
  availableCredits: string | null;
  walletCredits: string | null;
  appLimitRemainingCredits: string | null;
  heldCredits: string | null;
  shortfallQuota: number | null;
  shortfallCredits: string | null;
  shortfallScope: string | null;
  sufficient: boolean;
  asOf: string | null;
  submittable: boolean;
}

/** Paired metadata attached to business results for the UI billing row. */
export interface BillingCallInfo {
  taskId: string | null;
  callId: string | null;
  status: string;
  code?: string;
  message?: string;
  quote?: BillingBudgetQuote | null;
  netCredits?: string | null;
  finishReason?: string | null;
  truncated?: boolean;
  billingUncertain?: boolean;
}

/** Wallet and application credit snapshot (GET /api/credits/balance). */
export interface BillingCreditsBalance {
  checkId: string;
  reason: string;
  mode: string;
  status: string;
  walletCredits: string | null;
  appLimitRemaining: string | null;
  availableCredits: string | null;
  gatewayAvailableCredits: string | null;
  heldCredits: string | null;
  shadowAvailableCredits: string | null;
  asOf: string | null;
}

/** Minimal pending tuple persisted by main (no prompt, path, token or key). */
export interface BillingPendingCall {
  userId: string | null;
  appId: string;
  taskId: string;
  callId: string;
  startedAt: number;
  lastStatus: string;
}

export interface BillingBalanceResult {
  balance: BillingCreditsBalance;
  capabilities: string[];
  /** Reconcile-only pending tuples restored after a restart or left unresolved. */
  pending: BillingPendingCall[];
}

/** One entry of the usage page (GET /api/credits/usage). */
export interface BillingUsageItem {
  appId: string;
  taskId: string;
  callId: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  netCredits: string | null;
  status: string;
  budgetState: string | null;
  reservedCredits: string | null;
  createdAt: string;
}

export interface BillingUsagePage {
  items: BillingUsageItem[];
  nextCursor: string | null;
}

/** Read-only call lookup (GET /api/credits/calls/{call_id}). */
export interface BillingCallRecord {
  taskId: string;
  callId: string;
  status: string;
  netCredits: string | null;
}

export interface BillingCallStatusResult {
  call: BillingCallRecord;
  local: BillingPendingCall | null;
}

export interface BillingCompleteRequest {
  taskId: string;
  callId: string;
  model?: string;
  messages: Array<{
    role: "system" | "developer" | "user" | "assistant";
    content: unknown;
  }>;
  maxTokens?: number;
  stream?: boolean;
  reasoningEffort?: string;
  budget?: { quoteId: string; pricingVersion: number; ackQuota: number };
  /** Abort an in-flight completion with this callId (same channel, no charge). */
  cancel?: boolean;
}

export interface BillingCompleteResult {
  outcome:
    | {
        kind: "result";
        taskId: string;
        callId: string;
        content: string;
        thinking: string;
        finishReason: string | null;
        billingStatus: string;
        usage: Record<string, unknown> | null;
      }
    | { kind: "status"; taskId: string; callId: string; billingStatus: string }
    | {
        kind: "unknown";
        taskId: string;
        callId: string;
        reason: "stream_eof" | "network" | "timeout" | "aborted";
        billingStatus: string | null;
      };
}

/** The versioned billing bridge exposed as window.octopDesktopBilling. */
export interface OctopDesktopBillingBridge {
  version: 1;
  getLlmConfig(token: string): Promise<
    BillingResponse<{
      config: unknown;
      capabilities: string[];
      reserveCapable: boolean;
    }>
  >;
  getBalance(token: string): Promise<BillingResponse<BillingBalanceResult>>;
  quote(
    token: string,
    request: {
      taskId?: string;
      callId?: string;
      model?: string;
      maxTokens?: number;
      messages: Array<{
        role: "system" | "developer" | "user" | "assistant";
        content: unknown;
      }>;
    },
  ): Promise<
    BillingResponse<{
      quote: BillingBudgetQuote;
      taskId: string;
      callId: string;
      model: string;
    }>
  >;
  complete(
    token: string,
    request: BillingCompleteRequest,
  ): Promise<BillingResponse<BillingCompleteResult>>;
  getCallStatus(
    token: string,
    callId: string,
  ): Promise<BillingResponse<BillingCallStatusResult>>;
  listUsage(
    token: string,
    request?: { cursor?: string; limit?: number },
  ): Promise<BillingResponse<BillingUsagePage>>;
  reportActivity(
    token: string,
    event: {
      eventId: string;
      eventType: string;
      taskId?: string;
      occurredAt?: string;
    },
  ): Promise<BillingResponse<{ accepted: true }>>;
}

/**
 * Turn a payment_required billing record into the acknowledgement the main
 * process expects. Returns null unless the quote is submittable, so a card
 * can never confirm an incomplete or insufficient quote.
 */
export function billingAckFromInfo(
  billing: BillingCallInfo | null | undefined,
): CapsuleBillingAck | null {
  const quote = billing?.quote;
  if (!billing?.taskId || !billing.callId) return null;
  if (!quote || !quote.submittable) return null;
  if (
    quote.estimatedQuota === null ||
    quote.pricingVersion === null ||
    !quote.quoteId
  )
    return null;
  return {
    taskId: billing.taskId,
    callId: billing.callId,
    quoteId: quote.quoteId,
    pricingVersion: quote.pricingVersion,
    ackQuota: quote.estimatedQuota,
  };
}
