/**
 * rea-video MCP client.
 *
 * rea-video is a local video-forensics tool: it breaks a video down shot by
 * shot and reports how each shot was made (live action / AI video / code
 * render / mixed) plus a remake plan. It speaks MCP over stdio, exactly like
 * the Capsule Cinema studio, so the desktop shell runs it through the same
 * external-application surface.
 *
 * The interesting part is that a breakdown is a long job: `start_breakdown`
 * returns a `job_id` immediately and the work continues in the background.
 * `get_job` reports the status until it reaches `completed` or `failed`.
 *
 * See {@link rea_video/docs/api.md} for the full contract.
 */

import {
  closeExternalAppSession,
  invokeExternalApp,
  listExternalApps,
  listManagedComponents,
} from "./externalApps";
import { getDesktopBridge } from "../utils/desktopBridge";
import { getAuthToken } from "./request";
import { isUsableExternalApp } from "../utils/externalAppPath";
import type {
  ExternalAppEntry,
  ExternalAppInvokeResult,
  ManagedComponentInfo,
  ManagedComponentInstallState,
} from "../utils/desktopBridge";

/** The tool that starts a background breakdown. */
export const START_BREAKDOWN_TOOL = "start_breakdown";

/** The tool that polls a background breakdown. */
export const GET_JOB_TOOL = "get_job";

/** The tool that reports what this machine can do (ffmpeg, OCR, ASR, VLM). */
export const CAPABILITIES_TOOL = "capabilities";

/** The tool that checks a video file can be read, before a job is started. */
export const PROBE_VIDEO_TOOL = "probe_video";

/** The tool that lists background breakdowns. */
export const LIST_JOBS_TOOL = "list_jobs";

/** The tool that stops a background breakdown. */
export const CANCEL_JOB_TOOL = "cancel_job";

/** The tool that returns the verdict and per-shot table of a finished job. */
export const GET_BREAKDOWN_TOOL = "get_breakdown";

/** The tool that lists the files of a breakdown pack (with rough token counts). */
export const LIST_PACK_TOOL = "list_pack";

/** The tool that reads one file of a breakdown pack. */
export const GET_PACK_TOOL = "get_pack";

/** The tool that exports a rea-video breakdown as a studio storyboard. */
export const STORYBOARD_EXPORT_TOOL = "storyboard_export";

/**
 * The product a commerce remake is built around.
 *
 * `images` are absolute local paths: the studio reads those files directly,
 * so a browser-mode session (which has no file behind an asset) cannot
 * supply them.
 */
export interface StoryboardExportProduct {
  name: string;
  selling_points?: string[];
  images: string[];
}

/**
 * How long a single MCP call may run.
 *
 * The tools themselves are fast — `start_breakdown` only spawns a background
 * process. The shell's default budget is enough, but the MCP server has to
 * import the contract first, so give it some room.
 */
export const REA_VIDEO_TIMEOUT_MS = 120_000;

/** The MCP entry that serves rea-video, if one is configured. */
export interface ReaVideoEntry {
  /** Id of the configured external application. */
  id: string;
  /** Display name of that application. */
  name: string;
  /** Root directory of the project, used to resolve relative paths. */
  path: string;
  /**
   * Which copy of rea-video this entry runs.
   *
   * The shell keeps its own versioned copy (`managed`) and may also hold a
   * manual entry of the user's (`manual`) — a checkout they pointed the
   * shell at. The two can be very different: the manual one carries no
   * version, no lock, and no guarantee of the tools the managed one has. The
   * dialog has to say which one is in use, because "the install button does
   * nothing" is otherwise indistinguishable from "a broken install".
   */
  source?: "managed" | "manual";
  /**
   * The revision the loaded copy runs, when the shell knows it.
   *
   * Only the managed component reports one (it is the version lock in
   * `managed-registry.ts`). A manual checkout reports none — we do not read
   * files off the renderer, and guessing would be worse than saying so.
   */
  version?: string;
  /** True when the shell resolved a local source checkout, not a revisioned download. */
  developerOverride?: boolean;
}

/**
 * Which revision of the managed rea-video this build expects.
 *
 * Mirrors `REA_VIDEO_COMPONENT_MANIFEST.version` in
 * `desktop/src/main/external-apps/managed-registry.ts`. The shell reports the
 * revision it actually resolved, so the comparison here is "what is
 * installed" against "what this build ships with" — a *version* comparison,
 * never "does the tool exist". A tool missing from a copy of the component
 * says nothing about the managed revision: `f3665d0` does have
 * `install_extras`, `83011c0` (which introduced it) is its ancestor.
 */
export const REA_VIDEO_EXPECTED_VERSION =
  "f3665d0bbcc401adfed9c1f4e5b24cc3923a416e";

/** The managed component as the shell reports it, out of `listManagedComponents()`. */
export interface ReaVideoManagedState {
  /** Id of the shell registration, for example `managed-rea-video`. */
  entryId: string;
  /** `ready` and friends, straight from the shell. */
  state: string;
  /** The revision the installed files came from. */
  version: string;
  /** Whether the installed revision is the one this build expects. */
  versionMatchesLock: boolean;
  /** Revision the shell locks (the manifest's `version`). */
  expectedVersion: string;
  /** True for a local source checkout: `version` is a label, not a revision. */
  developerOverride?: boolean;
  /** Why the component cannot be used, when it cannot. */
  message?: string;
}

/**
 * Whether a shell-reported managed component is one of rea-video's.
 *
 * The registration id is `managed-rea-video` (see the registry labels), and
 * older shells used the bare component id. Both belong to the same component.
 */
export function isReaVideoComponentId(id: string): boolean {
  return id.includes("rea-video");
}

/**
 * Read the managed rea-video registration out of the shell's component list.
 *
 * Returns null when the shell reports none at all — an older shell, or one
 * where the component was never registered.
 */
export function findReaVideoManagedComponent(
  components: ReadonlyArray<{
    id: string;
    state: string;
    version: string;
    expectedVersion?: string;
    developerOverride?: boolean;
    message?: string;
  }>,
): ReaVideoManagedState | null {
  const component = components.find((item) => isReaVideoComponentId(item.id));
  if (!component) return null;
  const version = (component.version ?? "").trim();
  const expectedVersion =
    (component.expectedVersion ?? "").trim() || REA_VIDEO_EXPECTED_VERSION;
  return {
    entryId: component.id,
    state: component.state,
    version,
    versionMatchesLock: versionSatisfiesLock(version, expectedVersion),
    expectedVersion,
    developerOverride: component.developerOverride ?? false,
    message: component.message,
  };
}

/**
 * Whether an installed revision is the one the shell locks.
 *
 * An empty revision means the shell could not report one (a developer
 * checkout, or an older shell) and proves nothing either way: a version check
 * invented from missing data would send the user to re-download a component
 * that is already correct. Revisions are compared by their short prefix too,
 * because the shell reports the abbreviation the manifest carries.
 */
