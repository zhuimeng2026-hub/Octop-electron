/**
 * Serve a minted drop entry over the shell's own protocol.
 *
 * The URL is unguessable, expires with its batch and only ever names a file
 * the user just dropped — the page gets the bytes, never a filesystem path.
 */

import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";

import { DROP_URL_PREFIX, canServeDroppedFile, resolveDropEntry } from "./files";

/** Strip the drop prefix from a request path; null when it is not a drop URL. */
export function dropKey(pathname: string): string | null {
  if (!pathname.startsWith(DROP_URL_PREFIX)) return null;
  const key = pathname.slice(DROP_URL_PREFIX.length);
  return key.includes("/") ? key : null;
}

/**
 * Build the response for one drop entry. Returns null when the request is not
 * a drop URL, so the caller can fall through to the Dashboard bundle.
 */
export function serveDrop(pathname: string): Response | null {
  const key = dropKey(pathname);
  if (key === null) return null;
  const entry = resolveDropEntry(key);
  if (!entry || !canServeDroppedFile(entry.path)) {
    return new Response("not found", { status: 404 });
  }
  let size: number;
  try {
    size = statSync(entry.path).size;
  } catch {
    return new Response("not found", { status: 404 });
  }
  // Streamed rather than buffered: a dropped video can be hundreds of
  // megabytes and the page only needs the bytes, not a second copy in memory.
  const body = Readable.toWeb(createReadStream(entry.path)) as ReadableStream<Uint8Array>;
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": entry.type,
      "content-length": String(size),
      "cache-control": "no-store",
    },
  });
}
