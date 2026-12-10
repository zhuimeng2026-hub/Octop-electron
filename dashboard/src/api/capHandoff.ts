/**
 * The handoff from a rea-video breakdown to a Capsule Cinema workspace.
 *
 * The two tools speak different contracts:
 *
 * - rea-video writes a *breakdown package* — `breakdown.json`, `VIDEO.md`,
 *   `shots/`, `stems/` — under its own `out/` tree.
 * - Capsule Cinema renders inside its own `output/` tree, and a directory is
 *   only a re-renderable workspace when it carries a `storyboard.json`
 *   (the studio reads the shot order and the voice-over paths from there).
 *
 * So the bridge is not a file copy: it asks the studio to turn the breakdown
 * into a storyboard, which lands a real workspace under the studio's
 * `output/`, and that workspace is what the re-render dialog can then pick.
 *
 * The studio's own `remake_reference.py` covers the *remake* route — it
 * rebuilds the video shot by shot and never writes a `storyboard.json`, so
 * it is not a workspace the re-render dialog can use. The storyboard route
 * (`produce_video` with `storyboard_only`) is the one that produces one.
 */

import { invokeExternalApp } from "./externalApps";
import type { ExternalAppInvokeResult } from "../utils/desktopBridge";
import { getDesktopBridge } from "../utils/desktopBridge";
import {
  loadCapsuleCinemaEntry,
  type CapsuleCinemaEntry,
} from "./capsuleCinema";
import {
  loadReaVideoEntry,
  exportReaVideoStoryboard,
  isStudioStoryboardPath,
  type StoryboardExportProduct,
} from "./reaVideo";

/**
 * The studio tool that turns a requirement into a shot list.
 *
 * With `storyboard_only` it writes the workspace and the storyboard but
 * generates no media, so it calls no paid provider.
 */
const PRODUCE_VIDEO_TOOL = "produce_video";

/**
 * How long the studio may take to plan a storyboard.
 *
 * The studio allows an hour for the same step; the planning call itself is
 * much shorter, but a slow model must not look like a hang.
 */
export const STORYBOARD_TIMEOUT_MS = 900_000;

/** The outcome of one handoff attempt. */
export interface CapsuleHandoffResult {
  /** Whether the studio produced a workspace. */
  ok: boolean;
  /**
   * The workspace directory, when the studio reported one.
   *
   * Absolute, and inside the studio's own `output/` tree.
   */
  workspaceDir: string;
  /**
   * The id of the external application that served the studio.
   *
   * The shell keys every studio call by this id, so the caller needs it to
   * read the storyboard back or regenerate a single scene.
   */
  appId?: string;
  /** The studio's error message, when it reported one. */
  error?: string;
}

/**
 * Read the workspace out of a studio result.
 *
 * The studio wraps its payload in an envelope, and the workspace can appear
 * under more than one key depending on which branch ran, so every known
 * spelling is tried before giving up.
 *
 * The path alone is not proof of success: the studio reports the workspace it
 * created even when the run failed (planning needs an LLM, and the machine
 * may not have one configured). The caller checks the outcome separately.
 */
