/**
 * Shared IPC contract between main and preload. The renderer only ever sees the
 * typed ``window.octopDesktop`` bridge; raw ``ipcRenderer`` is never exposed.
 */
import type { BillingCallInfo, TaskBudgetAck } from "./billing-contract";

export type { BillingCallInfo };

/** Budget acknowledgement fields a user confirms before a paid model call. */
export interface CapsuleBillingAck {
  taskId: string;
  callId: string;
  quoteId: string;
  pricingVersion: number;
  ackQuota: number;
}

export interface ClientSettings {
  /** Launch at login / open at login. */
  launchAtLogin: boolean;
  /** Close-window behaviour: quit vs. keep in tray. */
  closeBehavior: "quit" | "tray";
  /**
   * Device light/dark preference shared with the Dashboard (`system` follows
   * the OS). The Early Window paints from this; the page reports changes back.
   */
  themeBackground: "system" | "light" | "dark";
  /** Whether the shell update check should follow the stable channel only. */
  stableOnly: boolean;
  /**
   * Check for a new Dashboard bundle in the background (§10 of the hot-update
   * doc). Off means the shell never asks the backend, not "ask and ignore".
   */
  dashboardAutoUpdate: boolean;
}

/**
 * How the output directory is reported back to the renderer.
 *
 * The codes are stable: the page branches on them instead of matching the
 * message text, which is localized on the shell side.
 */
export type OutputDirectoryCode =
  | "OK"
  | "EMPTY"
  | "NOT_ABSOLUTE"
  | "NOT_FOUND"
  | "NOT_A_DIRECTORY"
  | "NOT_WRITABLE";

/** The outcome of checking one output directory. */
export interface OutputDirectoryValidation {
  /** Whether the directory can be used as the output root. */
  ok: boolean;
  /** Machine-readable reason; `"OK"` when {@link ok}. */
  code: OutputDirectoryCode;
  /** Human-readable detail for the UI. */
  message: string;
  /** The absolute path that was checked. */
  path: string;
}

/**
 * The user's output directory for the video tools.
 *
 * Empty means "not configured": the video tools then fall back to their own
 * default and the UI asks the user to pick a directory.
 */
export interface OutputDirectorySettings {
  /** Absolute directory the video tools write into. */
  outputRoot: string;
}

/**
 * IPC contract version the Dashboard bundle may rely on (§7 of
 * `docs/desktop-dashboard-hot-update.md`).
 *
 * A hot-updated front-end can call a channel this shell does not have yet; the
 * call then never resolves and nothing is logged anywhere. Every bundle carries
 * `build-info.json` with the contract it was built against, the update manifest
 * declares the `minContract`/`maxContract` it accepts, and both sides refuse to
 * meet in the middle. Bump this only when an IPC channel is added or its
 * semantics change — a pure internal refactor must not move it.
 */
export const SHELL_CONTRACT_VERSION = 6;

export interface PlatformInfo {
  platform: "darwin" | "win32" | "linux";
  arch: string;
  isDesktop: true;
}

export interface UpdateCheckResult {
  status: "update-available" | "up-to-date" | "error";
  currentVersion: string;
  latestVersion: string | null;
  error: string | null;
}

/** Outcome of one Dashboard bundle check (§8). */
export interface DashboardUpdateResult {
  /**
   * `updated` — a new bundle was verified and activated (takes effect on the
   * next start); `up-to-date` — nothing newer; `contract-mismatch` — the
   * published bundle needs a newer client; `suspended` — too many failures in a
   * row, the user has to ask again; `failed` — this attempt did not land.
   */
  status: "updated" | "up-to-date" | "contract-mismatch" | "suspended" | "failed";
  /** Version that is now activated, when `status` is `updated`. */
  version: string | null;
  /** Version the previous start used. */
  current: string | null;
  /** Detail line for the settings page; empty when there is nothing to say. */
  detail: string;
}

/** A JWT minted by the shell from the stored device credential. */
export interface IssuedSession {
  access_token: string;
  expires_in: number;
}

/**
 * Loopback WebSocket relay (§5.2). A custom scheme cannot carry a handshake,
 * so the page dials this instead of ``octop://app/api/…``.
 */