export function versionSatisfiesLock(
  installed: string,
  expected: string,
): boolean {
  const installedRevision = installed.trim();
  if (!installedRevision) return true;
  const locked = expected.trim();
  if (!locked) return true;
  return (
    installedRevision === locked ||
    installedRevision.startsWith(locked.slice(0, 7))
  );
}

/** Whether a configured entry is a rea-video one, by directory or by name. */
export function isReaVideoManualEntry(entry: {
  kind: string;
  path: string;
  name: string;
}): boolean {
  if (entry.kind !== "mcp") return false;
  const path = (entry.path ?? "").toLowerCase();
  const name = (entry.name ?? "").toLowerCase();
  return (
    path.includes("rea-video") ||
    name.includes("rea-video") ||
    (entry.name ?? "").includes("视频拆解")
  );
}

/**
 * Pick the manual rea-video entry the user configured, if any.
 *
 * Only an entry that still validates counts: one whose directory was removed
 * is already skipped by the shell (`isUsableEntry`), and reporting it as the
 * active copy would be a lie the user cannot act on.
 */
export function findReaVideoManualEntry(
  entries: ReadonlyArray<{
    id: string;
    kind: string;
    path: string;
    name: string;
    enabled?: boolean;
    validation?: { ok?: boolean };
  }>,
): (typeof entries)[number] | null {
  return (
    entries.find(
      (entry) =>
        isReaVideoManualEntry(entry) &&
        entry.enabled !== false &&
        entry.validation?.ok !== false,
    ) ?? null
  );
}

/**
 * Whether two entries are the same configured application.
 *
 * Two ids, not one: when the manual entry and the managed registration point
 * at the same directory, the shell reports the manual entry under its own id
 * while the registration keeps its generated one. Comparing only the id made
 * "the manual entry shadows the managed one" false in exactly that case, and
 * the remove button then never rendered (A4).
 */
export function sameReaVideoEntry(
  left: { id: string; path?: string } | null | undefined,
  right: { id: string; path?: string } | null | undefined,
): boolean {
  if (!left || !right) return false;
  if (left.id === right.id) return true;
  const leftPath = (left.path ?? "").replace(/[\\/]+$/, "").toLowerCase();
  const rightPath = (right.path ?? "").replace(/[\\/]+$/, "").toLowerCase();
  return Boolean(leftPath) && leftPath === rightPath;
}

/**
 * The full picture of which copy of rea-video a call will reach, and what the
 * dialog may offer about it.
 *
 * The dialog used to infer this from "did the install fail with a stale
 * component error", which only covers one of the situations below. That is why
 * a user with a manual entry saw no upgrade path at all: the manual entry won,
 * no install was ever attempted, and `installOutcome` stayed null so the
 * button never rendered.
 *
 * The states, decided in this order:
 *
 * - `managed` — the managed component serves the calls at the locked revision.
 * - `manual` — the user's own copy serves them. When the managed component is
 *   also ready, the manual copy *shadows* it and may be any revision, so an
 *   upgrade has to stay reachable.
 * - `not-installed` — nothing usable.
 *
 * "Out of date" is always a version comparison against the lock, never "a tool
 * is missing": a manual copy can lack a tool the managed one has, and that
 * says nothing about the managed revision.
 */
export interface ReaVideoEntryState {
  /** The entry a call goes to, or null when rea-video is not installed. */
  entry: ReaVideoEntry | null;
  /** The shell-managed component, when the shell reports one. */
  managed: ReaVideoManagedState | null;
  /** The user's own rea-video entry, when it validates. */
  manual: ReaVideoEntry | null;
  /** Every healthy manual rea-video entry — a removal offer per entry. */
  manualEntries: ReaVideoEntry[];
  /**
   * `not-installed` — nothing usable; `managed` — the shell-managed component
   * serves the calls; `manual` — the user's own copy serves them, whether or
   * not a component is ready behind it.
   */
  kind: "not-installed" | "managed" | "manual";
  /** True when the manual entry wins although the managed component is ready. */
  shadowed: boolean;
  /** True when the managed component needs an upgrade to reach the lock. */
  upgradeAvailable: boolean;
  /**
   * True when there is a manual entry to remove.
   *
   * Not gated on the managed component: a user whose component is missing or
   * out of date is otherwise stuck with the manual copy that shadows it and
   * has no button to get rid of it (A4).
   */
  removable: boolean;
  /** Revision of the managed component on disk, as the shell reports it. */
  managedVersion: string;
  /** Revision this build locks (see {@link REA_VIDEO_EXPECTED_VERSION}). */
  expectedVersion: string;
}

/** The entry id the shell registers a managed component under. */
export const MANAGED_REA_VIDEO_ENTRY_ID = "managed-rea-video";

/**
 * Whether an entry is the shell-managed component rather than a manual copy.
 *
 * The two are different code even when they serve the same feature, and the
 * page has to tell them apart: the managed one is what an upgrade replaces,
 * the manual one is what the user has to remove. The managed entry carries the
 * id the shell registers it under, so the id is the identity.
 */
export function isManagedReaVideoEntry(entry: ReaVideoEntry): boolean {
  return entry.id === MANAGED_REA_VIDEO_ENTRY_ID;
}

/**
 * Find the rea-video MCP entry among the configured external apps.
 *
 * The studio is recognised by its directory: the MCP server lives in
 * `rea-video/scripts/rea_video_mcp.py`, so the app directory carries that
 * name. The entry name is checked too, so a checkout installed under another
 * folder is still found.
 *
 * Only an entry the shell says it can start is picked. A manual entry whose
 * application directory was removed (the legacy preset still points at
 * `D:\rea-video`, which does not exist on this machine) matched the path
 * rules and was returned, so the loader never reached the managed component
 * the shell had ready — every call then failed with "目录不存在：D:\rea-video".
 * A manual entry that still validates keeps its precedence.
 */
export function findReaVideoEntry(
  entries: ExternalAppEntry[],
): ReaVideoEntry | null {
  const candidates = entries.filter(
    (entry) => entry.kind === "mcp" && isUsableExternalApp(entry),
  );
  const match =
    candidates.find((entry) =>
      entry.path.toLowerCase().includes("rea-video"),
    ) ??
    candidates.find((entry) =>
      entry.name.toLowerCase().includes("rea-video"),
    ) ??
    candidates.find((entry) => entry.name.toLowerCase().includes("视频拆解"));
  if (!match) return null;
  return { id: match.id, name: match.name, path: match.path, source: "manual" };
}

