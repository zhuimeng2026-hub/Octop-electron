/**
 * Streaming download for a Dashboard bundle (§6.2).
 *
 * Deliberately does *not* reuse `update/download.ts`: that one is tuned for a
 * 100 MB installer and has no integrity step at all. Here every byte is hashed
 * as it lands, so the file on disk is either the exact bytes the manifest
 * promised or it never exists.
 */

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Shape shared by Electron's `net.fetch` and Node's global `fetch`. */
export type DashboardFetch = (
  url: string,
  init?: { cache?: "no-store"; headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<Response>;

/** Hard ceiling for the compressed archive; `bytes` in the manifest is only a hint. */
export const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

export class DashboardDownloadError extends Error {
  readonly reason: "http" | "no-body" | "sha256" | "too-large" | "network";

  constructor(reason: DashboardDownloadError["reason"], message: string) {
    super(message);
    this.name = "DashboardDownloadError";
    this.reason = reason;
  }
}

export interface DownloadOptions {
  /** Abort the transfer (application quit, user pressed cancel). */
  signal?: AbortSignal;
  /** Expected lowercase hex digest from the manifest. */
  sha256: string;
  /** Byte ceiling; defaults to {@link MAX_DOWNLOAD_BYTES}. */
  maxBytes?: number;
  onProgress?: (received: number, total: number) => void;
}

/**
 * Download `url` to `destPath` and verify it.
 *
 * On any failure the partial file is removed, so the caller never has to guess
 * whether a `.download-<ver>.zip` is usable.
 */
export async function downloadVerified(
  url: string,
  destPath: string,
  fetchImpl: DashboardFetch,
  options: DownloadOptions,
): Promise<{ bytes: number; sha256: string }> {
  const maxBytes = options.maxBytes ?? MAX_DOWNLOAD_BYTES;
  let response: Response;
  try {
    response = await fetchImpl(url, { cache: "no-store", signal: options.signal });
  } catch (err) {
    throw new DashboardDownloadError("network", `download failed: ${String(err)}`);
  }
  if (!response.ok) {
    throw new DashboardDownloadError("http", `download failed: HTTP ${response.status}`);
  }
  if (!response.body) {
    throw new DashboardDownloadError("no-body", "download failed: empty response body");
  }

  const total = Number(response.headers.get("content-length") ?? 0) || 0;
  if (total > maxBytes) {
    throw new DashboardDownloadError("too-large", `download too large: ${total} bytes`);
  }

  const hash = createHash("sha256");
  let received = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        callback(new DashboardDownloadError("too-large", `download exceeded ${maxBytes} bytes`));
        return;
      }
      hash.update(chunk);
      options.onProgress?.(received, total);
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream<Uint8Array>),
      counter,
      createWriteStream(destPath),
    );
  } catch (err) {
    await rm(destPath, { force: true }).catch(() => undefined);
    if (err instanceof DashboardDownloadError) throw err;
    throw new DashboardDownloadError("network", `download interrupted: ${String(err)}`);
  }

  const digest = hash.digest("hex");
  if (digest !== options.sha256.toLowerCase()) {
    await rm(destPath, { force: true }).catch(() => undefined);
    throw new DashboardDownloadError("sha256", `sha256 mismatch: expected ${options.sha256}, got ${digest}`);
  }
  return { bytes: received, sha256: digest };
}
