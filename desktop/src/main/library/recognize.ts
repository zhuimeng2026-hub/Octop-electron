/**
 * Stateless vision-recognition client, mirrored from the retired Go shell
 * (`desktop/src/library_bridge.go:414-520`).
 *
 * The server performs the vision call but writes no files and creates no rows:
 * only the classification comes back. All material bytes stay on this machine.
 */

import { stat } from "node:fs/promises";
import { basename, extname } from "node:path";

import { LibraryError, type PickedPath } from "./library-types";

/** Bound the response body so a misbehaving server cannot exhaust memory. */
const RESPONSE_LIMIT = 4 << 20; // 4 MiB
const RECOGNIZE_TIMEOUT_MS = 60_000;

/** Map a file extension to a MIME type (Go `mimeTypeFor`). */
export function mimeTypeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".mp4":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    default:
      return "application/octet-stream";
  }
}

/** Build the `{path,name,bytes,mediaType}` payload for a picked path. */
export async function pathPayload(path: string): Promise<PickedPath | null> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    return {
      path,
      name: basename(path),
      bytes: info.size,
      mediaType: mimeTypeFor(path),
    };
  } catch {
    return null;
  }
}

/** Map an array of local paths to picked-path descriptors (Go `libraryPathsPayload`). */
export async function libraryPathsPayload(paths: string[]): Promise<{ items: PickedPath[] }> {
  const items: PickedPath[] = [];
  for (const path of paths) {
    const payload = await pathPayload(path);
    if (payload) items.push(payload);
  }
  return { items };
}

/**
 * Walk a directory collecting image paths, capped at 500 (Go `collectImagePaths`).
 * Unreadable entries are skipped; a missing root yields an empty list.
 */
export async function collectImagePaths(root: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const out: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: import("node:fs").Dirent[] = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && mimeTypeFor(full).startsWith("image/")) {
        out.push(full);
        if (out.length > 500) return out;
      }
    }
  }
  return out;
}

/** Normalize a requested recognition mode (Go default: categorize). */
export function normalizeMode(mode: unknown): "categorize" | "describe" {
  return mode === "describe" ? "describe" : "categorize";
}

/** Translate a server-side error message into a dashboard-known code. */
function recognitionError(message: string): LibraryError {
  if (
    message.includes("no enabled vision model") ||
    message.includes("no vision model configured")
  ) {
    return new LibraryError("VISION_MODEL_UNAVAILABLE");
  }
  if (message.includes("image exceeds the vision size limit")) {
    return new LibraryError("IMAGE_TOO_LARGE");
  }
  if (message.startsWith("unsupported image type:")) {
    return new LibraryError("IMAGE_UNSUPPORTED");
  }
  return new LibraryError("RECOGNITION_FAILED");
}

/**
 * POST one image to the stateless recognize endpoint and return the first item.
 *
 * @param token   bearer token from the page (validated by the server)
 * @param data    raw image bytes
 * @param mediaType MIME type of `data`
 * @param folderHint folder path hint forwarded as `paths`
 * @param mode   "categorize" | "describe"
 * @param apiBaseURL base of the Octop API, e.g. `http://127.0.0.1:8088/api` or remote
 */
export async function recognizeBytes(
  token: string,
  data: Buffer,
  mediaType: string,
  folderHint: string,
  mode: string,
  apiBaseURL: () => string | null,
): Promise<Record<string, unknown>> {
  if (!token) throw new LibraryError("AUTH_REQUIRED");
  const base = apiBaseURL();
  if (!base) throw new LibraryError("RECOGNITION_FAILED");

  const normalizedMode = normalizeMode(mode);
  const boundary = `----octop${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  const field = (name: string, value: string): void => {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  };

  // The file part: filename is fixed to "image" (Go side does the same).
  parts.push(
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="files"; filename="image"\r\n` +
        `Content-Type: ${mediaType}\r\n\r\n`,
    ),
  );
  parts.push(data);
  parts.push(Buffer.from("\r\n"));
  field("mode", normalizedMode);
  field("paths", `${folderHint}/image`);
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  const body = Buffer.concat(parts);

  const endpoint = `${base.replace(/\/$/, "")}/product-library/recognize`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body,
      signal: AbortSignal.timeout(RECOGNIZE_TIMEOUT_MS),
    });
  } catch {
    throw new LibraryError("RECOGNITION_FAILED");
  }
  if (!response.ok) throw new LibraryError("RECOGNITION_FAILED");

  const text = await response.text().catch(() => "");
  if (text.length > RESPONSE_LIMIT) throw new LibraryError("RECOGNITION_FAILED");
  let parsed: { items?: unknown } | null = null;
  try {
    parsed = JSON.parse(text) as { items?: unknown };
  } catch {
    throw new LibraryError("RECOGNITION_FAILED");
  }
  if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) {
    throw new LibraryError("RECOGNITION_FAILED");
  }
  const first = parsed.items[0];
  if (!first || typeof first !== "object") throw new LibraryError("RECOGNITION_FAILED");
  const item = first as Record<string, unknown>;
  const message = item["error"];
  if (typeof message === "string" && message !== "") throw recognitionError(message);
  return item;
}