/**
 * Resolve which copy of rea-video serves calls, and what to offer about it.
 *
 * This is the renderer's mirror of the shell's `resolveExternalAppEntry` /
 * `isUsableEntry` rule: a validating manual entry wins, an unusable one is
 * skipped in favour of the managed component. The extra information here is
 * what the *dialog* needs — which copy won, whether it is out of date, and
 * whether there is a removal to offer — so the entry points stay reachable in
 * every one of those situations.
 *
 * Reads no state: the caller passes what the shell reported, so the same
 * function answers the question in the page, in a test, and in the shell.
 */
export function resolveReaVideoEntryState(input: {
  configured: readonly ExternalAppEntry[];
  components: readonly ManagedComponentInfo[];
}): ReaVideoEntryState {
  const managedEntries = input.configured.filter(
    (entry) => entry.kind === "mcp" && isUsableExternalApp(entry),
  );
  const manualEntries = managedEntries
    .filter((entry) => isReaVideoManualEntry(entry))
    .map(
      (entry): ReaVideoEntry => ({
        id: entry.id,
        name: entry.name,
        path: entry.path,
        source: "manual",
      }),
    );
  const manual = manualEntries[0] ?? null;

  const managed = findReaVideoManagedComponent(input.components);
  const managedReady = managed?.state === "ready";
  const managedVersion = managed?.version ?? "";
  const expectedVersion =
    managed?.expectedVersion || REA_VIDEO_EXPECTED_VERSION;
  const entry: ReaVideoEntry | null = manual
    ? manual
    : managedReady
    ? {
        // The registration id, never the bare component id: the remove and
        // upgrade paths have to tell the managed copy from a manual one.
        id: MANAGED_REA_VIDEO_ENTRY_ID,
        name: "rea-video",
        path: "",
        source: "managed",
        version: managed?.version || undefined,
        developerOverride: managed?.developerOverride ?? false,
      }
    : null;

  return {
    entry,
    managed,
    manual,
    manualEntries,
    kind: entry ? (manual ? "manual" : "managed") : "not-installed",
    shadowed: Boolean(manual && managedReady),
    // A version the shell cannot name proves nothing either way; only a named
    // version that differs from the lock is a stale install.
    upgradeAvailable:
      !managedReady ||
      (!managed?.developerOverride &&
        !versionSatisfiesLock(managedVersion, expectedVersion)),
    removable: Boolean(manual),
    managedVersion,
    expectedVersion,
  };
}

/**
 * Load which copy of rea-video serves the calls, plus what the dialog offers
 * about it (A1 / A2 / A3 / A4).
 *
 * One round-trip for both sources so the answer is consistent: reading the
 * user's entries and the component list separately lets a render in between
 * describe a state that never existed.
 */
export async function loadReaVideoEntryState(): Promise<ReaVideoEntryState> {
  try {
    const [configured, components] = await Promise.all([
      listExternalApps(),
      listManagedComponents(),
    ]);
    return resolveReaVideoEntryState({ configured, components });
  } catch {
    return resolveReaVideoEntryState({ configured: [], components: [] });
  }
}

/**
 * Load the configured rea-video entry, or null when none is set up.
 *
 * The thin wrapper most callers want: same arbitration, only the entry.
 */
export async function loadReaVideoEntry(): Promise<ReaVideoEntry | null> {
  return (await loadReaVideoEntryState()).entry;
}

/** One MCP result, unwrapped from the `{ok, op, data}` envelope. */
export interface ReaVideoResult<T = Record<string, unknown>> {
  ok: boolean;
  /** The tool that produced this result. */
  op: string;
  /** Payload of a successful call. */
  data?: T;
  /** Stable error code of a failed call. */
  code?: string;
  /** Human-readable error of a failed call. */
  error?: string;
}

/**
 * Whether a code came from the shell rather than from rea-video.
 *
 * The shell's codes are upper-case (`NOT_FOUND`, `MCP_HANDSHAKE_FAILED`, …)
 * and the tool's are lower-case (`not_found`, `unsupported`, …). They mean
 * different things: the shell's say the call never reached the tool, the
 * tool's say the tool looked and found nothing.
 */
export function isShellErrorCode(code: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(code);
}

/**
 * Unwrap the envelope rea-video puts around every response.
 *
 * The MCP transport reports transport failures in its own way (a thrown
 * error or `isError`), so both shapes have to be handled here: a rejected
 * call and a call that returned `{"ok": false}`.
 */
export function unwrapReaVideoResult(
  result: ExternalAppInvokeResult | null,
): ReaVideoResult | null {
  if (!result) return null;
  const raw = result.data;
  if (raw && typeof raw === "object") {
    const payload = raw as Record<string, unknown>;
    if (typeof payload.ok === "boolean") {
      const error = payload.error;
      const code =
        error && typeof error === "object"
          ? (error as Record<string, unknown>).code
          : undefined;
      const message =
        error && typeof error === "object"
          ? (error as Record<string, unknown>).message
          : undefined;
      return {
        ok: payload.ok,
        op: typeof payload.op === "string" ? payload.op : "",
        data: payload.data as Record<string, unknown> | undefined,
        code: typeof code === "string" ? code : undefined,
        error: typeof message === "string" ? message : undefined,
      };
    }
  }
  // The shell reports a failed call with `ok: false` and a message.
  //
  // The shell's own error code has to survive here: it says *why* the call
  // never reached the tool. Without it, a missing application directory
  // ("目录不存在：D:\rea-video") was reported as a broken video file, because
  // the caller had no way to tell the two apart.
  return {
    ok: result.ok,
    op: "",
    code:
      typeof result.code === "string" && result.code ? result.code : undefined,
    error: result.ok ? undefined : result.message,
  };
}

/**
 * The status of a background breakdown.
 *
 * `cancelled` is what the tool reports after {@link cancelReaVideoJob}; it used
 * to be folded into `unknown` and lose its meaning.
 */
export type ReaVideoJobStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown";

/**
 * The stage a running breakdown has reached.
 *
 * rea-video reports no numeric progress, so the stage is inferred from the
 * files the job has already written into its output directory (plus the log
 * tail). The order matters: {@link STAGE_PERCENT} is what turns it into a
 * percentage, and it never moves backwards.
 */
export type ReaVideoStage =
  | "probing"
  | "scanning"
  | "shots"
  | "frames"
  | "stems"
  | "packaging"
  | "report"
  | "done"
  | "failed";

/**
 * Where each stage sits on the progress bar.
 *
 * The weights mirror what the pipeline spends its time on: shot detection and
 * the per-shot analysis dominate, stem separation runs alongside them, and the
 * packaging plus report are quick at the end. They are approximate on purpose —
 * a bar that moves is worth more than a bar that lies precisely.
 */
const STAGE_PERCENT: Record<ReaVideoStage, number> = {
  probing: 8,
  scanning: 18,
  shots: 40,
  frames: 55,
  stems: 68,
  packaging: 85,
  report: 95,
  done: 100,
  failed: 0,
};

