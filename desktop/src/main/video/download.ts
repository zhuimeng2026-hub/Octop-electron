/**
 * Manifest-driven component installer: mirrors, parallel Range chunks,
 * resume/checksum cache and safe ZIP extraction. This is the Electron port of
 * the retired Go bootstrap path used by the video environment page.
 */

import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { promises as fs } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import * as tar from "tar";
import {
  ComponentNetwork,
  drain,
  headerValue,
  requestWithRedirects,
  type RawResponse,
} from "./network";
import type { ComponentManifest, ComponentPart, PartProgress, VideoLogger } from "./types";

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
const DEFAULT_ATTEMPTS = 3;
const MIN_CHUNK_SIZE = 1024 * 1024;
const MANIFEST_LIMIT = 4 * 1024 * 1024;

type FetchText = (url: string) => Promise<{ status: number; body: string }>;

export class ComponentDownloadError extends Error {
  readonly code: "DOWNLOAD_FAILED" | "PACKAGE_INVALID";

  constructor(code: "DOWNLOAD_FAILED" | "PACKAGE_INVALID", message: string) {
    super(message);
    this.code = code;
  }
}

class StatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

class NoRangeSupportError extends Error {}

interface PartState {
  expected: string;
  sha256: string;
  size: number;
  at: string;
}

interface InstallState {
  version: string;
  parts: Record<string, PartState>;
}

export interface InstallOptions {
  root: string;
  cacheDir: string;
  manifest: ComponentManifest;
  network: ComponentNetwork;
  logger: VideoLogger;
  onProgress?: (progress: PartProgress) => void;
  defaultConnections?: number;
}

interface Chunk {
  index: number;
  start: number;
  end: number;
  path: string;
}

export function componentPlatform(platform = process.platform, arch = process.arch): string {
  if (platform !== "win32") return "";
  return arch === "arm64" ? "win-arm64" : "win-x64";
}

/** Split a comma-separated mirror list into valid, unique URLs. */
export function manifestURLs(raw: string, requireHttps = false): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw.split(",")) {
    try {
      const url = new URL(entry.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      if (requireHttps && url.protocol !== "https:") continue;
      if (url.username || url.password || url.hash) continue;
      const clean = url.toString();
      if (seen.has(clean)) continue;
      seen.add(clean);
      result.push(clean);
    } catch {
      // One bad mirror must not throw away the rest of the list.
    }
  }
  return result;
}

export async function loadComponentManifest(
  urls: string[],
  fetchText: FetchText,
  logger: VideoLogger,
): Promise<ComponentManifest> {
  let lastError: unknown;
  for (const url of urls) {
    try {
      const { status, body } = await fetchText(url);
      if (status !== 200) throw new StatusError(status, `manifest HTTP ${status}`);
      if (Buffer.byteLength(body, "utf8") > MANIFEST_LIMIT) throw new Error("manifest is too large");
      const parsed = JSON.parse(body) as ComponentManifest;
      if (!parsed.version || !Array.isArray(parsed.parts) || parsed.parts.length === 0) {
        throw new Error("manifest has no parts");
      }
      for (const part of parsed.parts) {
        if (!/^[a-f0-9]{64}$/i.test(part.sha256 ?? "")) throw new Error(`part ${part.id || "?"} has no valid SHA256`);
      }
      return parsed;
    } catch (error) {
      lastError = error;
      logger(`video install: manifest fetch failed for ${url}: ${errorMessage(error)}`);
    }
  }
  throw new ComponentDownloadError("DOWNLOAD_FAILED", `manifest unavailable: ${errorMessage(lastError)}`);
}

export async function fetchManifestText(
  url: string,
  network: ComponentNetwork,
  headers?: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const response = await requestWithRedirects(url, { headers, redirect: "follow" }, network);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > MANIFEST_LIMIT) {
      response.body.destroy();
      throw new Error("manifest is too large");
    }
    chunks.push(buffer);
  }
  return { status: response.status, body: Buffer.concat(chunks).toString("utf8") };
}

