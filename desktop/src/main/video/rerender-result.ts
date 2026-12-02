import { promises as fs } from "node:fs";
import {
  basename,
  extname,
  isAbsolute,
  relative,
  resolve,
  join,
} from "node:path";

export interface ResolvedRerenderResult {
  path: string;
  filename: string;
  size: number;
  modifiedAt: number;
  fingerprint: string;
}

export function isPathInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return (
    rel === "" ||
    (!rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      rel !== ".." &&
      !isAbsolute(rel))
  );
}

/** Resolve only non-empty MP4 results inside a selected Capsule Cinema output workspace. */
export async function resolveRerenderResult(
  outputRootPath: string,
  workspacePath: string,
  reportedPath: string,
  options: {
    startedAt?: number;
    baselineFingerprint?: string;
    expectedFingerprint?: string;
  } = {},
): Promise<ResolvedRerenderResult | null> {
  const outputRoot = await fs.realpath(outputRootPath).catch(() => "");
  const workspace = await fs.realpath(workspacePath).catch(() => "");
  if (!outputRoot || !workspace || !isPathInside(outputRoot, workspace))
    return null;
  const candidate = reportedPath
    ? isAbsolute(reportedPath)
      ? reportedPath
      : resolve(workspace, reportedPath)
    : join(workspace, "release", "final_video.mp4");
  const actual = await fs.realpath(candidate).catch(() => "");
  if (
    !actual ||
    !isPathInside(workspace, actual) ||
    extname(actual).toLowerCase() !== ".mp4"
  )
    return null;
  const stat = await fs.stat(actual).catch(() => null);
  if (
    !stat?.isFile() ||
    stat.size <= 0 ||
    (options.startedAt && stat.mtimeMs < options.startedAt - 2000)
  )
    return null;
  const fingerprint = `${stat.size}:${stat.mtimeMs}`;
  if (
    (options.baselineFingerprint &&
      fingerprint === options.baselineFingerprint) ||
    (options.expectedFingerprint && fingerprint !== options.expectedFingerprint)
  )
    return null;
  return {
    path: actual,
    filename: basename(actual),
    size: stat.size,
    modifiedAt: stat.mtimeMs,
    fingerprint,
  };
}