export interface WsRelayEndpoint {
  /** ``ws://127.0.0.1:<port>/<token>`` — append ``/api/…`` to it. */
  baseUrl: string;
  /** Random per-launch path segment; the relay refuses every other path. */
  token: string;
}

/** Theme for the *native* window controls (traffic lights / caption buttons). */
export interface WindowChromeTheme {
  /** Resolved mode the page is showing. */
  mode: "light" | "dark";
  /** The user's preference; kept so "system" keeps following the OS. */
  scheme?: "system" | "light" | "dark";
}

/** Status shared by the video environment page and the wizard panel. */
export interface VideoEnvironmentStatus {
  state: "unknown" | "checking" | "installing" | "needs_setup" | "verifying" | "ready" | "failed";
  stage: "components" | "browser" | "render_test" | null;
  progress: number | null;
  errorCode?: string;
  checkedAt?: number;
  requiresInstall?: boolean;
  outputBatchSupported?: boolean;
}

/** Immutable bridge metadata the page reads synchronously at boot. */
export interface VideoBridgeInfo {
  version: 1;
  environmentVersion: 1;
  outputBatchVersion: 1;
  minimalMode: boolean;
  environmentInstallerURL: string;
}

/**
 * How an external application is reached.
 *
 * - `cli` — a local executable/command that is started on demand.
 * - `mcp` — a local MCP server over stdio; tools are listed and called.
 */
export type ExternalAppKind = "cli" | "mcp";

/**
 * A configured external application entry.
 *
 * `path` is the root directory of the application (the folder that holds its
 * launcher or MCP server script). It is never hardcoded: the entry only
 * exists once the user picks a directory, and the shell validates it on
 * every use.
 */
/**
 * The local-first product library bridge.
 *
 * The page calls one action at a time and passes its bearer token with every
 * call; the shell resolves the owner from the token so two accounts on one
 * machine never share a library directory.
 */
export interface LibraryBridge {
  /** Bridge contract version, read synchronously at boot. */
  version: 1;
  /**
   * Batch (multi-target) local rendering is available. The page refuses to
   * ask for targets when this is not 1, so an older shell simply renders the
   * single-target variant.
   */
  renderTargetsVersion: 1;
  /** Invoke one library action. Rejects with an error carrying the code. */
  request(
    action: string,
    token: string,
    payload?: Record<string, unknown>,
  ): Promise<unknown>;
}

/**
 * The `dramaV1` desktop bridge for the政务 AI micro-drama (T-008, B group).
 *
 * A owns the page-side definition (`dashboard/src/utils/desktopBridge.ts`) and
 * simulates this bridge; B implements it in the shell. Each method resolves to
 * a `DramaResponse<T>` envelope (success payload OR `{error:{code,message,
 * retryable,trace_id}}`). No token is passed — the shell resolves the account
 * from its own device session. R2 adds capabilities/generateStory/pause/resume/
 * preview/deliver while keeping the original five methods compatible.
 */
export interface DramaBridge {
  capabilities(): Promise<unknown>;
  generateStory(key: { project: unknown; question: string }): Promise<unknown>;
  save(project: unknown): Promise<unknown>;
  load(key: { project_id: string; episode_id: string }): Promise<unknown>;
  submit(project: unknown): Promise<unknown>;
  getJob(key: { job_id: string }): Promise<unknown>;
  cancel(key: { job_id: string }): Promise<unknown>;
  pause(key: { job_id: string }): Promise<unknown>;
  resume(key: { job_id: string }): Promise<unknown>;
  preview(key: { job_id: string; revision: number }): Promise<unknown>;
  deliver(key: { job_id: string; revision: number }): Promise<unknown>;
}