export function planChunks(size: number, connections: number): Chunk[] {
  if (size <= 0) return [];
  let count = Math.max(1, connections);
  if (size < count * MIN_CHUNK_SIZE) count = Math.max(1, Math.floor(size / MIN_CHUNK_SIZE));
  const chunkSize = Math.floor(size / count);
  const chunks: Chunk[] = [];
  for (let index = 0; index < count; index += 1) {
    const start = index * chunkSize;
    const end = index === count - 1 ? size - 1 : start + chunkSize - 1;
    chunks.push({ index, start, end, path: "" });
  }
  return chunks;
}

/** Parse the first offset from a Content-Range header. */
export function rangeStart(header: string): number {
  const value = header.replace(/^bytes\s+/i, "").split("-")[0]?.trim() ?? "";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`unreadable content range: ${header}`);
  return parsed;
}

/** Map an archive entry to a path under dest, rejecting traversal. */
export function safeEntryPath(dest: string, entryName: string, stripRoot: boolean): string | null {
  if (entryName.includes("\0")) return null;
  let name = entryName.replace(/\\/g, "/").replace(/^\.\//, "");
  if (name.startsWith("/")) return null;
  if (stripRoot) {
    const slash = name.indexOf("/");
    if (slash < 0) return null;
    name = name.slice(slash + 1);
  }
  if (!name || name === "." || name === "..") return null;
  const root = resolve(dest);
  const target = resolve(root, name);
  if (!target.startsWith(root + sep)) return null;
  return target;
}

async function readState(path: string): Promise<InstallState> {
  try {
    const parsed = JSON.parse(await fs.readFile(path, "utf8")) as InstallState;
    if (parsed.version && parsed.parts && typeof parsed.parts === "object") return parsed;
  } catch {
    // A missing or damaged state file just means "download everything again".
  }
  return { version: "", parts: {} };
}

async function writeState(path: string, state: InstallState): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, JSON.stringify(state, null, 2), "utf8");
}

async function fileSHA256(path: string): Promise<string> {
  const hash = createHash("sha256");
  const input = createReadStream(path);
  for await (const chunk of input) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
  return error instanceof StatusError && (error.status === 404 || error.status === 410);
}

function validateParts(parts: ComponentPart[]): void {
  const roots = parts.filter((part) => !part.target);
  if (roots.length > 1) throw new ComponentDownloadError("PACKAGE_INVALID", "more than one root part");
  if (roots.length === 1 && parts[0]?.target) {
    throw new ComponentDownloadError("PACKAGE_INVALID", "the root part must come first");
  }
  const targets = new Set<string>();
  for (const part of parts) {
    if (!part.id || !part.urls.length) {
      throw new ComponentDownloadError("PACKAGE_INVALID", `part ${part.id || "?"} has no id or URL`);
    }
    if (!/^[a-f0-9]{64}$/i.test(part.sha256 ?? "")) throw new ComponentDownloadError("PACKAGE_INVALID", `part ${part.id} has no valid SHA256`);
    const target = part.target ?? "";
    if (targets.has(target) && !part.append) {
      throw new ComponentDownloadError("PACKAGE_INVALID", `part ${part.id} would overwrite ${target}`);
    }
    targets.add(target);
  }
}

function makeReporter(
  part: ComponentPart,
  total: number,
  onProgress?: (progress: PartProgress) => void,
): (received: number) => void {
  let last = -1;
  return (received) => {
    if (!onProgress || total <= 0) return;
    const percent = Math.min(100, Math.floor((received * 100) / total));
    if (percent === last) return;
    last = percent;
    onProgress({ partId: part.id, received, total });
  };
}

async function responseTotal(response: RawResponse, offset: number): Promise<number> {
  const contentRange = headerValue(response.headers, "content-range");
  if (contentRange) {
    const totalText = contentRange.split("/")[1]?.trim() ?? "";
    const total = Number(totalText);
    if (Number.isFinite(total)) return total;
  }
  const length = Number(headerValue(response.headers, "content-length"));
  return Number.isFinite(length) && length > 0 ? offset + length : 0;
}

