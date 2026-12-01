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

import { invokeExternalApp, listExternalApps } from "./externalApps";
import type {
  ExternalAppEntry,
  ExternalAppInvokeResult,
} from "../utils/desktopBridge";

/** The tool that starts a background breakdown. */
export const START_BREAKDOWN_TOOL = "start_breakdown";

/** The tool that polls a background breakdown. */
export const GET_JOB_TOOL = "get_job";

/** The tool that reports what this machine can do (ffmpeg, OCR, ASR, VLM). */
export const CAPABILITIES_TOOL = "capabilities";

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
 */
export function findReaVideoEntry(
  entries: ExternalAppEntry[],
): ReaVideoEntry | null {
  const candidates = entries.filter(
    (entry) => entry.kind === "mcp" && entry.enabled,
  );
  const match =
    candidates.find((entry) =>
      entry.path.toLowerCase().includes("rea-video"),
    ) ??
    candidates.find((entry) =>
      entry.name.toLowerCase().includes("rea-video"),
    ) ??
    candidates.find((entry) =>
      entry.name.toLowerCase().includes("视频拆解"),
    );
  if (!match) return null;
  return { id: match.id, name: match.name, path: match.path };
}

/** Load the configured rea-video entry, or null when none is set up. */
export async function loadReaVideoEntry(): Promise<ReaVideoEntry | null> {
  try {
    return findReaVideoEntry(await listExternalApps());
  } catch {
    // A failed load must not break the sidebar; the entry stays absent.
    return null;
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
  return {
    ok: result.ok,
    op: "",
    error: result.ok ? undefined : result.message,
  };
}

/** The status of a background breakdown. */
export type ReaVideoJobStatus =
  | "running"
  | "completed"
  | "failed"
  | "unknown";

/** The state of a background breakdown, as reported by `get_job`. */
export interface ReaVideoJob {
  /** The job id returned by `start_breakdown`. */
  id: string;
  /** Where the breakdown writes its output. */
  outDir: string;
  /** Current state. */
  status: ReaVideoJobStatus;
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
  options?: { outDir?: string; lang?: string; vlm?: boolean },
): Promise<ReaVideoJob | null> {
  const payload: Record<string, unknown> = {
    video_path: videoPath,
    lang: options?.lang ?? "zh",
    vlm: options?.vlm ?? false,
  };
  if (options?.outDir) payload.out_dir = options.outDir;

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
  const status: ReaVideoJobStatus =
    rawStatus === "running" ||
    rawStatus === "completed" ||
    rawStatus === "failed"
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
  return {
    id: jobId,
    outDir,
    status,
    summary:
      typeof data.summary === "string"
        ? data.summary
        : data.summary
          ? JSON.stringify(data.summary)
          : undefined,
    error: typeof data.error === "string" ? data.error : undefined,
  };
}

/** What this machine can do: ffmpeg, OCR, ASR, VLM. */
export async function getReaVideoCapabilities(
  entry: ReaVideoEntry,
): Promise<Record<string, unknown> | null> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: CAPABILITIES_TOOL,
      payload: {},
      timeoutMs: REA_VIDEO_TIMEOUT_MS,
    }),
  );
  return result?.ok ? (result.data ?? {}) : null;
}