export interface ExternalAppConfig {
  /** Stable id, generated by the shell when the entry is created. */
  id: string;
  /** Display name shown in the sidebar. */
  name: string;
  kind: ExternalAppKind;
  /** Absolute path to the application directory. */
  path: string;
  /**
   * Command used to launch the app (CLI mode) or the MCP server (MCP mode).
   *
   * Absolute paths are used as-is; a bare name is resolved from `path` first
   * and then from `PATH`. Relative commands are resolved against `path`.
   */
  command: string;
  /** Arguments passed to {@link command}. */
  args: string[];
  /** Optional working directory; defaults to {@link path}. */
  cwd?: string | null;
  /** Free-form note shown next to the entry. */
  description?: string | null;
  /** When false the entry is hidden from the sidebar but keeps its config. */
  enabled: boolean;
  /**
   * MCP transport, when the entry was created from a manifest.
   * Legacy entries omit it and continue to use stdio.
   */
  transport?: "stdio" | "streamable_http";
  /** Remote MCP URL, present only for `streamable_http` entries. */
  remoteUrl?: string;
  /** Remote MCP headers (values may carry `${ENV_VAR}` placeholders). */
  remoteHeaders?: Record<string, string>;
}

/** Result of validating one configured path/command pair. */
export interface ExternalAppValidation {
  /** Stable id of the checked entry, or an empty string for an ad-hoc path. */
  id: string;
  ok: boolean;
  /** Machine-readable reason; empty when {@link ok}. */
  code: ExternalAppErrorCode | "";
  /** Human-readable detail for the UI. */
  message: string;
  /** Resolved absolute path that was checked. */
  resolvedPath: string;
  /** True when the entry looks runnable (CLI) or speaks MCP (MCP). */
  ready: boolean;
}

/**
 * A known application the shell can configure on this machine.
 *
 * The renderer cannot look at the filesystem, so it asks the shell where the
 * application lives instead of naming a directory itself.
 */
export interface ExternalAppPresetInfo {
  /** Stable id used as the external-application entry id. */
  id: string;
  /** Display name. */
  name: string;
  /**
   * Where the application was found.
   *
   * Empty when the shell could not find it on this machine.
   */
  path: string;
  /** The absolute interpreter that runs the server script. */
  command: string;
  /** The server script, relative to {@link path}. */
  script: string;
  /** What the application does. */
  description: string;
  /** False when the application is not installed here. */
  available: boolean;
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

/** Error codes shared by the sidebar and the shell. */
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
  | "MANIFEST_INVALID"
  | "MANIFEST_VERSION_UNSUPPORTED"
  | "MANIFEST_NOT_FOUND"
  | "TRANSPORT_UNSUPPORTED"
  | "MCP_HTTP_FAILED"
  | "MCP_HTTP_FORBIDDEN"
  | "INTERNAL";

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
  /** Tool names, truncated to the first 50. */
  tools: string[];
  protocolVersion: string;
}

/** A tool exposed by an MCP-backed external application. */
export interface ExternalAppTool {
  name: string;
  description?: string | null;
  /** JSON Schema of the tool arguments, when the server declares one. */
  inputSchema?: Record<string, unknown> | null;
}

/** A component version pinned by Octop's portable component manifest. */
export interface ManagedComponentManifest {
  /** Stable component key, used under the application data directory. */
  id: string;
  /** Immutable component version directory name. */
  version: string;
  /** Source repository, for example owner/repository. */
  repository: string;
  /** Source revision, release tag, or immutable artifact URL. */
  source: string;
  /** Entry path relative to the component version directory. */
  entry: string;
  /** Runtime executable path relative to the Octop application data directory. */
  runtime: {
    kind: "python" | "node" | "executable";
    executable: string;
  };
  /** Working directory relative to the component version directory. */
  workingDirectory: string;
  /** Data directory relative to the Octop application data directory. */
  dataDirectory: string;
  /** Cache directory relative to the Octop application data directory. */
  cacheDirectory: string;
}

/** Absolute paths derived from a managed component manifest. */
export interface ResolvedManagedComponent {
  manifest: ManagedComponentManifest;
  componentDirectory: string;
  entryPath: string;
  runtimePath: string;
  workingDirectoryPath: string;
  dataDirectoryPath: string;
  cacheDirectoryPath: string;
}

export type ManagedComponentState = "ready" | "missing" | "invalid" | "unregistered";

