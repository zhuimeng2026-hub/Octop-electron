/**
 * Capsule Cinema MCP client.
 *
 * Capsule Cinema is a local video studio that speaks MCP over stdio. The
 * desktop shell already runs MCP servers for the configured external
 * applications, so this module only locates the Capsule Cinema entry and
 * calls its tools through that bridge.
 *
 * The tool surface is documented in the studio's `docs/mcp.md`. The calls
 * used here are the ones that re-render an existing workspace:
 *
 * - `reassemble_workspace` — re-run voice, subtitles, music and the final
 *   assembly of a run directory. Cheap: no paid provider is called.
 * - `repair_scene` — regenerate one scene of a run directory. May call a
 *   paid video provider.
 *
 * See {@link REASSEMBLE_TIMEOUT_MS} for why the call budget is large.
 */

import {
  invokeExternalApp,
  listExternalApps,
  listManagedComponents,
} from "./externalApps";
import { isUsableExternalApp } from "../utils/externalAppPath";
import { report as reportRendererError } from "../utils/rendererErrorReporter";
import { getDesktopBridge } from "../utils/desktopBridge";
import type {
  CapsuleShotInfo,
  CapsuleWorkspaceInfo,
  ExternalAppEntry,
  ExternalAppInvokeResult,
} from "../utils/desktopBridge";

/**
 * The tool that re-renders a run directory into a final video.
 *
 * It reads the shot order from the workspace's storyboard, so no extra
 * arguments are needed beyond the directory.
 */
export const REASSEMBLE_TOOL = "reassemble_workspace";

/**
 * The tool that regenerates a single scene.
 *
 * Unlike {@link REASSEMBLE_TOOL} this one may call a paid video provider.
 */
export const REPAIR_SCENE_TOOL = "repair_scene";

/**
 * How long a render call may run.
 *
 * A re-render spends minutes in ffmpeg, so the shell's default budget is too
 * small. The studio's own wrapper allows an hour for the same step.
 */
export const REASSEMBLE_TIMEOUT_MS = 3_600_000;

/** The directory name a Capsule Cinema workspace lives under. */
const WORKSPACE_DIR_NAME = "output";

/** The MCP entry that serves Capsule Cinema, if one is configured. */
export interface CapsuleCinemaEntry {
  /** Id of the configured external application. */
  id: string;
  /** Display name of that application. */
  name: string;
  /** Root directory of the studio, used to resolve relative workspaces. */
  path: string;
}

/**
 * Find the Capsule Cinema entry among the configured external apps.
 *
 * The stable manifest id is checked first. Path/name matching remains only
 * as a deprecated fallback for configs written before manifest ids existed.
 *
 * Both kinds are accepted: the studio is driven through its MCP server, but
 * the managed registration that ships it is a `cli` entry (it runs
 * `scripts/run_concat.py`). Matching on `mcp` alone made the studio
 * invisible to the re-render flow while the very same component was
 * registered and reported as ready.
 *
 * Only an entry the shell says it can start is picked. A manual entry whose
 * application directory was removed matched the id rules and was returned, so
 * the loader never reached the managed component the shell had ready — every
 * call then failed with the stale path instead of using the working one. A
 * manual entry that still validates keeps its precedence.
 */
export function findCapsuleCinemaEntry(
  entries: ExternalAppEntry[],
): CapsuleCinemaEntry | null {
  const candidates = entries.filter((entry) => isUsableExternalApp(entry));
  // Preferred: the shell's stable manifest/instance id. This is how a
  // manifest-declared extension is recognised — no path or name guessing.
  const byId = candidates.find(
    (entry) =>
      entry.id === "managed-capsule-cinema" || entry.id === "capsule-cinema",
  );
  if (byId) return { id: byId.id, name: byId.name, path: byId.path };

  // Deprecated fallback for legacy flat configs that predate manifest ids.
  // Kept so an already-configured studio is not lost after the upgrade.
  const match =
    candidates.find((entry) =>
      entry.path.toLowerCase().includes("capsule-cinema"),
    ) ??
    candidates.find((entry) => entry.name.toLowerCase().includes("capsule")) ??
    candidates.find((entry) => entry.name.toLowerCase().includes("胶囊"));
  if (!match) return null;
  return { id: match.id, name: match.name, path: match.path };
}

