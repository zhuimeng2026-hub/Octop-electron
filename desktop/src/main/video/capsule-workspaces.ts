import { promises as fs } from "node:fs";
import { join } from "node:path";

/**
 * One workspace of the Capsule Cinema studio that can actually be re-rendered.
 *
 * The studio refuses to touch anything outside its own `output/` tree, and
 * `run_concat.py` reads the shot order and the voice-over paths from
 * `<workspace>/storyboard.json`. A directory without that file is not a
 * workspace — it is a leftover from an older run layout — so it is not
 * offered here.
 */
export interface CapsuleWorkspaceInfo {
  /** Absolute path of the workspace directory. */
  path: string;
  /** Directory name, e.g. `run_20260101_120000`. */
  name: string;
  /** Whether the workspace still holds a rendered final video. */
  hasVideo: boolean;
  /** When the workspace was last written, in epoch milliseconds. */
  modifiedAt: number;
}

/** The file that makes a directory a re-renderable workspace. */
const STORYBOARD_FILE = "storyboard.json";

/** Where the studio keeps its final cut inside a workspace. */
const RELEASE_DIR = "release";

/** How deep under `output/` a workspace may sit. */
const MAX_DEPTH = 3;

/** Locked original projects are private to the creation bridge, never remake inputs. */
export async function isCreationWorkspace(path: string): Promise<boolean> {
  const data = await fs.readFile(join(path, STORYBOARD_FILE), "utf8").catch(() => "");
  if (!data) return false;
  try {
    const doc = JSON.parse(data);
    return typeof doc?.octop_creation_id === "string" ||
      /[\\/]capsule-create[\\/]runs[\\/]/.test(doc?.locked_input?.source_path ?? "");
  } catch { return false; }
}

/**
 * Whether a directory is a workspace the studio can re-render.
 *
 * The studio reads the shot order and the voice-over paths from
 * `storyboard.json`; without it `run_concat.py` cannot produce a cut. A
 * handoff that left a directory without one has not produced a workspace,
 * and saying otherwise would send the user to a render that fails.
 */
export async function isCapsuleWorkspace(
  workspacePath: string,
): Promise<boolean> {
  const storyboard = await fs
    .stat(join(workspacePath, STORYBOARD_FILE))
    .catch(() => null);
  return Boolean(storyboard?.isFile()) && !(await isCreationWorkspace(workspacePath));
}

/**
 * List the workspaces of a Capsule Cinema install that can be re-rendered.
 *
 * Offer production workspaces and Octop remake planning projects. The latter
 * open in the local editor and can be used before they contain a render.
 */
export async function listCapsuleWorkspaces(
  outputRoot: string,
): Promise<CapsuleWorkspaceInfo[]> {
  const root = await fs.realpath(outputRoot).catch(() => "");
  if (!root) return [];
  const found: CapsuleWorkspaceInfo[] = [];

  const walk = async (
    dir: string,
    depth: number,
  ): Promise<void> => {
    if (depth > MAX_DEPTH) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = join(dir, entry.name);
      const storyboard = await fs
        .stat(join(child, STORYBOARD_FILE))
        .catch(() => null);
      const remake = /^remake-[a-f0-9]{20}$/.test(entry.name) &&
        (await fs.stat(join(child, "inputs", "reference_sheet.json")).catch(() => null))?.isFile() &&
        (await fs.stat(join(child, "remake_brief.json")).catch(() => null))?.isFile();
      if (!storyboard?.isFile() && !remake) {
        // Not a workspace. Descend anyway: the studio nests run folders under
        // dated parents, and a workspace may sit one level deeper.
        await walk(child, depth + 1);
        continue;
      }
      if (storyboard?.isFile() && await isCreationWorkspace(child)) continue;
      const stat = await fs.stat(child).catch(() => null);
      const release = await fs
        .stat(remake ? join(child, RELEASE_DIR, "local-remake.mp4") : join(child, RELEASE_DIR))
        .catch(() => null);
      found.push({
        path: child,
        name: entry.name,
        hasVideo: Boolean(remake ? release?.isFile() : release?.isDirectory()),
        modifiedAt: stat?.mtimeMs ?? 0,
      });
    }
  };

  await walk(root, 1);
  // The newest run first: that is the one the user most likely wants.
  return found.sort((a, b) => b.modifiedAt - a.modifiedAt);
}
