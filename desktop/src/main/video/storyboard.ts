import { promises as fs } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import type {
  CapsuleSceneInfo,
  CapsuleStoryboardInfo,
} from "../../shared/ipc-contract";
import { isPathInside } from "./rerender-result";

export type { CapsuleSceneInfo, CapsuleStoryboardInfo };

/**
 * One scene of a Capsule Cinema storyboard, as the shell reads it.
 *
 * The studio keeps the canonical shot list in `<workspace>/storyboard.json`
 * under the `storyboard` key. The renderer cannot look at the filesystem, so
 * the shell reads the file and reports the shots it holds — this is what
 * turns a handoff into something the user can actually review before paying
 * for a render.
 */
export type CapsuleScene = CapsuleSceneInfo;

/** The shots of one workspace, plus what the shell could not read. */
export type CapsuleStoryboard = CapsuleStoryboardInfo;

/** The file that holds the studio's shot list. */
const STORYBOARD_FILE = "storyboard.json";

/** Read a string field, taking the first one that carries text. */
function firstText(
  scene: Record<string, unknown>,
  keys: string[],
): string {
  for (const key of keys) {
    const value = scene[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/**
 * The id the studio would address this scene by.
 *
 * The studio's own rule (`scene_id_candidates`) is: a scene that carries an
 * `index` is addressed by that index, and one without is addressed by its
 * 1-based position. Using a different number here would make `repair_scene`
 * regenerate the wrong shot, so the rule is mirrored exactly.
 */
export function capsuleSceneId(
  scene: Record<string, unknown>,
  fallback: number,
): number {
  const index = scene.index;
  const parsed =
    typeof index === "number"
      ? index
      : typeof index === "string" && index.trim()
      ? Number(index)
      : Number.NaN;
  if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
  return fallback;
}

/**
 * Whether a media path recorded in the storyboard points at a real file.
 *
 * The studio writes relative paths resolved against its own root, so a
 * relative path is tried against both the workspace and the studio root.
 * A path that cannot be found simply means "not generated yet", which is
 * the normal state of a storyboard-only workspace.
 */
async function mediaExists(
  value: unknown,
  workspaceDir: string,
  studioRoot: string,
): Promise<boolean> {
  if (typeof value !== "string" || !value.trim()) return false;
  const raw = value.trim();
  const candidates = isAbsolute(raw)
    ? [raw]
    : [resolve(workspaceDir, raw), resolve(studioRoot, raw)];
  for (const candidate of candidates) {
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile() && stat.size > 0) return true;
  }
  return false;
}

/**
 * Read the shot list of a Capsule Cinema workspace.
 *
 * The workspace must sit inside the studio's own `output/` tree: the studio
 * refuses to work outside it, and a storyboard picked up from anywhere else
 * would describe a run that cannot be rendered.
 *
 * Returns null when there is no readable storyboard, so the caller can tell
 * "no storyboard" from "a storyboard with no shots".
 */
export async function readCapsuleStoryboard(
  outputRoot: string,
  workspacePath: string,
  studioRoot: string,
): Promise<CapsuleStoryboardInfo | null> {
  const root = await fs.realpath(outputRoot).catch(() => "");
  const workspace = await fs.realpath(workspacePath).catch(() => "");
  if (!root || !workspace || !isPathInside(root, workspace)) return null;

  let raw: string;
  try {
    raw = await fs.readFile(join(workspace, STORYBOARD_FILE), "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const document = parsed as Record<string, unknown>;
  const rawScenes = document.storyboard;
  if (!Array.isArray(rawScenes)) return null;

  const scenes: CapsuleSceneInfo[] = [];
  for (const [index, entry] of rawScenes.entries()) {
    if (!entry || typeof entry !== "object") continue;
    const scene = entry as Record<string, unknown>;
    const duration = Number(scene.duration);
    scenes.push({
      sceneId: capsuleSceneId(scene, index + 1),
      description: firstText(scene, ["description", "caption", "narration"]),
      duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
      imagePrompt: firstText(scene, [
        "image_prompt",
        "image_prompt_chinese",
        "image_prompt_english",
      ]),
      videoPrompt: firstText(scene, [
        "video_prompt",
        "video_prompt_chinese",
        "video_prompt_english",
      ]),
      hasImage: await mediaExists(scene.image_path, workspace, studioRoot),
      hasVideo: await mediaExists(scene.video_path, workspace, studioRoot),
    });
  }
  return { scenes, total: scenes.length };
}
