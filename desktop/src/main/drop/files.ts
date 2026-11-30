/**
 * Turn a drop on the Dashboard window into files the page can read.
 *
 * Chromium hands the drop to the page, but a sandboxed renderer has no file
 * paths (``File.path`` is gone, ``webUtils.getPathForFile`` needs a
 * context-isolated preload the Dashboard does not get). A dom-ready script
 * therefore reports the paths to the main process, which expands directories,
 * stores one batch per drop and mints one unguessable URL per file. The page
 * fetches those URLs and gets ordinary ``File`` objects back.
 *
 * The batch expires, so a token cannot be replayed later in the session.
 */

import { closeSync, openSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

/** The desktop shell's own cap for a single drop (the page caps uploads too). */
export const MAX_DROP_FILES = 500;

/** How long a minted drop token stays readable. */
export const DROP_TTL_MS = 2 * 60_000;

/** Path prefix served by the ``octop://`` protocol handler. */
export const DROP_URL_PREFIX = "/drop/";

export interface DroppedFile {
  name: string;
  type: string;
  size: number;
  path: string;
}

export interface DropExpansion {
  files: DroppedFile[];
  truncated: boolean;
}

const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".heic": "image/heic",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".zip": "application/zip",
};

/** A fixed table keeps this dependency-free; unknown extensions degrade to binary. */
export function mediaTypeFor(path: string): string {
  return MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

function regularFile(path: string): DroppedFile | null {
  const name = basename(path);
  if (!name || name === "." || name === "..") return null;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return null;
    return { name, type: mediaTypeFor(name), size: stat.size, path };
  } catch {
    return null;
  }
}

/** True for POSIX and Windows absolute paths alike. */
function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

/**
 * Expand the dropped paths: files pass through, directories are walked one
 * level at a time so a huge tree stops at the cap instead of after it.
 *
 * Missing, unreadable and relative entries are skipped silently — the drop is
 * a user gesture and a partial list is still useful.
 */
export function expandDroppedPaths(paths: readonly string[]): DropExpansion {
  const files: DroppedFile[] = [];
  const seen = new Set<string>();
  let truncated = false;

  const add = (path: string): boolean => {
    if (files.length >= MAX_DROP_FILES) {
      truncated = true;
      return false;
    }
    if (seen.has(path)) return true;
    const file = regularFile(path);
    if (!file) return true;
    seen.add(path);
    files.push(file);
    return true;
  };

  for (const raw of paths) {
    if (files.length >= MAX_DROP_FILES) {
      truncated = true;
      break;
    }
    const path = typeof raw === "string" ? raw.trim() : "";
    if (!path || path.includes("\0") || !isAbsolutePath(path)) continue;
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      let entries: string[];
      try {
        entries = readdirSync(path);
      } catch {
        continue;
      }
      // Sorted so the same folder always produces the same order.
      for (const entry of entries.sort()) {
        if (!add(join(path, entry))) break;
      }
      continue;
    }
    add(path);
  }
  return { files, truncated };
}

/** Whether the file still exists and is a regular file we may read. */
export function canServeDroppedFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    closeSync(openSync(path, "r"));
    return true;
  } catch {
    return false;
  }
}

interface DropBatch {
  files: DroppedFile[];
  expires: number;
}

const batches = new Map<string, DropBatch>();

function pruneDrops(now: number): void {
  for (const [token, batch] of batches) {
    if (batch.expires <= now) batches.delete(token);
  }
}

/**
 * Store one drop and return its token plus one URL per file. ``urlFor`` maps
 * ``<token>/<index>`` to the absolute URL the page should fetch.
 */
export function publishDrop(
  files: readonly DroppedFile[],
  urlFor: (key: string) => string,
  randomToken: () => string,
): { token: string; urls: string[] } {
  const now = Date.now();
  pruneDrops(now);
  const token = randomToken();
  batches.set(token, { files: [...files], expires: now + DROP_TTL_MS });
  return { token, urls: files.map((_, index) => urlFor(`${token}/${index}`)) };
}

/** Resolve ``<token>/<index>`` to the file it names, or null. */
export function resolveDropEntry(key: string): DroppedFile | null {
  pruneDrops(Date.now());
  const [token, index] = key.split("/");
  if (!token || index === undefined) return null;
  const batch = batches.get(token);
  if (!batch) return null;
  return batch.files[Number(index)] ?? null;
}

/** Test hook: forget every minted token. */
export function clearDrops(): void {
  batches.clear();
}