/**
 * Artifact name (as reported by `get_job`) → the stage reaching it proves.
 *
 * Ordered by increasing {@link STAGE_PERCENT}; the furthest entry wins.
 */
const ARTIFACT_LADDER: ReadonlyArray<readonly [string, ReaVideoStage]> = [
  ["shots", "shots"],
  ["frames", "frames"],
  ["stems", "stems"],
  ["moments", "packaging"],
  ["video", "packaging"],
  ["packaging", "packaging"],
  ["report.md", "report"],
  ["report.html", "report"],
  ["VIDEO.md", "report"],
];

/** Stage inferred from the artifacts a job has already produced. */
function stageFromArtifacts(artifacts: Record<string, unknown>): ReaVideoStage {
  let stage: ReaVideoStage = "probing";
  for (const [name, candidate] of ARTIFACT_LADDER) {
    if (
      artifacts[name] !== undefined &&
      STAGE_PERCENT[candidate] > STAGE_PERCENT[stage]
    ) {
      stage = candidate;
    }
  }
  return stage;
}

/**
 * Stage inferred from the tail of the job log.
 *
 * Only used before any artifact shows up: the log is the first thing written,
 * so it is what tells "probing" apart from "detecting shots" in the opening
 * seconds. Log lines arrive with a delay (stdout is buffered when it goes to a
 * file), so this never overrides what the artifacts already proved.
 */
function stageFromLog(logTail: string): ReaVideoStage | null {
  if (!logTail) return null;
  if (/packaging layer|生成报告|writing report/i.test(logTail))
    return "scanning";
  if (/separating stems/i.test(logTail)) return "scanning";
  if (/detected \d+ shots?/i.test(logTail)) return "scanning";
  return null;
}

/**
 * Derive the stage and percentage of a job from what it has written so far.
 *
 * Exported for the tests: the mapping is the whole point of this module, and
 * it has to stay monotonic as a job advances.
 */
export function deriveReaVideoStage(input: {
  status: ReaVideoJobStatus;
  artifacts: Record<string, unknown>;
  logTail: string;
}): { stage: ReaVideoStage; progress: number } {
  if (input.status === "completed") return { stage: "done", progress: 100 };
  if (input.status === "failed" || input.status === "cancelled")
    return { stage: "failed", progress: 0 };

  const fromArtifacts = stageFromArtifacts(input.artifacts);
  // The artifacts are ground truth; the log only fills the gap before the
  // first one appears.
  const stage =
    fromArtifacts === "probing"
      ? stageFromLog(input.logTail) ?? fromArtifacts
      : fromArtifacts;
  return { stage, progress: STAGE_PERCENT[stage] };
}

/**
 * The furthest stage `progress` percent covers.
 *
 * Used when the tool reports a percentage itself: the number is authoritative,
 * so the label follows it instead of the (possibly stale) artifact list.
 */
export function stageForProgress(progress: number): ReaVideoStage {
  if (progress >= 100) return "done";
  let stage: ReaVideoStage = "probing";
  for (const [candidate, pct] of Object.entries(STAGE_PERCENT) as Array<
    [ReaVideoStage, number]
  >) {
    if (candidate === "done" || candidate === "failed") continue;
    if (pct <= progress && pct > STAGE_PERCENT[stage]) stage = candidate;
  }
  return stage;
}

/** The state of a background breakdown, as reported by `get_job`. */
export interface ReaVideoJob {
  /** The job id returned by `start_breakdown`. */
  id: string;
  /** Where the breakdown writes its output. */
  outDir: string;
  /** Current state. */
  status: ReaVideoJobStatus;
  /** Stage the job has reached, derived from its output. */
  stage: ReaVideoStage;
  /** Percentage reported by the tool, when it provides one. */
  progress?: number;
  /** When the job started, in epoch milliseconds, when the tool knows. */
  startedAt?: number;
  /** Summary of the finished breakdown, when there is one. */
  summary?: string;
  /** Error text of a failed job. */
  error?: string;
}

/**
 * Start a breakdown in the background.
 *
 * The call returns as soon as the job is spawned; the breakdown itself runs
 * for a few minutes. Poll {@link getReaVideoJob} with the returned id.
 */
export async function startReaVideoBreakdown(
  entry: ReaVideoEntry,
  videoPath: string,
  options?: {
    outDir?: string;
    lang?: string;
    vlm?: boolean;
    /** Extra `decompose` flags, forwarded verbatim as `extra_args`. */
    extraArgs?: string[];
  },
): Promise<ReaVideoJob | null> {
  const payload: Record<string, unknown> = {
    video_path: videoPath,
    lang: options?.lang ?? "zh",
    vlm: options?.vlm ?? false,
  };
  if (options?.outDir) payload.out_dir = options.outDir;
  // Blank entries would reach `decompose` as an empty argv slot and abort the
  // job on an "unrecognised argument" before any work starts.
  const extraArgs = (options?.extraArgs ?? []).filter(
    (arg) => typeof arg === "string" && arg.trim() !== "",
  );
  if (extraArgs.length) payload.extra_args = extraArgs;

  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: START_BREAKDOWN_TOOL,
      payload,
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result?.ok || !result.data) return null;

  const data = result.data;
  const id = typeof data.job_id === "string" ? data.job_id : "";
  if (!id) return null;
  return {
    id,
    outDir: typeof data.out_dir === "string" ? data.out_dir : "",
    status: "running",
    stage: "probing",
    startedAt:
      typeof data.started === "number"
        ? Math.round(data.started * 1000)
        : undefined,
  };
}

/** Poll the state of a background breakdown. */
export async function getReaVideoJob(
  entry: ReaVideoEntry,
  jobId: string,
): Promise<ReaVideoJob | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: GET_JOB_TOOL,
      payload: { job_id: jobId },
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result?.ok || !result.data) return null;

  const data = result.data;
  const rawStatus = typeof data.status === "string" ? data.status : "";
  // `cancelled` is a real state the tool reports after cancel_job; folding it
  // into `unknown` made a stopped job look like a broken one.
  const status: ReaVideoJobStatus =
    rawStatus === "running" ||
    rawStatus === "completed" ||
    rawStatus === "failed" ||
    rawStatus === "cancelled"
      ? rawStatus
      : "unknown";
  // The tool reports the output directory as `out`; `out_dir` is what
  // start_breakdown returns. Accept both so the path is never lost.
  const outDir =
    typeof data.out_dir === "string"
      ? data.out_dir
      : typeof data.out === "string"
      ? data.out
      : "";
  const artifacts =
    data.artifacts && typeof data.artifacts === "object"
      ? (data.artifacts as Record<string, unknown>)
      : {};
  const logTail = typeof data.log_tail === "string" ? data.log_tail : "";
  const derived = deriveReaVideoStage({ status, artifacts, logTail });
  // The tool counts only the artifacts this job wrote, so its number beats our
  // guess from the directory listing (which also holds the previous run's).
  const reported =
    typeof data.progress === "number" &&
    Number.isFinite(data.progress) &&
    data.progress >= 0 &&
    data.progress <= 100
      ? data.progress
      : undefined;
  const progress = status === "completed" ? 100 : reported;
  const stage =
    status === "completed"
      ? "done"
      : status === "failed" || status === "cancelled"
      ? "failed"
      : reported === undefined
      ? derived.stage
      : stageForProgress(reported);
  return {
    id: jobId,
    outDir,
    status,
    stage,
    progress,
    startedAt:
      typeof data.started === "number"
        ? Math.round(data.started * 1000)
        : undefined,
    summary:
      typeof data.summary === "string"
        ? data.summary
        : data.summary
        ? JSON.stringify(data.summary)
        : undefined,
    error: typeof data.error === "string" ? data.error : undefined,
  };
}

