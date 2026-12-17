/**
 * Python runtime shard installer.
 *
 * Uses the same proven mirror / Range / resume / SHA256 pipeline as the video
 * component installer, but extracts tar.gz shards and can install one optional
 * part on demand. The shell is the sole owner of the manifest URL.
 */

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { x as extractTar } from "tar";
import {
  ComponentDownloadError,
  fetchManifestText,
  loadComponentManifest,
  manifestURLs,
  runComponentInstall,
  safeEntryPath,
} from "../video/download";
import { ComponentNetwork } from "../video/network";
import type { ComponentPart, VideoLogger } from "../video/types";
import { RuntimeInstallError, type RuntimeInstallOptions, type RuntimeManifest } from "./types";

/** Convert Electron platform/arch to the shard manifest's platform key. */
export function runtimePlatform(platform = process.platform, arch = process.arch): string {
  if (platform === "win32") return arch === "arm64" ? "windows-arm64" : "windows-amd64";
  if (platform === "darwin") return arch === "arm64" ? "darwin-arm64" : "darwin-amd64";
  if (platform === "linux") return arch === "arm64" ? "linux-arm64" : "linux-amd64";
  return `${platform}-${arch}`;
}

/** Build the manifest mirror list from a configured URL (version-decoupled). */
export function runtimeManifestURLs(raw: string, plat = runtimePlatform()): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  // A URL already ending in manifest.json is used verbatim; a base URL gets
  // <platform>/manifest.json appended, matching pack_portable_shards.py.
  const urls = trimmed.includes("manifest.json")
    ? trimmed
    : trimmed
        .split(",")
        .map((entry) => {
          const base = entry.trim().replace(/\/+$/, "");
          return `${base}/${plat}/manifest.json`;
        })
        .join(",");
  return manifestURLs(urls);
}

/** Load a runtime manifest, optionally verifying its own SHA256. */
export async function loadRuntimeManifest(
  urls: string[],
  network: ComponentNetwork,
  logger: VideoLogger,
  expectedSHA256?: string,
): Promise<RuntimeManifest> {
  if (!urls.length) {
    throw new RuntimeInstallError("RUNTIME_UNAVAILABLE", "no runtime manifest URL configured");
  }
  if (expectedSHA256) {
    // Verify raw response bytes before parsing. Use the first reachable mirror;
    // the part downloader independently verifies every shard.
    let lastError: unknown;
    for (const url of urls) {
      try {
        const { status, body } = await fetchManifestText(url, network);
        if (status !== 200) throw new Error(`manifest HTTP ${status}`);
        const digest = createHash("sha256").update(body, "utf8").digest("hex");
        if (digest.toLowerCase() !== expectedSHA256.toLowerCase()) {
          throw new ComponentDownloadError("PACKAGE_INVALID", "runtime manifest sha256 mismatch");
        }
        break;
      } catch (error) {
        lastError = error;
        logger(`runtime install: manifest check failed for ${url}: ${String(error)}`);
      }
    }
    if (lastError) throw lastError;
  }
  const manifest = await loadComponentManifest(urls, async (url) => fetchManifestText(url, network), logger);
  if (manifest.platform && manifest.platform !== runtimePlatform()) {
    throw new RuntimeInstallError(
      "PACKAGE_INVALID",
      `runtime platform mismatch: manifest=${manifest.platform} host=${runtimePlatform()}`,
    );
  }
  return manifest as RuntimeManifest;
}

/** tar.gz extraction with zip-slip protection, mirroring safeEntryPath. */
export async function extractTarGz(
  archive: string,
  dest: string,
  part: ComponentPart,
): Promise<void> {
  await extractTar({
    file: archive,
    cwd: dest,
    gzip: true,
    strip: part.stripRoot ? 1 : 0,
    filter: (entryPath: string) => safeEntryPath(dest, entryPath, false) !== null,
    preservePaths: false,
    strict: true,
  });
}

/** Install runtime shards. Omit partIDs to install all required parts. */
export async function installRuntime(options: RuntimeInstallOptions): Promise<void> {
  const { manifest, partIDs, root } = options;
  if (partIDs?.length) {
    const known = new Set(manifest.parts.map((part) => part.id));
    for (const id of partIDs) {
      if (!known.has(id)) throw new RuntimeInstallError("NOT_FOUND", `unknown runtime part ${id}`);
    }
    for (const part of manifest.parts) {
      if (partIDs.includes(part.id) && !part.target) {
        throw new RuntimeInstallError("PACKAGE_INVALID", `refusing to install root part ${part.id}`);
      }
    }
  }
  await runComponentInstall({
    ...options,
    manifest,
    partIDs,
    archiveSuffix: ".tar.gz",
    extract: extractTarGz,
    defaultConnections: options.defaultConnections ?? 4,
    onProgress: options.onProgress,
  });
}

/** Check whether the installed runtime directory contains a usable Python. */
export async function runtimeReady(root: string, plat = process.platform): Promise<boolean> {
  const exe = join(root, "runtime", plat === "win32" ? "python.exe" : "bin/python3");
  try {
    await fs.access(exe);
    return true;
  } catch {
    return false;
  }
}
