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

import { invokeExternalApp, listExternalApps } from "./externalApps";
import type {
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
 * Find the Capsule Cinema MCP entry among the configured external apps.
 *
 * The studio is recognised by its directory: the MCP server lives in
 * `capsule-cinema/scripts/mcp_server.py`, so the app directory carries that
 * name. The entry name is checked too, so a studio installed under another
 * folder is still found.
 */
export function findCapsuleCinemaEntry(
  entries: ExternalAppEntry[],
): CapsuleCinemaEntry | null {
  const candidates = entries.filter(
    (entry) => entry.kind === "mcp" && entry.enabled,
  );
  const match =
    candidates.find((entry) =>
      entry.path.toLowerCase().includes("capsule-cinema"),
    ) ??
    candidates.find((entry) =>
      entry.name.toLowerCase().includes("capsule"),
    ) ??
    candidates.find((entry) =>
      entry.name.toLowerCase().includes("胶囊"),
    );
  if (!match) return null;
  return { id: match.id, name: match.name, path: match.path };
}

/** Load the configured Capsule Cinema entry, or null when none is set up. */
export async function loadCapsuleCinemaEntry(): Promise<CapsuleCinemaEntry | null> {
  try {
    return findCapsuleCinemaEntry(await listExternalApps());
  } catch {
    // A failed load must not break the sidebar; the entry stays absent.
    return null;
  }
}

/** One scene of a workspace that failed and wants a new take. */
export interface SceneRepairRequest {
  /** Run directory, absolute or relative to the studio root. */
  workspaceDir: string;
  /** Id of the scene to regenerate. */
  sceneId: string;
  /** Optional replacement image prompt. */
  imagePrompt?: string;
  /** Optional replacement video prompt. */
  videoPrompt?: string;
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
  return invokeExternalApp(entry.id, {
    tool: REASSEMBLE_TOOL,
    payload: { workspace_dir: workspaceDir },
    timeoutMs: REASSEMBLE_TIMEOUT_MS,
  });
}

/** Regenerate one scene of a run directory. */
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
  return invokeExternalApp(entry.id, {
    tool: REPAIR_SCENE_TOOL,
    payload,
    timeoutMs: REASSEMBLE_TIMEOUT_MS,
  });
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
  if (relative === WORKSPACE_DIR_NAME || relative.startsWith(`${WORKSPACE_DIR_NAME}/`)) {
    return `${root}/${relative}`;
  }
  return `${root}/${WORKSPACE_DIR_NAME}/${relative}`;
}
