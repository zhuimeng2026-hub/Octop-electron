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
  installManagedComponent,
  invokeExternalApp,
  listExternalApps,
  listManagedComponents,
} from "./externalApps";
import { isUsableExternalApp } from "../utils/externalAppPath";
import type {
  ExternalAppEntry,
  ExternalAppInvokeResult,
  ManagedComponentInfo,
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
  return { id: match.id, name: match.name, path: match.path };
}

/**
 * How a rea-video install serves a call, decided in one place.
 *
 * The dialog needs more than "there is an entry": it has to say *which* copy
 * is running, whether a manual copy is hiding the managed one, and whether
 * the copy on disk is the version the shell locks. Deciding that in the page
 * (and again in the shell) is how the deadlock happened: a manual entry
 * shadowed the managed component, no upgrade was offered, and the page kept
 * reporting "not installed" with no way out.
 *
 * The verdicts, in the order they are decided:
 *
 * - `managed` — the managed component serves, at the locked version, unshadowed.
 * - `manual-shadow` — a healthy manual entry serves while a managed one is
 *   ready. It may be any version, so an upgrade has to stay reachable.
 * - `stale` — the managed component is installed at a version other than the
 *   lock. Its tools are whatever that build has; `install_extras` may not
 *   exist at all.
 * - `missing` — nothing usable is installed.
 */
export type ReaVideoVerdict = "managed" | "manual-shadow" | "stale" | "missing";

/** Which rea-video install actually answers a call, and why. */
export interface ReaVideoResolution {
  /** The entry that serves calls, or null when nothing can. */
  entry: ReaVideoEntry | null;
  /** The verdict above. */
  verdict: ReaVideoVerdict;
  /**
   * The manual entry that takes precedence over the managed component.
   *
   * Present for `manual-shadow`. A manual entry whose directory is gone is
   * not it: the shell skips a broken entry, so it hides nothing.
   */
  manual: ReaVideoEntry | null;
  /** Every healthy manual rea-video entry, shadowing or not. */
  manualEntries: ReaVideoEntry[];
  /** Version of the managed component on disk, as the shell reports it. */
  managedVersion: string;
  /** Version the shell locks (the manifest's `version`). */
  expectedVersion: string;
  /** The shell has a managed component ready to serve. */
  managedReady: boolean;
  /**
   * The shell-managed copy is older than the lock, or absent.
   *
   * A stale copy is *not* the same as "the component lacks the tool": the
   * locked build has the tool, so the fix is an upgrade, not a capability
   * reassignment.
   */
  needsUpgrade: boolean;
}

/** The entry id the shell registers a managed component under. */
export const MANAGED_REA_VIDEO_ENTRY_ID = "managed-rea-video";

function toReaVideoEntry(entry: ExternalAppEntry): ReaVideoEntry {
  return { id: entry.id, name: entry.name, path: entry.path };
}

/**
 * Whether an entry is the shell-managed component rather than a manual copy.
 *
 * The two are different code even when they serve the same feature, and the
 * page has to tell them apart: the managed one is what an upgrade replaces,
 * the manual one is what the user has to remove. The managed entry carries
 * the id the shell registers it under, so the id is the identity.
 */
export function isManagedReaVideoEntry(entry: ReaVideoEntry): boolean {
  return entry.id === MANAGED_REA_VIDEO_ENTRY_ID;
}

/**
 * Resolve which rea-video serves calls, from both sources the shell has.
 *
 * Reads no state: the caller passes what the shell reported, so the same
 * function answers the question in the page, in a test, and in the shell.
 */
export function resolveReaVideoSource(input: {
  entries: readonly ExternalAppEntry[];
  managed: readonly ManagedComponentInfo[];
}): ReaVideoResolution {
  const manualEntries = input.entries
    .filter((entry) => entry.kind === "mcp" && isUsableExternalApp(entry))
    .filter(
      (entry) =>
        entry.path.toLowerCase().includes("rea-video") ||
        entry.name.toLowerCase().includes("rea-video") ||
        entry.name.toLowerCase().includes("视频拆解"),
    )
    .map(toReaVideoEntry);

  const component = input.managed.find((item) => item.id.includes("rea-video"));
  const managedReady = component?.state === "ready";
  const managedVersion = component?.version ?? "";
  const expectedVersion = component?.expectedVersion ?? "";
  const managedEntry: ReaVideoEntry | null =
    managedReady && component
      ? {
          id: component.entryId ?? MANAGED_REA_VIDEO_ENTRY_ID,
          name: "rea-video",
          path: "",
        }
      : null;

  // A version the shell cannot name (an old shell, a developer checkout)
  // proves nothing either way; only a named version that differs from the
  // lock is a stale install.
  const needsUpgrade = !managedReady
    ? true
    : Boolean(
        managedVersion && expectedVersion && managedVersion !== expectedVersion,
      );

  const manual = manualEntries[0] ?? null;
  // The manual entry serves whenever it validates — that is the shell's own
  // precedence, and the page must not pretend otherwise.
  const entry = manual ?? managedEntry;
  let verdict: ReaVideoVerdict;
  if (manual) verdict = "manual-shadow";
  else if (!managedEntry) verdict = "missing";
  else verdict = needsUpgrade ? "stale" : "managed";

  return {
    entry,
    verdict,
    manual,
    manualEntries,
    managedVersion,
    expectedVersion,
    managedReady,
    needsUpgrade,
  };
}

