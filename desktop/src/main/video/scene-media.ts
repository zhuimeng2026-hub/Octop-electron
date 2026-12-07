import { promises as fs } from "node:fs";
import { basename, extname, isAbsolute, resolve } from "node:path";

import { isPathInside } from "./rerender-result";

/**
 * One media file of a single scene, as the renderer may show it.
 *
 * A "try this shot" run makes the studio write a still and a clip into the
 * workspace. The renderer cannot look at the filesystem, so the shell
 * resolves the file and reports what it is — the path is never handed over
 * raw, only the metadata and a playback URL minted by the caller.
 */
export interface SceneMediaInfo {
  /** Absolute path of the media file on this machine. */
  path: string;
  /** File name, e.g. `scene_01_v2.png`. */
  filename: string;
  /** Whether the file is a still or a clip. */
  kind: "image" | "video";
  /** File size in bytes. */
  size: number;
  /** When the file was last written, in epoch milliseconds. */
  modifiedAt: number;
}

/** The still extensions the studio's image engines write. */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/** The clip extension the studio writes. */
const VIDEO_EXTENSIONS = new Set([".mp4"]);

/**
 * Resolve one media file of a scene.
 *
 * The path comes from the studio, which records relative paths against its
 * own root, so it is tried against both the workspace and the studio root.
 * The file must sit inside the studio's `output/` tree: the studio refuses
 * to work outside it, and a media file from anywhere else would describe a
 * run that cannot be rendered.
 *
 * Returns null when the path is missing, unreadable, or points outside the
 * tree — the caller then reports "this shot has no media yet" rather than
 * showing a broken player.
 */
export async function resolveSceneMedia(
  outputRoot: string,
  workspacePath: string,
  studioRoot: string,
  reportedPath: string,
): Promise<SceneMediaInfo | null> {
  const root = await fs.realpath(outputRoot).catch(() => "");
  const workspace = await fs.realpath(workspacePath).catch(() => "");
  if (!root || !workspace) return null;

  const raw = reportedPath?.trim();
  if (!raw) return null;

  const candidates = isAbsolute(raw)
    ? [raw]
    : [resolve(workspace, raw), resolve(studioRoot, raw)];
  for (const candidate of candidates) {
    const actual = await fs.realpath(candidate).catch(() => "");
    if (!actual || !isPathInside(root, actual)) continue;
    const stat = await fs.stat(actual).catch(() => null);
    if (!stat?.isFile() || stat.size <= 0) continue;
    const extension = extname(actual).toLowerCase();
    const kind = IMAGE_EXTENSIONS.has(extension)
      ? "image"
      : VIDEO_EXTENSIONS.has(extension)
      ? "video"
      : null;
    if (!kind) continue;
    return {
      path: actual,
      filename: basename(actual),
      kind,
      size: stat.size,
      modifiedAt: stat.mtimeMs,
    };
  }
  return null;
}