/** What `probe_video` reports about a file, without running a breakdown. */
export interface ReaVideoProbe {
  /** Frame width in pixels, when the tool could read it. */
  width?: number;
  /** Frame height in pixels, when the tool could read it. */
  height?: number;
  /** Frames per second. */
  fps?: number;
  /** Duration in seconds. */
  duration?: number;
  /** Video codec name (e.g. `h264`). */
  vcodec?: string;
  /** `9:16`, `16:9`, … derived from the dimensions. */
  aspectRatio?: string;
}

/**
 * Check that a video can be read before starting an 80-second job.
 *
 * `rea-video` resolves relative paths against its own repository root, so the
 * caller must pass an absolute path. A rejected file comes back as
 * `code: "not_found"`, not as a thrown error.
 */
export async function probeReaVideo(
  entry: ReaVideoEntry,
  videoPath: string,
): Promise<ReaVideoResult<ReaVideoProbe> | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: PROBE_VIDEO_TOOL,
      payload: { video_path: videoPath },
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result || !result.ok || !result.data) return asFailure(result);
  const data = result.data;
  const number = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const text = (value: unknown): string | undefined =>
    typeof value === "string" && value ? value : undefined;
  return {
    ...result,
    data: {
      width: number(data.width),
      height: number(data.height),
      fps: number(data.fps),
      duration: number(data.duration),
      vcodec: text(data.vcodec),
      aspectRatio: text(data.aspect_ratio),
    },
  };
}

/** One row of the breakdown verdict table. */
export interface ReaVideoBreakdownShot {
  /** Stable shot id, e.g. `shot_004`. */
  id: string;
  /** 1-based position in the video. */
  index: number;
  /** Start offset in seconds. */
  start: number;
  /** End offset in seconds. */
  end: number;
  /** Shot length in seconds. */
  duration?: number;
  /** Production category enum, e.g. `ai_video`. */
  label: string;
  /** Localized category name; empty when the tool has no translation. */
  labelZh?: string;
  /** Confidence the label is right, 0–1. */
  confidence?: number;
  /** The label that almost won. */
  runnerUp?: string;
  /** How the label was decided (pixels / VLM / review …). */
  decidedBy?: string;
  /** The tool itself flagged this shot as uncertain. */
  uncertain: boolean;
  /** Whether the shot uses the user's own footage. */
  materialOrigin?: string;
  /** Overlays detected inside the shot, e.g. `subtitle`, `huazi`. */
  overlays: string[];
}

/** One file of the breakdown pack. */
export interface ReaVideoPackFile {
  /** Topic accepted by {@link getReaVideoPackFile}, e.g. `video/timeline.md`. */
  topic: string;
  /** Rough token count, so a caller can pick the cheap file first. */
  tokens?: number;
}

/** The verdict of a finished breakdown, as returned by `get_breakdown`. */
export interface ReaVideoBreakdown {
  /** Output directory the verdict was read from. */
  outDir: string;
  /** One-line human verdict, e.g. "混合制作：…". */
  verdict: string;
  /** Overall confidence, 0–1. */
  confidence?: number;
  /** Number of shots the tool reports in the summary. */
  shotCount?: number;
  /** Clip duration in seconds. */
  duration?: number;
  /** Why the verdict is (not) trustworthy — mentions a missing VLM. */
  vlmNote?: string;
  /** Per-shot table, already compact enough to render. */
  shots: ReaVideoBreakdownShot[];
  /** Ids of shots whose confidence is below ~0.6. */
  lowConfidence: string[];
  /** `report.html` / `VIDEO.md` / `video` … as absolute paths. */
  artifacts: Record<string, string>;
}

/** Confidence below which a shot is worth highlighting. */
export const LOW_CONFIDENCE_THRESHOLD = 0.6;

/**
 * Re-type a failed envelope.
 *
 * A failed call carries no payload, so the typed `data` is absent either way;
 * this only tells the compiler that.
 */
function asFailure(
  result: ReaVideoResult | null,
): ReaVideoResult<never> | null {
  if (!result) return null;
  return {
    ok: false,
    op: result.op,
    code: result.code,
    error: result.error,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function parseShot(raw: unknown, position: number): ReaVideoBreakdownShot {
  const shot = asRecord(raw);
  const overlays = Array.isArray(shot.overlays)
    ? shot.overlays.filter((item): item is string => typeof item === "string")
    : [];
  return {
    id: asString(shot.id) ?? `shot_${String(position).padStart(3, "0")}`,
    index: asNumber(shot.index) ?? position,
    start: asNumber(shot.start) ?? 0,
    end: asNumber(shot.end) ?? 0,
    duration: asNumber(shot.duration),
    label: asString(shot.label) ?? "unknown",
    labelZh: asString(shot.label_zh),
    confidence: asNumber(shot.confidence),
    runnerUp: asString(shot.runner_up),
    decidedBy: asString(shot.decided_by),
    uncertain: shot.uncertain === true,
    materialOrigin: asString(shot.material_origin),
    overlays,
  };
}

/**
 * Read the verdict of a finished breakdown.
 *
 * This is the payoff of the whole feature: `summary.verdict` plus `shots[]`
 * is what the user actually wants to see. The shot list is already compact
 * (no full text), so it can be rendered directly.
 *
 * A directory without `breakdown.json` comes back as `ok: false` with
 * `code: "not_found"` — the caller degrades to "finished, but the verdict was
 * not readable" instead of failing the whole flow.
 */
export async function getReaVideoBreakdown(
  entry: ReaVideoEntry,
  outDir: string,
): Promise<ReaVideoResult<ReaVideoBreakdown> | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: GET_BREAKDOWN_TOOL,
      payload: { out_dir: outDir },
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result || !result.ok || !result.data) return asFailure(result);

  const data = result.data;
  const summary = asRecord(data.summary);
  const artifacts: Record<string, string> = {};
  for (const [key, value] of Object.entries(asRecord(data.artifacts))) {
    if (typeof value === "string" && value) artifacts[key] = value;
  }
  const shots = Array.isArray(data.shots)
    ? data.shots.map((shot, index) => parseShot(shot, index + 1))
    : [];
  const lowConfidence = Array.isArray(data.low_confidence_shots)
    ? data.low_confidence_shots.filter(
        (id): id is string => typeof id === "string" && id !== "",
      )
    : [];
  return {
    ...result,
    data: {
      outDir: asString(data.out_dir) ?? outDir,
      verdict: asString(summary.verdict) ?? "",
      confidence: asNumber(summary.confidence),
      shotCount: asNumber(summary.shots),
      duration: asNumber(summary.duration),
      vlmNote: asString(summary.vlm),
      shots,
      lowConfidence,
      artifacts,
    },
  };
}