/** Renderer-safe status for a manifest-backed component. */
export interface ManagedComponentInfo {
  id: string;
  version: string;
  state: ManagedComponentState;
  message: string;
  entryId: string | null;
  missingPaths: string[];
  /**
   * The version the shell requires (the manifest's version lock).
   *
   * `version` is what is actually on disk, and the two disagree whenever the
   * distributed component was never upgraded — the case behind "the install
   * button does nothing": the component on disk is old enough that it never
   * had the tool the page calls. The page needs both to say which one it is
   * running and to offer an upgrade.
   */
  expectedVersion?: string;
  /**
   * True when the shell resolves a developer source checkout instead of the
   * downloaded component. Its "version" is a UI label, not a revision, so a
   * version-lock comparison would be meaningless.
   */
  developerOverride?: boolean;
}

/**
 * The installation state of one managed video component.
 *
 * The components are fetched on demand rather than shipped in the package, so
 * the UI has to show what is happening: absent, downloading, done, or failed.
 */
export interface ManagedComponentInstallState {
  id: string;
  /** `ready` | `missing` | `installing` | `failed`. */
  state: "ready" | "missing" | "installing" | "failed";
  /** 0..1 across the whole component, or null when nothing is known. */
  progress: number | null;
  /** The part currently being fetched. */
  partId: string | null;
  /** Machine-readable failure reason, for the error code mapping. */
  errorCode: string | null;
  /** Human-readable detail; safe to show. */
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
  /** Human-readable detail; safe to show. */
  message?: string;
}

/**
 * Declarative extension manifest — the application describes itself.
 *
 * This is the canonical declaration from `octop-extension.json`; the user
 * never edits it and the store never copies it. Only the fields from the
 * agreed protocol are represented here.
 */
export interface ExtensionManifest {
  schemaVersion: 1;
  id: string;
  name: { zh?: string; en?: string };
  description?: { zh?: string; en?: string };
  version?: string;
  icon?: string;
  /** Extension manifests declare `mcp`; inlined legacy configs may be `cli`. */
  kind: ExternalAppKind;
  transport:
    | { type: "stdio"; command: string; args: string[] }
    | {
        type: "streamable_http";
        url: string;
        /** Values may carry `${ENV_VAR}` placeholders resolved at runtime. */
        headers: Record<string, string>;
      };
  workingDirectory: string;
  capabilities: { tools: boolean; resources: boolean; prompts: boolean };
}

/**
 * User-owned instance of an extension.
 *
 * The store persists instances, not manifests: an entry references a manifest
 * id and carries only overrides the user is allowed to set. Identity fields
 * (`id`, `kind`, `transport.type`) are never overridable.
 */
export interface ExtensionInstance {
  /** Instance id (the id the IPC surface addresses). */
  id: string;
  /** Id of the manifest this instance refers to. */
  manifestId: string;
  enabled: boolean;
  /** Whitelisted user overrides. */
  overrides?: {
    path?: string;
    name?: string;
    "transport.url"?: string;
    "transport.headers"?: Record<string, string>;
  };
  /**
   * Legacy flat config inlined as a manifest, for entries written before the
   * split. Present only on migrated entries.
   */
  inlineManifest?: ExtensionManifest;
  /** Transport of the inlined manifest, preserved across reads. */
  inlineTransport?: "stdio" | "streamable_http";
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
  /**
   * Explicit user confirmation of the cumulative task credit budget.
   *
   * Paid tools (Capsule Cinema / rea-video) only receive a loopback model
   * adaptor when this is present; without it their model calls stay disabled.
   */
  taskBudget?: TaskBudgetAck;
}

/** Outcome of invoking an external application. */
export interface ExternalAppInvokeResult {
  ok: boolean;
  code: ExternalAppErrorCode | "";
  message: string;
  /** Process exit code for CLI invocations; null when not applicable. */
  exitCode?: number | null;
  /** Captured stdout (CLI) or textual result (MCP). */
  stdout?: string;
  /** Captured stderr (CLI) or error text (MCP). */
  stderr?: string;
  /** Structured payload returned by an MCP tool. */
  data?: unknown;
}

/** Outcome of clearing the breakdown history rea-video keeps on disk. */
export interface ReaVideoHistoryCleanupResult {
  ok: boolean;
  /** Records that were removed. */
  removed: number;
  /** Records that stayed: the running job and anything unreadable. */
  kept: number;
  /** Human-readable detail for the UI. */
  message: string;
}