/** Load the configured rea-video entry, or null when none is set up. */
export async function loadReaVideoEntry(): Promise<ReaVideoEntry | null> {
  try {
    const [entries, managed] = await Promise.all([
      listExternalApps(),
      listManagedComponents(),
    ]);
    return resolveReaVideoSource({ entries, managed }).entry;
  } catch {
    // A failed load must not break the sidebar; the entry stays absent.
    return null;
  }
}

/**
 * Load which rea-video serves calls, with the reason.
 *
 * {@link loadReaVideoEntry} keeps its old contract for every caller that
 * only needs an entry; this is the richer one the environment panel uses.
 */
export async function loadReaVideoResolution(): Promise<ReaVideoResolution> {
  try {
    const [entries, managed] = await Promise.all([
      listExternalApps(),
      listManagedComponents(),
    ]);
    return resolveReaVideoSource({ entries, managed });
  } catch {
    return resolveReaVideoSource({ entries: [], managed: [] });
  }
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
  /** Version of the component that answered, when the shell knows it. */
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
 * right venv. Older components do not have this tool — the MCP SDK reports an
 * `Unknown tool` error, which we classify as `stale-component` so the caller
 * offers an upgrade instead of a useless pip command.
 */
export async function installReaVideoExtras(
  entry: ReaVideoEntry,
  extras: string,
): Promise<ReaVideoInstallOutcome> {
  const result = await callInstallExtras(entry, extras);
  if (result.ok) return { ok: true };
  if (!result.error)
    return { ok: false, kind: "failed", error: "install failed" };
  const error = result.error;
  if (!isStaleComponentError(error)) {
    return { ok: false, kind: "failed", error };
  }
  // The component on disk is older than the version lock, so it never had
  // this tool. Telling the user to "upgrade and retry" leaves them stuck:
  // the locked build *does* have the tool, so the install can just be
  // performed now. Only the entry that answered is replaced — a manual copy
  // is left alone, because it is the user's own checkout.
  const restored = await restoreManagedComponent(entry);
  if (!restored.ok) {
    return { ok: false, kind: "upgrade-failed", error: restored.error };
  }
  const retried = await callInstallExtras(restored.entry, extras);
  if (retried.ok) return { ok: true };
  const retryError = retried.error || "install failed";
  return isStaleComponentError(retryError)
    ? {
        ok: false,
        kind: "stale-component",
        error: retryError,
        componentVersion: restored.version,
      }
    : { ok: false, kind: "failed", error: retryError };
}

/** One `install_extras` attempt, before classification. */
async function callInstallExtras(
  entry: ReaVideoEntry,
  extras: string,
): Promise<{ ok: boolean; error?: string }> {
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
 * Put the managed component at the locked version and retry against it.
 *
 * The upgrade is the same path the "一键安装" button takes: download the
 * component the shell locks, drop the live MCP session so the next call
 * starts the new code, then resolve the entry again. Nothing here assumes
 * the upgrade was needed — a lock that is already in place makes the install
 * a no-op and the retry runs against the existing component.
 */
async function restoreManagedComponent(
  current: ReaVideoEntry,
): Promise<
  | { ok: true; entry: ReaVideoEntry; version: string }
  | { ok: false; error: string }
> {
  const installed = await installManagedComponent("rea-video");
  if (!installed) {
    return {
      ok: false,
      error:
        "the desktop shell cannot install managed components; upgrade rea-video manually",
    };
  }
  if (installed.state !== "ready") {
    return {
      ok: false,
      error:
        installed.message || `component upgrade failed (${installed.state})`,
    };
  }
  // The old server process loaded the old code at handshake time; without
  // dropping it the retry would hit the same missing tool.
  await closeExternalAppSession(current.id);
  await closeExternalAppSession(MANAGED_REA_VIDEO_ENTRY_ID);
  const resolution = await loadReaVideoResolution();
  if (!resolution.entry) {
    return { ok: false, error: "no rea-video component after the upgrade" };
  }
  return {
    ok: true,
    entry: resolution.entry,
    version: resolution.managedVersion || resolution.expectedVersion,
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
): Promise<string | null> {
  if (!outDir) return null;
  try {
    const result = unwrapReaVideoResult(
      await invokeExternalApp(entry.id, {
        tool: STORYBOARD_EXPORT_TOOL,
        payload: { out_dir: outDir },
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
