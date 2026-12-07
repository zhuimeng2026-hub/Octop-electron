import { promises as fs } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

/**
 * One shot of a Capsule Cinema workspace.
 *
 * The studio's `repair_scene` tool regenerates a single shot of a run
 * directory, so the shell has to know which shots a workspace holds and how
 * the studio addresses them.
 */
export interface CapsuleShotInfo {
  /**
   * The shot id the studio's `repair_scene` expects.
   *
   * The studio matches a shot by the `index` field of its storyboard entry
   * and falls back to the entry's position, so the same rule is applied
   * here — otherwise the page would offer a number the studio rejects.
   */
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

/** The file that holds the shot list of a workspace. */
const STORYBOARD_FILE = "storyboard.json";

/**
 * The shot ids of a storyboard.
 *
 * The studio's own rule: a numeric `index` field wins, otherwise the
 * entry's position in the list (1-based). Both the studio's edit plan and
 * its `repair_scene` tool use it, so a different rule here would make the
 * page address the wrong shot.
 */
function shotIdOf(scene: Record<string, unknown>, position: number): number {
  const raw = scene.index;
  const parsed =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : Number.NaN;
  return Number.isInteger(parsed) ? parsed : position;
}

/**
 * The first prompt the studio would use for a shot.
 *
 * The studio reads the fields in a fixed order and takes the first one that
 * is filled in; the page shows the same value so the user edits what will
 * actually be sent.
 */
function promptOf(scene: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = scene[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/**
 * Whether the clip a shot points at exists.
 *
 * The studio resolves a relative clip path from its own root, so the same
 * resolution is used here; otherwise a shot that still has its clip would
 * be reported as missing.
 */
async function isExistingClip(
  clip: string,
  workspacePath: string,
  studioRoot?: string,
): Promise<boolean> {
  const candidates = isAbsolute(clip)
    ? [clip]
    : [
        resolve(workspacePath, clip),
        ...(studioRoot ? [resolve(studioRoot, clip)] : []),
      ];
  for (const candidate of candidates) {
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile()) return true;
  }
  return false;
}

/**
 * The shots of a run directory, as the studio's `repair_scene` sees them.
 *
 * A workspace without a readable storyboard has no shots: the studio could
 * not repair one either, since it reads the same file.
 */
export async function listCapsuleShots(
  workspacePath: string,
  studioRoot?: string,
): Promise<CapsuleShotInfo[]> {
  const raw = await fs
    .readFile(join(workspacePath, STORYBOARD_FILE), "utf8")
    .catch(() => "");
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const scenes = (parsed as { storyboard?: unknown })?.storyboard;
  if (!Array.isArray(scenes)) return [];
  const shots: CapsuleShotInfo[] = [];
  for (const [index, scene] of scenes.entries()) {
    const entry =
      scene && typeof scene === "object"
        ? (scene as Record<string, unknown>)
        : {};
    const clip = entry.video_path;
    const hasVideo =
      typeof clip === "string" &&
      clip.trim() !== "" &&
      (await isExistingClip(clip.trim(), workspacePath, studioRoot));
    shots.push({
      id: shotIdOf(entry, index + 1),
      label:
        typeof entry.description === "string" && entry.description.trim()
          ? entry.description.trim()
          : "",
      hasVideo,
      imagePrompt: promptOf(entry, [
        "image_prompt",
        "image_prompt_chinese",
        "image_prompt_english",
      ]),
      videoPrompt: promptOf(entry, [
        "video_prompt",
        "video_prompt_chinese",
        "video_prompt_english",
      ]),
    });
  }
  return shots;
}