/** Snapshot of an external application, including its live validation state. */
export type CapsuleEditAction =
  | { action: "read" }
  | { action: "preview"; revision: string; request_id: string; edit: CapsuleEdit }
  | { action: "status"; job_id: string }
  | { action: "render"; revision: string; request_id: string; preview_ids: string[] }
  | { action: "pickReference" };
export type CapsuleEdit =
  | { kind: "image_region"; shot_id: string; prompt: string; rect: { x: number; y: number; width: number; height: number }; reference_path?: string }
  | { kind: "voice" | "voice_captions"; language: "zh" | "en"; voice_id: string; dialogue: Array<{ id: string; text: string }>; erase_rect?: { x: number; y: number; width: number; height: number }; burned_in?: boolean }
  | { kind: "video"; shot_id: string; mode: "image" | "text"; prompt: string; image_preview_id?: string };
export interface CapsuleEditResult { ok: boolean; status: string; data?: unknown; issues: string[] }
export interface CapsuleAgentPlanResult {
  ok: boolean;
  status: string;
  data?: unknown;
  issues: string[];
  /** Billing outcome of the planner model call, independent from the plan result. */
  billing?: BillingCallInfo;
}

/**
 * One field of a change card.
 *
 * The field names are told apart because they do not end up in the same
 * place: the caption is burned into the picture, the dialogue is the wording
 * of the voice track.
 */
export type CapsuleChangeFieldName = "caption" | "dialogue" | "image_prompt" | "video";