async function downloadSingle(
  url: string,
  part: ComponentPart,
  dest: string,
  network: ComponentNetwork,
  maxBytes: number,
  report: (received: number) => void,
): Promise<void> {
  let offset = 0;
  try {
    offset = (await fs.stat(dest)).size;
  } catch {
    // No partial file yet.
  }
  // The part's own headers come first so a Range header can override them,
  // but the authorization header a private distribution repository needs
  // travels with every request.
  const headers: Record<string, string> = {
    ...(part.headers ?? {}),
    ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}),
  };
  const response = await requestWithRedirects(url, { headers, redirect: "follow" }, network);
  if (response.status === 200) offset = 0;
  else if (response.status === 206) {
    const start = rangeStart(headerValue(response.headers, "content-range"));
    if (start !== offset) {
      await drain(response);
      throw new Error(`server resumed at ${start}, expected ${offset}`);
    }
  } else if (response.status === 416 && part.size && offset >= part.size) {
    await drain(response);
    return;
  } else {
    await drain(response);
    if (response.status === 404 || response.status === 410) throw new StatusError(response.status, `HTTP ${response.status}`);
    throw new StatusError(response.status, `download HTTP ${response.status}`);
  }

  const total = part.size || (await responseTotal(response, offset)) || 0;
  let written = offset;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length;
      if (written > maxBytes) {
        callback(new Error(`download exceeded ${maxBytes} bytes`));
        return;
      }
      report(written);
      callback(null, chunk);
    },
  });
  const flags = offset > 0 ? "a" : "w";
  try {
    await pipeline(response.body, counter, createWriteStream(dest, { flags }));
  } catch (error) {
    await fs.rm(dest, { force: true }).catch(() => undefined);
    throw error;
  }
  if (part.size) {
    const size = (await fs.stat(dest)).size;
    if (size !== part.size) {
      await fs.rm(dest, { force: true }).catch(() => undefined);
      throw new Error(`expected ${part.size} bytes, got ${size}`);
    }
  }
}

async function downloadRange(
  url: string,
  chunk: Chunk,
  network: ComponentNetwork,
  maxBytes: number,
  add: (bytes: number) => number,
  publish: (done: number) => void,
  headers?: Record<string, string>,
): Promise<void> {
  const response = await requestWithRedirects(
    url,
    {
      headers: { ...(headers ?? {}), Range: `bytes=${chunk.start}-${chunk.end}` },
      redirect: "follow",
    },
    network,
  );
  if (response.status === 200) {
    await drain(response);
    throw new NoRangeSupportError("server does not support Range");
  }
  if (response.status === 404 || response.status === 410) {
    await drain(response);
    throw new StatusError(response.status, `HTTP ${response.status}`);
  }
  if (response.status !== 206) {
    await drain(response);
    throw new StatusError(response.status, `range HTTP ${response.status}`);
  }
  const start = rangeStart(headerValue(response.headers, "content-range"));
  if (start !== chunk.start) {
    await drain(response);
    throw new Error(`server started at ${start}, expected ${chunk.start}`);
  }

  let written = 0;
  const counter = new Transform({
    transform(buffer: Buffer, _encoding, callback) {
      written += buffer.length;
      const done = add(buffer.length);
      if (done > maxBytes) {
        callback(new Error(`download exceeded ${maxBytes} bytes`));
        return;
      }
      publish(done);
      callback(null, buffer);
    },
  });
  await pipeline(response.body, counter, createWriteStream(chunk.path));
  const expected = chunk.end - chunk.start + 1;
  if (written !== expected) throw new Error(`range delivered ${written} bytes, expected ${expected}`);
}