/** Whether a shot is worth highlighting in the table. */
export function isLowConfidenceShot(
  shot: ReaVideoBreakdownShot,
  lowConfidence: readonly string[],
): boolean {
  if (lowConfidence.includes(shot.id)) return true;
  return (
    shot.confidence !== undefined && shot.confidence < LOW_CONFIDENCE_THRESHOLD
  );
}

/** A job as listed by `list_jobs`. */
export interface ReaVideoJobListEntry {
  /** Job id, usable with `getReaVideoJob` and `cancelReaVideoJob`. */
  id: string;
  /** Output directory of the job. */
  outDir: string;
  /** Video the job broke down, when the tool knows it. */
  video?: string;
  /** Current state. */
  status: ReaVideoJobStatus;
  /**
   * When the job started, in epoch seconds.
   *
   * The tool reports it, but older builds did not, so it stays optional: a
   * job without a timestamp is still usable, it just cannot be ordered.
   */
  started?: number;
  /** When the job finished, in epoch seconds, when the tool reports it. */
  finished?: number;
}

/** List the background breakdowns the tool remembers. */
export async function listReaVideoJobs(
  entry: ReaVideoEntry,
): Promise<ReaVideoJobListEntry[]> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: LIST_JOBS_TOOL,
      payload: {},
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result?.ok || !result.data) return [];
  const raw = result.data.jobs;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): ReaVideoJobListEntry[] => {
    const job = asRecord(item);
    const id = asString(job.job_id) ?? asString(job.id);
    if (!id) return [];
    const status = asString(job.status);
    return [
      {
        id,
        outDir: asString(job.out_dir) ?? asString(job.out) ?? "",
        video: asString(job.video),
        started: asNumber(job.started),
        finished: asNumber(job.finished),
        status:
          status === "running" ||
          status === "completed" ||
          status === "failed" ||
          status === "cancelled"
            ? status
            : "unknown",
      },
    ];
  });
}

/**
 * Stop a running breakdown.
 *
 * The tool kills the child process, so the files already written stay as they
 * are — a later run may reuse the partial output. The UI says so explicitly
 * instead of promising a clean cancellation.
 */
export async function cancelReaVideoJob(
  entry: ReaVideoEntry,
  jobId: string,
): Promise<ReaVideoResult<{
  jobId: string;
  status: ReaVideoJobStatus;
}> | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: CANCEL_JOB_TOOL,
      payload: { job_id: jobId },
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result || !result.ok || !result.data) return asFailure(result);
  const status = asString(result.data.status);
  return {
    ...result,
    data: {
      jobId: asString(result.data.job_id) ?? jobId,
      status:
        status === "cancelled" ||
        status === "running" ||
        status === "completed" ||
        status === "failed"
          ? status
          : "unknown",
    },
  };
}

/**
 * List the files of a breakdown pack.
 *
 * `breakdown.json` holds hundreds of thousands of characters and must not be
 * read whole; this gives the cheap index (file + rough token count) so the
 * caller can pick one topic.
 */
export async function listReaVideoPack(
  entry: ReaVideoEntry,
  outDir: string,
): Promise<ReaVideoResult<ReaVideoPackFile[]> | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: LIST_PACK_TOOL,
      payload: { out_dir: outDir },
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result || !result.ok || !result.data) return asFailure(result);
  const raw = result.data.files;
  const files = Array.isArray(raw)
    ? raw.flatMap((item): ReaVideoPackFile[] => {
        // The tool may report a bare path or a {topic, tokens} pair.
        const file =
          typeof item === "string" ? { topic: item } : asRecord(item);
        const topic = asString(file.topic) ?? asString(file.path);
        if (!topic) return [];
        const tokens =
          asNumber(file.tokens) ??
          asNumber(file.approx_tokens) ??
          asNumber(file.token);
        return [{ topic, tokens }];
      })
    : [];
  return { ...result, data: files };
}

/** One file read out of a breakdown pack. */
export interface ReaVideoPackContent {
  /** Absolute path of the file on disk. */
  path: string;
  /** Markdown content of the file. */
  content: string;
  /** Character count, as reported by the tool. */
  chars: number;
}

/** Read one topic of a breakdown pack (`VIDEO.md`, `video/timeline.md`, …). */
export async function getReaVideoPackFile(
  entry: ReaVideoEntry,
  outDir: string,
  topic = "VIDEO.md",
): Promise<ReaVideoResult<ReaVideoPackContent> | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: GET_PACK_TOOL,
      payload: { out_dir: outDir, topic },
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result || !result.ok || !result.data) return asFailure(result);
  const data = result.data;
  const content = typeof data.content === "string" ? data.content : "";
  return {
    ...result,
    data: {
      path: asString(data.path) ?? "",
      content,
      chars: asNumber(data.chars) ?? content.length,
    },
  };
}

/** The machine's readiness, as reported by `capabilities`. */
export interface ReaVideoCapabilities {
  /** `ffmpeg` is on PATH. */
  ffmpeg: boolean;
  /** `ffprobe` is on PATH. */
  ffprobe: boolean;
  /** The stricter `require_tools()` check passed. */
  mediaTools: boolean;
  /** OCR backend importable. */
  ocr: boolean;
  /** Speech recognition importable (the `.[asr]` extra). */
  asr: boolean;
  /** A VLM is configured. */
  vlm: boolean;
  /** Name of the configured VLM, when any. */
  vlmModel?: string;
  /** Why the VLM is unusable, when the tool knows. */
  vlmError?: string;
  /** Python version the MCP server runs on. */
  python?: string;
}

/** A pip install can download large wheels; give it a much longer budget than a probe. */
export const REA_VIDEO_INSTALL_TIMEOUT_MS = 15 * 60_000;