/**
 * Load the configured Capsule Cinema entry, or null when none is set up.
 *
 * Two sources are consulted, in this order:
 *
 * 1. the user's own external-app entries (`listExternalApps`);
 * 2. the shell-managed registration (`listManagedComponents`), which is how
 *    the studio is normally installed — the shell registers and versions it
 *    itself, so it is *not* part of the user's list. Looking only at (1) made
 *    the studio invisible and produced "未找到胶囊影棚外部应用" for an
 *    installation the shell reported as ready.
 */
export async function loadCapsuleCinemaEntry(): Promise<CapsuleCinemaEntry | null> {
  try {
    const configured = findCapsuleCinemaEntry(await listExternalApps());
    if (configured) return configured;

    const managed = await listManagedComponents();
    const studio = managed.find((item) => item.id.includes("capsule"));
    if (!studio) {
      // The shell knows which components it manages; saying so here turns
      // "未找到胶囊影棚外部应用" from a guess into a fact.
      reportRendererError(
        "error",
        new Error(
          `[capsule-cinema] no managed component; the shell reports: ` +
            (managed.length
              ? managed.map((item) => `${item.id}=${item.state}`).join(", ")
              : "(no managed components at all)"),
        ),
      );
      return null;
    }
    if (studio.state !== "ready") return null;
    // The managed registration knows the id of the entry the shell bound it
    // to; the path is not exposed, and the studio resolves relative
    // workspaces against its own root, so the id is enough.
    return {
      id: studio.entryId ?? "managed-capsule-cinema",
      name: "胶囊影棚",
      path: "",
    };
  } catch {
    // A failed load must not break the sidebar; the entry stays absent.
    return null;
  }
}

/**
 * List the studio workspaces on this machine that can be re-rendered.
 *
 * The shell scans the studio's own `output/` tree, because the renderer
 * cannot look at the filesystem. Only directories that carry a
 * `storyboard.json` are returned — the studio reads the shot order from
 * there, so a directory without one cannot be re-rendered.
 *
 * Returns an empty list on an older shell, or when the studio is not
 * installed; the caller then falls back to typing a path.
 */
export async function listCapsuleWorkspaces(
  entry: CapsuleCinemaEntry,
): Promise<CapsuleWorkspaceInfo[]> {
  const bridge = getDesktopBridge()?.capsuleWorkspaces;
  if (!bridge) return [];
  try {
    return await bridge.list(entry.id);
  } catch {
    // A failed scan must not block the dialog; the user can still type a path.
    return [];
  }
}

/** One scene of a workspace that failed and wants a new take. */
export interface SceneRepairRequest {
  /** Run directory, absolute or relative to the studio root. */
  workspaceDir: string;
  /**
   * Id of the scene to regenerate.
   *
   * The studio addresses a scene by its `index` when it has one, and by its
   * 1-based position otherwise. The ids the storyboard panel shows are read
   * with that same rule applied, so the number here is the one the studio
   * accepts.
   */
  sceneId: number;
  /** Optional replacement image prompt. */
  imagePrompt?: string;
  /** Optional replacement video prompt. */
  videoPrompt?: string;
  /**
   * Whether to keep the existing image and only regenerate the video.
   *
   * The studio's own flag. A shot whose motion is wrong usually needs only
   * the video, and skipping the image saves one paid call.
   */
  skipImage?: boolean;
}

/**
 * The result of one Capsule Cinema tool call.
 *
 * The studio wraps every tool result in an envelope whose `ok` says whether
 * the **work** succeeded — not just whether the MCP call went through. The
 * desktop bridge only reports the transport level, so the envelope has to be
 * unwrapped here: a call that answered `{"ok": false, "error": "..."}` is a
 * failed render even though the bridge said the call was fine.
 */