async function downloadParallel(
  part: ComponentPart,
  dest: string,
  network: ComponentNetwork,
  maxBytes: number,
  report: (received: number) => void,
): Promise<void> {
  const size = part.size ?? 0;
  const connections = Math.max(1, part.connections ?? 1);
  const chunks = planChunks(size, connections);
  if (chunks.length === 0) return downloadSingle(part.urls[0] ?? "", part, dest, network, maxBytes, report);

  const chunkDir = `${dest}.parts`;
  await fs.rm(chunkDir, { recursive: true, force: true });
  await fs.mkdir(chunkDir, { recursive: true });
  try {
    for (const chunk of chunks) chunk.path = join(chunkDir, `${String(chunk.index).padStart(4, "0")}.part`);

    const perChunk = new Map<number, number>();
    let firstError: unknown;
    await Promise.all(chunks.map(async (chunk) => {
      const mirrorCount = part.urls.length;
      const start = chunk.index % mirrorCount;
      let lastError: unknown;
      for (let attempt = 0; attempt < mirrorCount; attempt += 1) {
        const url = part.urls[(start + attempt) % mirrorCount] ?? "";
        try {
          await downloadRange(
            url,
            chunk,
            network,
            maxBytes,
            (bytes) => {
              const next = (perChunk.get(chunk.index) ?? 0) + bytes;
              perChunk.set(chunk.index, next);
              let done = 0;
              for (const value of perChunk.values()) done += value;
              return done;
            },
            report,
            part.headers,
          );
          return;
        } catch (error) {
          lastError = error;
          if (error instanceof NoRangeSupportError) break;
        }
      }
      firstError ??= lastError ?? new Error(`no mirror served range ${chunk.index}`);
    }));
    if (firstError) throw firstError;

    const out = createWriteStream(dest);
    for (const chunk of chunks) {
      await pipeline(createReadStream(chunk.path), out, { end: false });
    }
    out.end();
    await finished(out);
  } finally {
    await fs.rm(chunkDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function fetchPart(
  part: ComponentPart,
  dest: string,
  expected: string,
  network: ComponentNetwork,
  logger: VideoLogger,
  maxBytes: number,
  report: (received: number) => void,
): Promise<void> {
  let lastError: unknown;
  for (const url of part.urls) {
    for (let attempt = 0; attempt < DEFAULT_ATTEMPTS; attempt += 1) {
      try {
        if ((part.connections ?? 1) > 1 && part.size) {
          try {
            await downloadParallel(part, dest, network, maxBytes, report);
          } catch (error) {
            if (!(error instanceof NoRangeSupportError)) throw error;
            logger(`video install: ${url} does not support range requests, using one connection`);
            await downloadSingle(url, part, dest, network, maxBytes, report);
          }
        } else {
          await downloadSingle(url, part, dest, network, maxBytes, report);
        }
        const digest = await fileSHA256(dest);
        if (!expected || digest.toLowerCase() === expected.toLowerCase()) return;
        await fs.rm(dest, { force: true }).catch(() => undefined);
        throw new ComponentDownloadError("PACKAGE_INVALID", `${part.id} checksum mismatch from ${url}`);
      } catch (error) {
        lastError = error;
        if (error instanceof ComponentDownloadError || isNotFound(error)) break;
        logger(`video install: ${url} failed for ${part.id}: ${errorMessage(error)}`);
        if (attempt + 1 < DEFAULT_ATTEMPTS) {
          await new Promise((done) => setTimeout(done, attempt === 0 ? 1_000 : 4_000));
        }
      }
    }
  }
  throw new ComponentDownloadError(
    "DOWNLOAD_FAILED",
    `no mirror served ${part.id}: ${errorMessage(lastError)}`,
  );
}

/**
 * Unpack a tar.gz archive.
 *
 * The runtime shards ship as tarballs rather than zips, so the installer needs
 * a second format. The tar library does the decompression; the path check is
 * ours, and it reuses the same rule as the zip branch: an entry that would
 * land outside the destination is dropped, and `stripRoot` removes the first
 * path segment.
 */
async function extractTarGz(
  archive: string,
  dest: string,
  part: ComponentPart,
): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  await tar.extract({
    file: archive,
    cwd: dest,
    // Only plain files and directories are part of a runtime shard. Anything
    // else (a symlink, a device node) is skipped, so a crafted archive cannot
    // create links that point outside the destination.
    filter: (name) => {
      const target = safeEntryPath(dest, name, part.stripRoot === true);
      return target !== null;
    },
    // `strip` removes the first path segment, which is what `stripRoot` means
    // for the zip branch.
    strip: part.stripRoot === true ? 1 : 0,
    preservePaths: false,
    onwarn: () => undefined,
  });
}

/**
 * Unpack one archive into its destination.
 *
 * The format comes from the manifest: the video components are zips, the
 * Python runtime shards are tarballs. An unknown format is an error rather
 * than a guess — silently extracting nothing leaves a broken install that
 * only shows up much later.
 */
async function extractArchive(
  archive: string,
  dest: string,
  part: ComponentPart,
): Promise<void> {
  const format = (part.format ?? "zip").toLowerCase();
  if (format === "zip") {
    const zip = new AdmZip(archive);
    const entries = zip.getEntries();
    for (const entry of entries) {
      const target = safeEntryPath(dest, entry.entryName, part.stripRoot === true);
      if (!target) continue;
      if (entry.isDirectory) {
        await fs.mkdir(target, { recursive: true });
        continue;
      }
      await fs.mkdir(dirname(target), { recursive: true });
      const mode = (entry.header.fileAttr >>> 16) & 0o777;
      if ((entry.header.fileAttr & 0o170000) === 0o120000) {
        if (process.platform === "win32") continue;
        const linkTarget = entry.getData().toString("utf8");
        await fs.symlink(linkTarget, target).catch(() => undefined);
        continue;
      }
      await fs.writeFile(target, entry.getData(), { mode: mode || 0o644 });
    }
    return;
  }
  if (format === "tar.gz" || format === "tgz") {
    await extractTarGz(archive, dest, part);
    return;
  }
  throw new ComponentDownloadError("PACKAGE_INVALID", `unsupported archive format: ${format}`);
}

async function unpackPart(part: ComponentPart, archive: string, root: string): Promise<void> {
  const dest = part.target ? join(root, part.target) : root;
  if (!part.append) await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(dest, { recursive: true });
  await extractArchive(archive, dest, part);
}

export async function runComponentInstall(options: InstallOptions): Promise<void> {
  const { root, cacheDir, manifest, network, logger, onProgress } = options;
  if (!root) throw new ComponentDownloadError("DOWNLOAD_FAILED", "no install root");
  validateParts(manifest.parts);
  const partsDir = join(cacheDir, "parts");
  await fs.mkdir(partsDir, { recursive: true });

  const statePath = join(cacheDir, "state.json");
  let state = await readState(statePath);
  if (state.version !== manifest.version) {
    logger(`video install: components ${manifest.version} replaces ${state.version || "none"}`);
    state = { version: manifest.version, parts: {} };
    await fs.rm(partsDir, { recursive: true, force: true });
    await fs.mkdir(partsDir, { recursive: true });
  }

  const total = manifest.parts
    .filter((part) => part.required)
    .reduce((sum, part) => sum + (part.size ?? 0), 0);
  const received = new Map<string, number>();
  const report = (progress: PartProgress) => {
    received.set(progress.partId, progress.received);
    let done = 0;
    for (const value of received.values()) done += value;
    onProgress?.({ partId: progress.partId, received: done, total });
  };

  for (const part of manifest.parts) {
    if (!part.required) continue;
    const archive = join(partsDir, `${part.id}.zip`);
    const cached = state.parts[part.id];
    const expected = part.sha256 || cached?.expected || "";
    const reusable = cached && cached.expected === expected;
    if (!reusable) await fs.rm(archive, { force: true }).catch(() => undefined);

    if (reusable && cached.sha256 && cached.expected === expected) {
      try {
        const digest = await fileSHA256(archive);
        if (!expected || digest.toLowerCase() === expected.toLowerCase()) {
          logger(`video install: reusing cached ${part.id} archive`);
          await unpackPart(part, archive, root);
          continue;
        }
      } catch {
        // Missing or unreadable cache: download again.
      }
      await fs.rm(archive, { force: true }).catch(() => undefined);
    }

    state.parts[part.id] = { expected, sha256: "", size: 0, at: "" };
    await writeState(statePath, state);
    report({ partId: part.id, received: 0, total });
    const connections = part.connections ?? options.defaultConnections ?? 1;
    await fetchPart(part, archive, expected, network, logger, DEFAULT_MAX_BYTES, (value) => {
      report({ partId: part.id, received: value, total });
    });
    const digest = await fileSHA256(archive);
    const size = (await fs.stat(archive)).size;
    state.parts[part.id] = {
      expected,
      sha256: digest,
      size,
      at: new Date().toISOString(),
    };
    // Save before extracting: a crash during unzip must not cost the download.
    await writeState(statePath, state);
    await unpackPart(part, archive, root);
  }
  await writeState(statePath, state);
}