export function readWorkspaceDir(
  result: ExternalAppInvokeResult | null,
): string {
  const raw = result?.data;
  if (!raw || typeof raw !== "object") return "";
  const outer = raw as Record<string, unknown>;
  const inner =
    outer.data && typeof outer.data === "object"
      ? (outer.data as Record<string, unknown>)
      : {};
  for (const value of [
    inner.workspace_dir,
    inner.workspaceDir,
    outer.workspace_dir,
    outer.workspaceDir,
    outer.output_dir,
    inner.output_dir,
  ]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/**
 * Whether the studio reported the handoff as successful.
 *
 * The studio's envelope carries `ok` at the top level, and its payload
 * carries `success` for the run itself. Both must hold: the studio reports a
 * failed run with a workspace path anyway, so reading only the path would
 * hand the user a workspace with no storyboard in it.
 */
export function readHandoffOk(result: ExternalAppInvokeResult | null): boolean {
  const raw = result?.data;
  if (!raw || typeof raw !== "object") return false;
  const outer = raw as Record<string, unknown>;
  if (outer.ok === false) return false;
  const inner =
    outer.data && typeof outer.data === "object"
      ? (outer.data as Record<string, unknown>)
      : null;
  // A payload that reports its own failure is a failed run, whatever the
  // transport said.
  if (inner && inner.success === false) return false;
  if (outer.success === false) return false;
  return true;
}

/** Read the studio's error message out of a result, if it reported one. */
export function readHandoffError(
  result: ExternalAppInvokeResult | null,
): string {
  const raw = result?.data;
  if (!raw || typeof raw !== "object") {
    return result?.ok ? "" : result?.message ?? "";
  }
  const outer = raw as Record<string, unknown>;
  if (outer.ok === true) return "";
  const error = outer.error;
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  const issues = Array.isArray(outer.issues) ? outer.issues : [];
  for (const issue of issues) {
    if (issue && typeof issue === "object") {
      const message = (issue as Record<string, unknown>).message;
      if (typeof message === "string" && message.trim()) return message.trim();
    }
  }
  return result?.ok ? "" : result?.message ?? "";
}

/**
 * Turn a finished breakdown into a Capsule Cinema workspace.
 *
 * The breakdown's own verdict — how each shot was made — becomes the
 * requirement the studio plans against, so the storyboard it writes follows
 * the source video instead of inventing a new one.
 *
 * The studio decides whether the handoff worked; this only reports it.
 */
export async function handoffBreakdownToStudio(
  entry: CapsuleCinemaEntry,
  input: {
    /** The breakdown verdict, as text. */
    verdict: string;
    /** Target length of the new video, in seconds. */
    targetDuration?: number;
    /** Aspect ratio of the source, e.g. `9:16`. */
    aspectRatio?: string;
    /**
     * Absolute path of a locked storyboard.json under the studio output tree.
     * When present the studio reads the per-shot facts instead of planning
     * the shot list from the verdict text.
     */
    storyboardPath?: string;
  },
): Promise<CapsuleHandoffResult> {
  const result = await invokeExternalApp(entry.id, {
    tool: PRODUCE_VIDEO_TOOL,
    payload: {
      requirements: input.verdict,
      // The cheapest route: the studio writes the shot list and the
      // workspace, and generates no media at all.
      storyboard_only: true,
      ...(input.storyboardPath
        ? { storyboard_path: input.storyboardPath }
        : {}),
      ...(input.targetDuration
        ? { target_duration: Math.round(input.targetDuration) }
        : {}),
      ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
    },
    timeoutMs: STORYBOARD_TIMEOUT_MS,
  });
  const workspaceDir = readWorkspaceDir(result);
  if (!readHandoffOk(result) || !workspaceDir) {
    return {
      ok: false,
      workspaceDir: "",
      error: readHandoffError(result),
    };
  }
  // The studio reports the directory it created even when the run failed, so
  // the directory is checked before it is called a workspace: without a
  // storyboard in it, the re-render would fail later.
  const bridge = getDesktopBridge()?.capsuleWorkspaces;
  if (bridge) {
    const usable = await bridge
      .check(entry.id, workspaceDir)
      .catch(() => false);
    if (!usable) {
      return {
        ok: false,
        workspaceDir: "",
        error: "WORKSPACE_INCOMPLETE",
      };
    }
  }
  return { ok: true, workspaceDir, appId: entry.id, error: "" };
}

/**
 * What a breakdown hands over to the re-render dialog.
 *
 * The remake project is the executable artifact: it carries the source
 * video, so the dialog opens the local editor and renders it there without
 * a paid call. The studio's shot list is the fallback — it plans a new
 * video from the breakdown, but it carries no clips until they are
 * generated, so it can only be rendered after that.
 */
export interface BreakdownHandoff {
  /** Which artifact was handed over. */
  kind: "remake" | "studio";
  /** The directory the re-render dialog should open. */
  workspaceDir: string;
}

/** Pick the artifact a breakdown leaves to the re-render dialog. */
export function pickBreakdownHandoff(
  remakeDirectory: string,
  studioWorkspaceDir: string,
): BreakdownHandoff | null {
  const remake = remakeDirectory.trim();
  if (remake) return { kind: "remake", workspaceDir: remake };
  const studio = studioWorkspaceDir.trim();
  if (studio) return { kind: "studio", workspaceDir: studio };
  return null;
}

/**
 * Hand a breakdown over to the studio and report the new workspace.
 *
 * The studio may not be configured at all; that is reported as a failed
 * handoff rather than an exception, so the caller can show it.
 */
export async function handoffBreakdown(input: {
  verdict: string;
  targetDuration?: number;
  aspectRatio?: string;
  /**
   * The breakdown's own output directory. When given, the structured
   * storyboard is exported from it before the handoff. A caller that already
   * has a storyboard path can pass {@link storyboardPath} instead.
   */
  breakdownDir?: string;
  /** Pre-exported storyboard path; skips the export step. */
  storyboardPath?: string;
  /**
   * The product a commerce remake is built around. It travels with the
   * breakdown so the studio binds the product to every shot instead of
   * inventing one.
   */
  product?: StoryboardExportProduct;
}): Promise<CapsuleHandoffResult> {
  const entry = await loadCapsuleCinemaEntry();
  if (!entry) {
    return {
      ok: false,
      workspaceDir: "",
      error: "CAPSULE_NOT_CONFIGURED",
    };
  }
  try {
    let storyboardPath = input.storyboardPath ?? "";
    if (!storyboardPath && input.breakdownDir) {
      const reaEntry = await loadReaVideoEntry();
      if (reaEntry) {
        const exported = await exportReaVideoStoryboard(
          reaEntry,
          input.breakdownDir,
          input.product,
        );
        // Only a path the studio will accept is worth sending. Everything
        // else — an older rea-video without the tool, a tool that wrote
        // outside output/, a shell failure — degrades to the text-only
        // handoff instead of failing the whole flow.
        if (exported && isStudioStoryboardPath(exported)) {
          storyboardPath = exported;
        }
      }
    }
    return await handoffBreakdownToStudio(entry, {
      verdict: input.verdict,
      targetDuration: input.targetDuration,
      aspectRatio: input.aspectRatio,
      storyboardPath,
    });
  } catch (err) {
    return {
      ok: false,
      workspaceDir: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