export interface CapsuleCinemaResult {
  /** Whether the studio reported the work as successful. */
  ok: boolean;
  /** Payload of a successful call. */
  data?: Record<string, unknown>;
  /** The studio's error message, when it reported one. */
  error?: string;
  /** The studio's error code, when it reported one. */
  code?: string;
  /**
   * The studio's own report of what went wrong.
   *
   * A failing wrapper script writes the reason to stderr while the envelope
   * only says "Command exited with code 1.", so this is where the actionable
   * text lives (a missing provider key, an unknown shot id).
   */
  stderrTail?: string;
}

/**
 * Unwrap the envelope the studio puts around every tool result.
 *
 * The MCP transport reports its own failures in its own way (a rejected call
 * or `isError`), so both shapes have to be handled: a call that never
 * arrived, and a call that arrived carrying a failed verdict.
 */
export function unwrapCapsuleCinemaResult(
  result: ExternalAppInvokeResult | null,
): CapsuleCinemaResult | null {
  if (!result) return null;
  const raw = result.data;
  if (raw && typeof raw === "object") {
    const payload = raw as Record<string, unknown>;
    if (typeof payload.ok === "boolean") {
      const error = payload.error;
      const detail =
        error && typeof error === "object"
          ? (error as Record<string, unknown>)
          : null;
      const issues = Array.isArray(payload.issues) ? payload.issues : [];
      let issueMessage = "";
      for (const issue of issues) {
        if (issue && typeof issue === "object") {
          const text = (issue as Record<string, unknown>).message;
          if (typeof text === "string" && text.trim()) {
            issueMessage = text;
            break;
          }
        }
      }
      return {
        ok: payload.ok,
        data:
          payload.data && typeof payload.data === "object"
            ? (payload.data as Record<string, unknown>)
            : undefined,
        error:
          (detail && typeof detail.message === "string"
            ? detail.message
            : "") ||
          issueMessage ||
          (typeof error === "string" ? error : undefined),
        code:
          (detail && typeof detail.code === "string" ? detail.code : "") ||
          (typeof payload.code === "string" ? payload.code : undefined),
        stderrTail:
          typeof payload.stderr_tail === "string"
            ? payload.stderr_tail
            : undefined,
      };
    }
  }
  // The shell reports a failed call with `ok: false` and a message.
  return {
    ok: result.ok,
    error: result.ok ? undefined : result.message,
  };
}

/**
 * Re-render a run directory into a final video.
 *
 * The workspace is passed to the studio as-is: it accepts an absolute path
 * or one relative to the studio root.
 */
export async function reassembleWorkspace(
  entry: CapsuleCinemaEntry,
  workspaceDir: string,
): Promise<ExternalAppInvokeResult | null> {
  const result = await invokeExternalApp(entry.id, {
    tool: REASSEMBLE_TOOL,
    payload: { workspace_dir: workspaceDir },
    timeoutMs: REASSEMBLE_TIMEOUT_MS,
  });
  if (!result?.ok || !result.data || typeof result.data !== "object") {
    return result;
  }
  // MCP delivery can succeed while the Capsule Cinema command fails.
  const envelope = result.data as Record<string, unknown>;
  const data =
    envelope.data && typeof envelope.data === "object"
      ? (envelope.data as Record<string, unknown>)
      : null;
  if (envelope.ok === false || data?.status === "failed") {
    const error = envelope.ok === false ? envelope.error : data?.message;
    return {
      ...result,
      ok: false,
      code: "MCP_TOOL_FAILED",
      message: typeof error === "string" ? error : "",
    };
  }
  return envelope.ok === true && data ? { ...result, data } : result;
}

/**
 * Regenerate one scene of a run directory.
 *
 * The studio rewrites the shot's image and video and updates the
 * workspace's storyboard, so the repaired shot only reaches the final cut
 * after a following `reassemble_workspace`.
 */
export async function repairScene(
  entry: CapsuleCinemaEntry,
  request: SceneRepairRequest,
): Promise<ExternalAppInvokeResult | null> {
  const payload: Record<string, unknown> = {
    workspace_dir: request.workspaceDir,
    scene_id: request.sceneId,
  };
  if (request.imagePrompt) payload.image_prompt = request.imagePrompt;
  if (request.videoPrompt) payload.video_prompt = request.videoPrompt;
  if (request.skipImage) payload.skip_image = true;
  return invokeExternalApp(entry.id, {
    tool: REPAIR_SCENE_TOOL,
    payload,
    timeoutMs: REASSEMBLE_TIMEOUT_MS,
  });
}