/**
 * Outcome of installing rea-video's optional OCR / ASR extras.
 *
 * `kind` keeps "the component is too old to have this tool" distinct from an
 * ordinary install failure: the two need opposite next steps (upgrade vs.
 * retry / run the pip command), so one bare `error` string cannot carry them.
 */
export type ReaVideoInstallOutcome = {
  ok: boolean;
  /**
   * `stale-component` = the component does not know `install_extras`, and no
   * upgrade could be performed. `upgrade-failed` = the component was too old
   * and the upgrade itself failed, so the install never ran.
   */
  kind?: "stale-component" | "upgrade-failed" | "failed";
  error?: string;
  /**
   * The rea-video revision that answered, when it could be read.
   *
   * "This copy is out of date" is only actionable next to the number: the
   * user needs to compare it with the revision the build expects to tell a
   * lagging version lock (a component-side problem) from a local install that
   * never took (a local problem).
   */
  componentVersion?: string;
};

/**
 * Whether an error text is the MCP SDK's "tool does not exist" failure.
 *
 * The old component never returns a structured `{"ok": false, "error": …}`:
 * the MCP SDK raises `ToolError("Unknown tool: install_extras")`, which the
 * shell forwards as free text. Both the tool name and the `Unknown tool`
 * phrase must be present — a pip error mentioning either alone is not stale.
 */
export function isStaleComponentError(text: string): boolean {
  return /unknown\s+tool/i.test(text) && /install_extras/.test(text);
}

/**
 * Install rea-video's optional OCR / ASR extras in its own Python environment.
 *
 * The tool is exposed by rea-video itself (not the desktop shell): its MCP
 * server runs on the component's interpreter, so `sys.executable` targets the
 * right venv. A copy of the component from before `83011c0` does not have this
 * tool — the MCP SDK reports an `Unknown tool` error, which we classify as
 * `stale-component` so the caller upgrades instead of printing a pip command
 * that cannot help.
 *
 * `kind: "stale-component"` is about **the copy that answered**, not about the
 * managed revision: the version lock here (`f3665d0`) does have the tool.
 *
 * This is deliberately a single attempt. The upgrade-and-retry recovery lives
 * in {@link installReaVideoExtrasWithUpgrade} — two nested recovery paths meant
 * the outer one never saw the failure it exists to handle.
 */
export async function installReaVideoExtras(
  entry: ReaVideoEntry,
  extras: string,
): Promise<ReaVideoInstallOutcome> {
  const result = await callInstallExtras(entry, extras);
  if (result.ok) return { ok: true };
  if (!result.error)
    return { ok: false, kind: "failed", error: "install failed" };
  return isStaleComponentError(result.error)
    ? { ok: false, kind: "stale-component", error: result.error }
    : { ok: false, kind: "failed", error: result.error };
}

/** One `install_extras` attempt, before classification. */
async function callInstallExtras(
  entry: ReaVideoEntry,
  extras: string,
): Promise<{ ok: boolean; error?: string }> {
  // Preferred path: the shell downloads the verified extras archive from the
  // private distribution point with the server-provided read-only token and
  // unpacks it into the managed component. No pip, no public index, no PEP 668.
  // Only the shell-managed copy has a component directory to unpack into; a
  // manual checkout still goes through its own `install_extras` tool below.
  const bridge = getDesktopBridge()?.externalApps;
  if (entry.source !== "manual" && bridge?.installReaVideoExtras) {
    try {
      const installed = await bridge.installReaVideoExtras(getAuthToken());
      if (installed.ok) {
        // The MCP session caches the module list at process start: without a
        // close, the next capabilities probe still reports the old modules.
        await closeExternalAppSession(entry.id).catch(() => undefined);
        return { ok: true };
      }
      if (
        installed.errorCode === "NO_COMPONENT" ||
        installed.errorCode === "NO_COORDINATES"
      ) {
        // Structural problem the MCP fallback cannot fix either.
        return { ok: false, error: installed.message || installed.errorCode };
      }
      // A download/extract failure is worth one try through the old tool: an
      // older shell may still have a working pip path on this machine.
    } catch {
      // Bridge without the channel, or a transport error — fall through.
    }
  }

  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: "install_extras",
      payload: { extras },
      timeoutMs: REA_VIDEO_INSTALL_TIMEOUT_MS,
    }),
  );
  if (result?.ok) return { ok: true };
  return { ok: false, error: result?.error || result?.code || "" };
}

/**
 * What the dialog can tell about the copy behind an entry.
 *
 * Only the shell-managed component carries a revision the renderer can name;
 * a manual checkout does not, and saying "version unknown" is more useful than
 * a number invented from a missing field.
 */
export function describeReaVideoEntry(entry: ReaVideoEntry | null): {
  source: "managed" | "manual" | "none";
  version: string;
} {
  if (!entry) return { source: "none", version: "" };
  return {
    source: entry.source === "manual" ? "manual" : "managed",
    version: entry.version ?? "",
  };
}

/**
 * Install the managed rea-video component, then make the new code serve calls.
 *
 * Two steps, both required, and both were missing:
 *
 * 1. `installManaged` puts the revision the build expects on disk.
 * 2. The shell's MCP session is **closed**. A cached session keeps its server
 *    process alive (see `ExternalAppManager.sessionFor`), so the old process
 *    would keep serving the old `rea_video` package — a capability probe right
 *    after an upgrade would report exactly what it reported before, and the
 *    user would conclude the upgrade failed (B3).
 *
 * Resolves to the install state. A caller that gets `ready` back may retry the
 * extras install; anything else carries its own message.
 */
export async function upgradeReaVideoComponent(): Promise<ManagedComponentInstallState> {
  const bridge = getDesktopBridge()?.externalApps;
  if (!bridge?.installManaged) {
    // Nothing to install with (an older shell, or not the desktop app). Say so
    // in the shape the caller already renders.
    return {
      id: "rea-video",
      state: "failed",
      progress: null,
      partId: null,
      errorCode: "UNSUPPORTED",
      message: "component install is not available in this shell",
    };
  }
  const state = await bridge.installManaged("rea-video", getAuthToken());
  if (state.state === "ready") await closeReaVideoSessions();
  return state;
}

/**
 * Drop the shell's live session(s) for rea-video.
 *
 * Both ids are asked for: the registration (`managed-rea-video`) and the bare
 * component id, because which one the shell keyed the session under depends on
 * the entry that was used. A manually configured entry has its own id, so it
 * is included when the caller names one. Closing an unknown id is a no-op.
 */
export async function closeReaVideoSessions(
  entry?: ReaVideoEntry,
): Promise<void> {
  const ids = new Set(["managed-rea-video", "rea-video"]);
  if (entry?.id) ids.add(entry.id);
  await Promise.all([...ids].map((id) => closeExternalAppSession(id)));
}

