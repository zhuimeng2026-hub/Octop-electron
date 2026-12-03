import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

import { findAllOnPath, isPhysicalInside } from "./validate";

/**
 * Where a media tool comes from.
 *
 * A green build must not depend on the machine it runs on: the same folder has
 * to work on a colleague's laptop that never installed FFmpeg. A tool that is
 * resolved through `PATH` alone therefore breaks the promise — and it fails in
 * a confusing way, because a `.bat` shim on `PATH` can point at a trimmed
 * build that lacks the filters the render needs.
 *
 * The resolution order is deliberately "application directory first":
 *
 *   1. the application directory — `data/tools/` (where the runtime shards
 *      are installed) and `tools/` (a copy shipped beside the executable);
 *   2. `PATH` — the fallback for development machines and for users who
 *      installed a full build themselves.
 *
 * The application directory is tried first on purpose. A machine-wide `PATH`
 * entry may be a shim for a crippled build, and the copy that belongs to the
 * application is the one the release was tested against.
 *
 * Within `PATH` **every** candidate is considered, not just the first one. A
 * toolchain shim (`ffmpeg.bat`) can sit in front of a full build further down
 * the `PATH`; taking the first hit would pick the crippled one and report the
 * machine as lacking FFmpeg while a perfectly good build sits two entries
 * later. The caller passes an `isUsable` check so the walk stops at the first
 * candidate that can actually do the job.
 */

/** A tool resolved to a concrete binary, plus where it was found. */
export interface ResolvedTool {
  /** Absolute path of the binary to spawn. */
  path: string;
  /** Where it came from — used in error messages so the user knows what to fix. */
  source: "application" | "path";
}

/**
 * Sub-directories of the application directory that may hold media tools.
 *
 * `data/tools` is where the runtime shards land, so an installed shard is
 * found without a second copy; `tools` is a plain copy beside the executable.
 */
export const APPLICATION_TOOL_DIRS = [
  "data/tools",
  "tools",
  "resources/tools",
] as const;

/** File names a tool may use inside one of the tool directories. */
const TOOL_FILE_NAMES: Record<string, string[]> = {
  ffmpeg: ["ffmpeg.exe", "ffmpeg"],
  ffprobe: ["ffprobe.exe", "ffprobe"],
};

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Look for a tool inside the application directory.
 *
 * The search stays inside `applicationDirectory` by construction: every
 * candidate is built by joining a fixed sub-directory with a fixed file name.
 * A symbolic link inside the application directory could still point outside
 * it, but that is a property of the shipped folder, not of this lookup.
 */
export function findApplicationTool(
  applicationDirectory: string,
  tool: string,
  strictGreen = false,
): string | null {
  const root = applicationDirectory.trim();
  if (!root) return null;
  const names = TOOL_FILE_NAMES[tool] ?? [`${tool}.exe`, tool];
  for (const dir of APPLICATION_TOOL_DIRS) {
    for (const name of names) {
      const candidate = join(root, dir, name);
      if (isFile(candidate) && (!strictGreen || isPhysicalInside(candidate, root)))
        return candidate;
    }
  }
  return null;
}

/**
 * Every candidate for a tool, best first.
 *
 * The application directory comes first, then the `PATH` entries in their
 * lookup order. `isUsable` filters the list — the render uses it to skip a
 * build that lacks the filters it needs.
 */
export function listMediaToolCandidates(
  tool: string,
  applicationDirectory: string,
  strictGreen = false,
): { path: string; source: "application" | "path" }[] {
  const candidates: { path: string; source: "application" | "path" }[] = [];
  const shipped = findApplicationTool(applicationDirectory, tool, strictGreen);
  if (shipped) candidates.push({ path: shipped, source: "application" });
  if (!strictGreen) {
    for (const path of findAllOnPath(tool)) {
      candidates.push({ path, source: "path" });
    }
  }
  return candidates;
}

/**
 * Resolve a media tool for the local render pipeline.
 *
 * `applicationDirectory` is the folder that holds `Octop.exe`. It is the only
 * place a shipped tool may come from; `PATH` is consulted afterwards so a
 * developer machine without a shipped copy still works.
 *
 * `isUsable` decides whether a candidate can do the job. Without it the first
 * candidate wins, which on a machine with a toolchain shim means the crippled
 * one.
 */
export async function resolveMediaTool(
  tool: string,
  applicationDirectory: string,
  isUsable?: (path: string) => boolean | Promise<boolean>,
  strictGreen = false,
): Promise<ResolvedTool | null> {
  const candidates = listMediaToolCandidates(tool, applicationDirectory, strictGreen);
  if (!isUsable) {
    const first = candidates[0];
    return first ? { path: first.path, source: first.source } : null;
  }
  for (const candidate of candidates) {
    if (await isUsable(candidate.path)) {
      return { path: candidate.path, source: candidate.source };
    }
  }
  return null;
}