/** One field's before / after pair. */
export interface CapsuleChangeField {
  field: CapsuleChangeFieldName;
  /**
   * What the shot carries now.
   *
   * Always taken from the workspace, never from the model — a model that
   * misremembers the old wording cannot make the card lie about it. Empty for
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

/** The result of planning change cards. */
export interface CapsuleChangeCardsResult {
  ok: boolean;
  /**
   * The outcome.
   *
   * "ready" when cards were produced, "needs_disambiguation" when the
   * request did not say which shot it meant, and a failure code otherwise.
   */
  status: string;
  /** The planned cards, one per shot. */
  cards: CapsuleChangeCard[];
  /** Why the plan is not usable, when it is not. */
  issues: string[];
  /**
   * Whether the plan came from the model or from the local fallback rules.
   *
   * Absent when no plan ran at all — a workspace that could not be read is
   * not the rules' doing.
   */
  source?: "model" | "rules";
  /** Billing outcome of the planner model call, independent from the cards. */
  billing?: BillingCallInfo;
}

/**
 * Which planner wrote a proposal.
 *
 * "model" is the relay-backed planner; "rules" is the local matcher. The
 * user is told which one ran, because a rule-based plan is a guess and a
 * model plan is a reading of what they asked for.
 */
export type CapsulePlanSource = "model" | "rules";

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

export interface ExternalAppEntry extends ExternalAppConfig {
  validation: ExternalAppValidation;
}

export type VideoBridgeAction =
  | "start"
  | "start_variants"
  | "list"
  | "get"
  | "cancel"
  | "retry"
  | "save"
  | "save_batch"
  | "environment_check"
  | "environment_verify"
  | "environment_install"
  | "environment_status";

export const IPC_CHANNELS = {
  getPlatformInfo: "octop:get-platform-info",
  openDirectoryPicker: "octop:open-directory-picker",
  openFilePicker: "octop:open-file-picker",
  onBackendReady: "octop:backend-ready",
  windowChromeTheme: "octop:window-chrome-theme",
  windowChromeFullscreen: "octop:window-chrome-fullscreen",
  clientSettingsGet: "octop:client-settings:get",
  clientSettingsSet: "octop:client-settings:set",
  /** Read the configured video-tools output directory. */
  outputDirectoryGet: "octop:output-directory:get",
  /** Store the configured video-tools output directory. */
  outputDirectorySet: "octop:output-directory:set",
  /** Check a candidate output directory before it is stored. */
  outputDirectoryValidate: "octop:output-directory:validate",
  wsEndpoint: "octop:ws-endpoint",
  /**
   * T-008 政务微短剧 `dramaV1` desktop bridge (B group). The page calls
   * save/load/submit/getJob/cancel/rework/delivery with the bearer token; the
   * shell resolves the account from the token and never trusts a page claim.
   */
  dramaV1Request: "octop:drama-v1:request",
  checkForUpdates: "octop:check-for-updates",
  /** Dashboard bundle (front-end only) update check; no arguments. */
  dashboardUpdateCheck: "octop:dashboard-update:check",
  /**
   * Renderer → shell log line.
   *
   * The renderer cannot write to the shell's log file itself, and its own
   * console output dies with the window. This channel lets the login chain
   * report its steps into the same `desktop.log` the shell writes, so one
   * file tells the whole story of a sign-in.
   *
   * The shell sanitises the message: it is a log line, not a command, and a
   * compromised page must not be able to forge log levels or smuggle newlines.
   */
  logWrite: "octop:log:write",
  /** Page already confirmed. No arguments: the shell re-selects the release. */
  installUpdate: "octop:install-update",
  windowsMenuModel: "octop:windows-menu:model",
  windowsMenuInvoke: "octop:windows-menu:invoke",
  /** Linux square caption buttons. No-op on the other platforms. */
  windowMinimize: "octop:window-minimize",
  windowToggleMaximize: "octop:window-toggle-maximize",
  windowClose: "octop:window-close",
  windowIsMaximized: "octop:window-is-maximized",
  windowMaximized: "octop:window-maximized",
  sessionRegister: "octop:session:register",
  sessionRenew: "octop:session:renew",
  sessionRevoke: "octop:session:revoke",
  /** Desktop WeChat SSO: shell owns the OAuth window, renderer gets a one-time code. */
  ssoRequest: "octop:sso:request",
  devSsoRequest: "octop:dev-sso:request",
  videoBridgeInfo: "octop:video-bridge:info",
  videoRequest: "octop:video-bridge:request",
  /** Optional Python runtime shards (S7 render worker deps; no local backend). */
  runtimeRequest: "octop:runtime:request",
  /** Local-first product library (material bytes never leave the machine). */
  libraryRequest: "octop:library-bridge:request",
  /** Configured external applications (CLI / MCP). */
  externalAppsList: "octop:external-apps:list",
  externalAppsSave: "octop:external-apps:save",
  externalAppsDelete: "octop:external-apps:delete",
  externalAppsValidate: "octop:external-apps:validate",
  externalAppsInvoke: "octop:external-apps:invoke",
  externalAppsTools: "octop:external-apps:tools",
  /** Clear the breakdown history rea-video keeps under its project root. */
  reaVideoClearHistory: "octop:rea-video:clear-history",
  /** Connection diagnostics: handshake + tool capability probe (E7). */
  externalAppsDiagnose: "octop:external-apps:diagnose",
  capsuleEdit: "octop:capsule-edit:request",
  /** Read-only natural-language intent planner; never invokes a paid tool. */
  capsuleAgentPlan: "octop:capsule-agent:plan",
  /**
   * Read-only multi-shot change-card planner.
   *
   * Separate from `capsuleAgentPlan` so the single-shot proposal path keeps
   * its own channel and shape: the two answer different questions.
   */
  capsuleAgentChangeCards: "octop:capsule-agent:change-cards",
  /** What the studio can do on this machine; read-only and free. */
  capsuleStudioProfile: "octop:capsule-studio:profile",
  rerenderResultResolve: "octop:rerender-result:resolve",
  rerenderWorkspaceCheck: "octop:rerender-result:check-workspace",
  rerenderResultOpen: "octop:rerender-result:open",
  /** Workspaces of the configured Capsule Cinema install that can be re-rendered. */
  capsuleWorkspacesList: "octop:capsule-workspaces:list",
  /** Whether a directory is a workspace the studio can re-render. */
  capsuleWorkspaceCheck: "octop:capsule-workspaces:check",
  /** The shot list of a workspace, so the user can review before rendering. */
  capsuleStoryboardRead: "octop:capsule-storyboard:read",
  /** One scene's media file, so a single shot can be reviewed on its own. */
  capsuleSceneMediaRead: "octop:capsule-scene-media:read",
  /** The shots of a workspace that the studio can regenerate one by one. */
  capsuleWorkspaceShots: "octop:capsule-workspaces:shots",
  reaVideoResultOpen: "octop:rea-video-result:open",
  reaVideoRemakeProject: "octop:rea-video-result:remake-project",
  reaVideoLocalRemake: "octop:rea-video-result:local-remake",
  reaVideoFindRemakeWorkspace: "octop:rea-video-result:find-remake-workspace",
  /** Where the known applications live on this machine. */
  externalAppsPresets: "octop:external-apps:presets",
  externalAppsManaged: "octop:external-apps:managed",
  /** Install a managed video component from the distribution repository. */
  externalAppsManagedInstall: "octop:external-apps:managed-install",
  /** The installation state of the managed video components. */
  externalAppsManagedInstallStatus: "octop:external-apps:managed-install-status",
  /**
   * Fill in rea-video's optional OCR/ASR dependencies from the small extras
   * package on the distribution point. Unlike the MCP `install_extras` tool
   * (which shells out to pip against the public index), the shell downloads
   * the verified extras archive with the server-provided read-only token and
   * unpacks it into the installed component — no public network, no PEP 668.
   */
  externalAppsInstallExtras: "octop:external-apps:install-extras",
  /**
   * Close the live MCP session of one entry.
   *
   * A component upgrade replaces the code on disk, but a cached stdio server
   * keeps running the old code in memory — every later call, including
   * `capabilities`, keeps answering from the old build. Closing the session
   * makes the next call start the new code.
   */
  externalAppsCloseSession: "octop:external-apps:close-session",
  reaVideoStart: "octop:rea-video:start",
  reaVideoStatus: "octop:rea-video:status",
  reaVideoCancel: "octop:rea-video:cancel",
  /** OCTOP-APP-1 unified LLM relay and credits channels (main-process billing only). */
  llmConfigGet: "octop:llm:config:get",
  creditsBalanceGet: "octop:credits:balance:get",
  creditsQuote: "octop:credits:quote",
  llmComplete: "octop:llm:complete",
  creditsCallGet: "octop:credits:call:get",
  creditsUsageList: "octop:credits:usage:list",
  appActivityReport: "octop:app:activity:report",
} as const;
export interface LocalRemakeDraft {
  aspect: "9:16" | "16:9" | "1:1";
  resolution: 720 | 1080;
  fit: "crop" | "pad";
  /** Dialogue loudness for the whole video, 0–1. */
  dialogueVolume: number;
  /** Background-sound loudness for the whole video, 0–1. */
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
   * Plan an edit from a natural-language request.
   *
   * The plan is read-only: it proposes wording changes and never touches the
   * draft, so the user can keep adjusting before anything is applied.
   */
  | { action: "plan"; intent: string; token?: string }
  /**
   * Apply planned changes and render them as a new version.
   *
   * The changes are applied to the draft the caller sends, so the card the
   * user confirmed is the thing that gets rendered.
   */
  | { action: "applyAndRender"; draft: LocalRemakeDraft; version?: number };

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
  /** The subtitle before the change. */
  captionBefore: string;
  /** The subtitle after the change. */
  captionAfter: string;
  /** The dialogue wording before the change. */
  dialogueBefore: string;
  /** The dialogue wording after the change. */
  dialogueAfter: string;
  /** Why the agent made this change, in one line. */
  rationale: string;
}

/** The result of planning an edit from a natural-language request. */
export interface LocalRemakeEditPlan {
  /** Whether the plan can be applied as it stands. */
  ok: boolean;
  /** The planned changes, per shot. */
  changes: LocalRemakeEditChange[];
  /** Why the plan is not usable, when it is not. */
  issues: string[];
  /** Whether the plan came from the model or from the local fallback rules. */
  source: "model" | "rules";
}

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
  | { status: "ready"; state: LocalRemakeEditorState; picked?: true; plan?: LocalRemakeEditPlan; planBilling?: BillingCallInfo }
  | {
      status: "missingProject" | "invalidDraft" | "missingMedia" | "missingRuntime" | "busy" | "failed";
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
