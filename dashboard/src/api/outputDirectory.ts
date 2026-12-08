/**
 * The output directory of the video tools.
 *
 * rea-video writes every breakdown into a directory. By default it picks one
 * inside its own component folder, which is the wrong place on a customer
 * machine: the component lives in a read-only install tree or a green package
 * the user cannot write into, so the breakdown either fails or scatters its
 * results where nobody expects them.
 *
 * So the user picks the directory. The shell owns the check — the renderer
 * cannot look at the filesystem — so every function here forwards to it and
 * reports what it says.
 */

import { getDesktopBridge } from "../utils/desktopBridge";
import type {
  DesktopOutputDirectorySettings,
  DesktopOutputDirectoryValidation,
} from "../utils/desktopBridge";

/** The bridge, when the shell exposes the output-directory surface. */
function bridge() {
  return typeof window === "undefined"
    ? null
    : getDesktopBridge()?.outputDirectory ?? null;
}

/** Whether this machine can check and store an output directory. */
export function outputDirectorySupported(): boolean {
  return bridge() !== null;
}

/**
 * Read the configured output directory.
 *
 * An empty `outputRoot` means "not configured": the tools use their own
 * default and the UI asks the user to pick a directory.
 */
export async function getOutputDirectory(): Promise<DesktopOutputDirectorySettings> {
  const api = bridge();
  if (!api) return { outputRoot: "" };
  try {
    return await api.get();
  } catch {
    return { outputRoot: "" };
  }
}

/**
 * Check a candidate output directory.
 *
 * The directory is created when it does not exist yet — the user named it as
 * the place for their results, so making it is part of accepting it.
 */
export async function validateOutputDirectory(
  path: string,
): Promise<DesktopOutputDirectoryValidation> {
  const api = bridge();
  if (!api) {
    return {
      ok: false,
      code: "EMPTY",
      message: "当前环境不支持校验输出目录",
      path,
    };
  }
  try {
    return await api.validate(path);
  } catch (error) {
    return {
      ok: false,
      code: "NOT_WRITABLE",
      message: error instanceof Error ? error.message : String(error),
      path,
    };
  }
}

/**
 * Store the output directory.
 *
 * The shell checks the path again and refuses a broken one, so a bad value
 * never reaches the settings file. The rejection carries the shell's reason.
 */
export async function setOutputDirectory(
  outputRoot: string,
): Promise<DesktopOutputDirectorySettings> {
  const api = bridge();
  if (!api) throw new Error("当前环境不支持设置输出目录");
  return api.set({ outputRoot });
}

/**
 * The directory one breakdown writes into.
 *
 * The user's setting is the *root*: every breakdown gets its own directory
 * below it, named after the video. Without that the second breakdown would
 * overwrite the first one's report, because rea-video writes a fixed set of
 * files (`VIDEO.md`, `breakdown.json`, `report.html`) into the directory it
 * was given.
 *
 * The separator follows the platform of the root: a Windows root keeps the
 * backslash, a POSIX one the slash.
 */
export function breakdownOutputDir(
  outputRoot: string,
  videoPath: string,
): string {
  const root = outputRoot.trim().replace(/[/\\]+$/, "");
  if (!root) return "";
  const stem = videoStem(videoPath);
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return stem ? `${root}${separator}${stem}` : root;
}

/**
 * The name of a video file without its extension.
 *
 * The name is used as a directory name, so the characters that are illegal
 * there are replaced instead of being passed on — the tool would fail on the
 * very path it was just given. Only the characters Windows rejects are
 * touched; spaces and dashes are legal and stay as the user named them.
 */
export function videoStem(videoPath: string): string {
  const name = videoPath.split(/[\\/]/).pop() ?? "";
  const stem = name.replace(/\.[^.]+$/, "");
  const safe = stem.replace(/[<>:"|?*]/g, "_").trim();
  return safe || "video";
}