/**
 * Read the media paths out of a `repair_scene` result.
 *
 * The studio reports where it wrote the regenerated still and clip, both in
 * its own payload and in the storyboard it updated. The paths are relative
 * to the studio root, so the shell resolves them before the page can show
 * them.
 */
export function readSceneMediaPaths(result: ExternalAppInvokeResult | null): {
  imagePath?: string;
  videoPath?: string;
} {
  const raw = result?.data;
  if (!raw || typeof raw !== "object") return {};
  const outer = raw as Record<string, unknown>;
  const inner =
    outer.data && typeof outer.data === "object"
      ? (outer.data as Record<string, unknown>)
      : {};
  const sources = [outer, inner];
  const pick = (key: string): string | undefined => {
    for (const source of sources) {
      const value = source[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  };
  const imagePath = pick("image_path");
  const videoPath = pick("video_path");
  return { imagePath, videoPath };
}

/**
 * The shots of a workspace that the studio can regenerate one by one.
 *
 * The renderer cannot read the storyboard, so the shell reads it and reports
 * the shots with the prompts the studio would reuse for each of them.
 */
export async function listCapsuleShots(
  entry: CapsuleCinemaEntry,
  workspaceDir: string,
): Promise<CapsuleShotInfo[]> {
  const bridge = getDesktopBridge()?.capsuleWorkspaces;
  if (!bridge?.shots) return [];
  try {
    return await bridge.shots(entry.id, workspaceDir);
  } catch {
    // A failed scan must not block the dialog; the user can still re-render.
    return [];
  }
}

/**
 * Turn a run directory into the path the studio expects.
 *
 * The studio keeps its run directories under `<studio>/output/` and refuses
 * anything outside that tree. A relative path is therefore resolved against
 * the studio root, so both `run_01` and `output/run_01` land on the same
 * directory. An absolute path is passed through unchanged.
 */
export function resolveWorkspaceDir(
  entry: CapsuleCinemaEntry,
  workspaceDir: string,
): string {
  const trimmed = workspaceDir.trim();
  if (!trimmed) return "";
  const normalized = trimmed.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) {
    return trimmed;
  }
  const root = entry.path.replace(/\\/g, "/").replace(/\/+$/, "");
  const relative = normalized.replace(/^\/+/, "");
  if (
    relative === WORKSPACE_DIR_NAME ||
    relative.startsWith(`${WORKSPACE_DIR_NAME}/`)
  ) {
    return `${root}/${relative}`;
  }
  return `${root}/${WORKSPACE_DIR_NAME}/${relative}`;
}

/**
 * Whether a workspace lives inside the studio's own output tree.
 *
 * The studio refuses to touch anything outside `<studio>/output/`, so a
 * directory from another tool — a breakdown folder, say — is rejected
 * before any work starts. Catching it here turns an opaque render failure
 * into a message that names the actual problem.
 */
export function isWorkspaceInsideStudio(
  entry: CapsuleCinemaEntry,
  workspaceDir: string,
): boolean {
  return isCapsuleWorkspacePath(
    entry,
    resolveWorkspaceDir(entry, workspaceDir),
  );
}

/** Check the configured studio's output path before sending a render request. */
export function isCapsuleWorkspacePath(
  entry: CapsuleCinemaEntry,
  workspace: string,
): boolean {
  if (!entry.path) return true;
  const normalize = (path: string) => {
    const parts: string[] = [];
    for (const part of path.replace(/\\/g, "/").split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    const normalized = parts.join("/");
    const windowsPath = /^[a-z]:/i.test(normalized) || /^[\\/]{2}/.test(path);
    return windowsPath ? normalized.toLowerCase() : normalized;
  };
  const output = normalize(`${entry.path}/${WORKSPACE_DIR_NAME}`);
  return normalize(workspace).startsWith(`${output}/`);
}