/**
 * The result of "install the extras, upgrading the component first if the
 * copy that answered did not know the tool".
 *
 * `upgraded` tells the caller whether a component upgrade happened, so it can
 * re-resolve the entry (the entry id and the reported version both change)
 * before probing again.
 */
export interface ReaVideoExtrasInstallOutcome extends ReaVideoInstallOutcome {
  /** True when the managed component was re-downloaded during this call. */
  upgraded?: boolean;
  /** The revision the *previous* copy reported, when it was readable. */
  previousVersion?: string;
}

/**
 * Install the OCR / ASR extras, upgrading an out-of-date component first.
 *
 * A component from before `83011c0` has no `install_extras` tool, so the MCP
 * SDK answers "Unknown tool" and nothing else happens. Telling the user to
 * "upgrade and retry" left them with a button that did nothing on the next
 * click too. This does the upgrade itself, then retries the very same call —
 * the component behind the version lock does have the tool.
 *
 * The retry is attempted **once**, and only for a `stale-component` failure:
 * a pip failure is not a version problem, and looping on it would just
 * re-download the component for nothing.
 */
export async function installReaVideoExtrasWithUpgrade(
  entry: ReaVideoEntry,
  extras: string,
): Promise<ReaVideoExtrasInstallOutcome> {
  const first = await installReaVideoExtras(entry, extras);
  if (first.ok || first.kind !== "stale-component") return first;

  // Record which revision failed, so the caller can show the number instead
  // of a claim (`f3665d0` is what the lock expects).
  const previousVersion = entry.version;
  const component = await upgradeReaVideoComponent();
  if (component.state !== "ready") {
    // The component never reached the lock, so it was never installed over —
    // the copy that failed is still the one answering. Say that, rather than
    // repeating a verdict the caller cannot act on.
    return {
      ok: false,
      kind: "upgrade-failed",
      upgraded: false,
      previousVersion,
      error: component.message || first.error,
      componentVersion: previousVersion,
    };
  }

  // The upgrade replaced the code under the entry. Two things have to follow
  // or the retry hits the same missing tool: the live MCP session must go (the
  // old process loaded the old package at handshake time), and the entry must
  // be re-resolved — a manual copy that shadowed the component is not what is
  // on disk now.
  await closeReaVideoSessions();
  const resolution = await loadReaVideoEntryState();
  const target: ReaVideoEntry = resolution.entry ?? {
    ...entry,
    source: "managed",
  };
  const retried = await installReaVideoExtras(target, extras);
  return {
    ...retried,
    upgraded: true,
    previousVersion,
    // Name the revision that answered the retry: after an upgrade that is the
    // newly installed one, and it is what makes "still out of date" checkable.
    componentVersion:
      retried.componentVersion || resolution.managedVersion || previousVersion,
  };
}

/**
 * Read what this machine can do.
 *
 * An uninstalled `.[asr]` extra is the common case: the tool then reports
 * `asr: false` and a breakdown silently produces no speech timeline. Surfacing
 * it stops users from reading that as a bug.
 */
export async function getReaVideoCapabilities(
  entry: ReaVideoEntry,
): Promise<ReaVideoCapabilities | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: CAPABILITIES_TOOL,
      payload: {},
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  if (!result?.ok || !result.data) return null;
  const data = result.data;
  const flag = (value: unknown): boolean => value === true;
  return {
    ffmpeg: flag(data.ffmpeg),
    ffprobe: flag(data.ffprobe),
    mediaTools: flag(data.media_tools),
    ocr: flag(data.ocr),
    asr: flag(data.asr),
    vlm: flag(data.vlm),
    vlmModel: asString(data.vlm_model),
    vlmError: asString(data.vlm_error),
    python: asString(data.python),
  };
}

/**
 * Probe capabilities with a fresh MCP process.
 *
 * The shell reads the server's active model only when it starts a session and
 * injects it as `REA_VLM_*`. A session opened before the user configured
 * new-api keeps that missing environment, so a plain `capabilities` call on a
 * cached session reports the old answer no matter how many times "check again"
 * is pressed. Dropping the session first makes the probe re-read the model.
 */
export async function refreshReaVideoCapabilities(
  entry: ReaVideoEntry,
): Promise<ReaVideoCapabilities | null> {
  await closeReaVideoSessions(entry);
  return getReaVideoCapabilities(entry);
}

/**
 * Export a finished breakdown as the studio's structured `storyboard.json`.
 *
 * This is the bridge for the storyboard handoff: rea-video already knows the
 * per-shot facts (duration, frame size, camera, cut points) and writes them
 * in the shape the studio's locked-storyboard reader accepts, so the studio
 * can skip its planner instead of re-guessing the shot list from one line of
 * prose.
 *
 * rea-video writes under the studio's `output/` tree (it knows the studio
 * root from its own preferences) and reports the absolute path back. The
 * caller MUST check that path before using it, so a tool that wrote outside
 * the studio tree never reaches the studio as `storyboard_path`.
 *
 * Returns null on any failure: a missing tool on an older rea-video, a read
 * error, or a shell failure. The handoff degrades to text-only in that case,
 * so an export problem never fails the whole handoff.
 */
export async function exportReaVideoStoryboard(
  entry: ReaVideoEntry,
  outDir: string,
  /**
   * The product the user picked for a commerce remake.
   *
   * rea-video writes it into the locked storyboard's `reference_design.object_reference`
   * and ships the photo paths alongside, so the studio binds the product to
   * every shot instead of guessing one. Omitted for a plain remake.
   */
  product?: StoryboardExportProduct,
): Promise<string | null> {
  if (!outDir) return null;
  try {
    const result = unwrapReaVideoResult(
      await invokeExternalApp(entry.id, {
        tool: STORYBOARD_EXPORT_TOOL,
        payload: {
          out_dir: outDir,
          ...(product ? { product } : {}),
        },
        timeoutMs: REA_VIDEO_TIMEOUT_MS,
      }),
    );
    if (!result?.ok) return null;
    const data = result.data ?? {};
    return asString(data.path) ?? asString(data.output_path) ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether a path is an absolute `storyboard.json` inside a studio `output/`
 * tree. The studio refuses storyboards elsewhere, so a path that fails this
 * check is treated as a failed export and the handoff falls back to text.
 */
export function isStudioStoryboardPath(path: string): boolean {
  if (!path) return false;
  const value = path.replace(/\\/g, "/").trim();
  if (!value.toLowerCase().endsWith("/storyboard.json")) return false;
  // Windows drive roots (C:/…) and UNC/paths starting with / both count.
  if (!/^[a-z]:\//i.test(value) && !value.startsWith("/")) return false;
  const parts = value.split("/").filter(Boolean);
  const output = parts.lastIndexOf("output");
  // Must have a segment after `output` (the run dir) and the file itself.
  return output >= 1 && parts.length - output >= 3;
}
