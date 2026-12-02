/**
 * Safe extraction for a Dashboard front-end bundle (§6.2, §9).
 *
 * The zip-slip and single-root logic is the one the Python runtime already
 * uses (`supervisor/runtime-extractor.ts`); what differs is the allow-list:
 * a front-end bundle is HTML/JS/CSS/fonts/images only, never an executable and
 * never a symlink. Anything else rejects the *whole* archive — a bundle that is
 * partly wrong is not a bundle we half-trust.
 */

import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import AdmZip from "adm-zip";

import { detectSingleRoot, isSafeEntryPath } from "../supervisor/runtime-extractor";

/**
 * Extensions a front-end bundle may contain (§9).
 *
 * The list is broader than the doc's because the real build output needs it: a
 * bundle carrying one extension that is not here is rejected *whole*, so a
 * missing entry is not an edge case — it is every release failing to install.
 * `.webm` is the mascot animation and `.ts` is monaco's nls catalogue, which
 * ships as `*.d.ts` re-exports (inert static assets, never executed by the
 * browser). `extract.test.ts` asserts this list against the extensions the
 * `dashboard/` build actually emits, so a future format cannot slip through.
 */
export const DASHBOARD_ALLOWED_EXTENSIONS: readonly string[] = [
  ".html", ".htm", ".js", ".mjs", ".css", ".json", ".map", ".svg",
  ".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".txt",
  ".webm",
  ".ts",
];

/** Extensions that must reject the whole archive when present (§9). */
export const DASHBOARD_FORBIDDEN_EXTENSIONS: readonly string[] = [
  ".exe", ".dll", ".node", ".bat", ".cmd", ".ps1", ".sh", ".py", ".msi",
  // Not on the doc's list but equally unrunnable as a static asset.
  ".com", ".scr", ".vbs", ".jar", ".so", ".dylib", ".msix", ".appx",
];

/** Zip-bomb ceilings (§9). */
export const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_ENTRIES = 5000;

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

export type ExtractRejection =
  | "unsafe-entry"
  | "symlink"
  | "extension"
  | "too-large"
  | "too-many-entries";

export class DashboardExtractError extends Error {
  readonly reason: ExtractRejection;
  /** The offending entry, when the rejection is about one. */
  readonly entry?: string;

  constructor(reason: ExtractRejection, message: string, entry?: string) {
    super(message);
    this.name = "DashboardExtractError";
    this.reason = reason;
    this.entry = entry;
  }
}

/** Entry name with the separators and trailing slashes normalized. */
export function normalizeEntryName(name: string): string {
  return name.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

/** Extension test used by both the allow-list and the reject-list. */
export function entryExtension(name: string): string {
  const normalized = normalizeEntryName(name);
  if (!normalized) return "";
  return extname(basename(normalized)).toLowerCase();
}

/**
 * Pre-flight the archive before a single byte is written: path traversal,
 * symlinks, extensions, entry count and total size.
 */
export function inspectEntries(
  entries: readonly { entryName: string; header: { attr: number; size?: number } }[],
): void {
  if (entries.length > MAX_ENTRIES) {
    throw new DashboardExtractError(
      "too-many-entries",
      `dashboard archive has ${entries.length} entries (limit ${MAX_ENTRIES})`,
    );
  }
  let total = 0;
  for (const entry of entries) {
    const name = normalizeEntryName(entry.entryName);
    if (!name) continue;
    if (!isSafeEntryPath(entry.entryName)) {
      throw new DashboardExtractError("unsafe-entry", `unsafe entry in dashboard archive: ${JSON.stringify(entry.entryName)}`, entry.entryName);
    }
    if (((entry.header.attr >>> 16) & S_IFMT) === S_IFLNK) {
      throw new DashboardExtractError("symlink", `symlink in dashboard archive: ${JSON.stringify(entry.entryName)}`, entry.entryName);
    }
    const ext = entryExtension(name);
    if (!ext) {
      // A directory (or an extension-less file): directories are fine, but a
      // plain file with no extension is not part of any build output.
      if (!entry.entryName.replace(/\\/g, "/").endsWith("/")) {
        throw new DashboardExtractError("extension", `extension-less file in dashboard archive: ${JSON.stringify(entry.entryName)}`, entry.entryName);
      }
      continue;
    }
    if (DASHBOARD_FORBIDDEN_EXTENSIONS.includes(ext)) {
      throw new DashboardExtractError("extension", `forbidden extension in dashboard archive: ${JSON.stringify(entry.entryName)}`, entry.entryName);
    }
    if (!DASHBOARD_ALLOWED_EXTENSIONS.includes(ext)) {
      throw new DashboardExtractError("extension", `extension not allowed in dashboard archive: ${JSON.stringify(entry.entryName)}`, entry.entryName);
    }
    total += Number(entry.header.size ?? 0) || 0;
    if (total > MAX_UNCOMPRESSED_BYTES) {
      throw new DashboardExtractError(
        "too-large",
        `dashboard archive expands past ${MAX_UNCOMPRESSED_BYTES} bytes`,
      );
    }
  }
}

/** Count files and sum their sizes; used again after extraction as a second gate. */
export function measureTree(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else {
        files += 1;
        bytes += stat.size;
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

/**
 * Extract `zipPath` into `destDir` (which must not exist yet).
 *
 * A single wrapper directory is stripped, matching the runtime extractor: a
 * front-end zip built from `dashboard/` often arrives as `<name>/index.html`.
 */
export function extractDashboardZip(zipPath: string, destDir: string): void {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  const fileEntries = entries.filter((entry) => !entry.isDirectory);
  if (fileEntries.length === 0) {
    throw new DashboardExtractError("extension", "dashboard archive is empty");
  }
  inspectEntries(entries);

  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  zip.extractAllTo(destDir, true);

  const root = detectSingleRoot(fileEntries.map((entry) => entry.entryName));
  if (root && !entries.some((entry) => entry.entryName.replace(/\\/g, "/") === "index.html")) {
    const inner = join(destDir, root);
    let stat: ReturnType<typeof statSync> | null = null;
    try {
      stat = statSync(inner);
    } catch {
      stat = null;
    }
    if (stat?.isDirectory()) {
      // Move every child up one level, then drop the wrapper.
      for (const name of readdirSync(inner)) {
        const from = join(inner, name);
        const to = join(destDir, name);
        rmSync(to, { recursive: true, force: true });
        // Same parent directory, so rename never crosses a device.
        renameSync(from, to);
      }
      rmSync(inner, { recursive: true, force: true });
    }
  }

  const measured = measureTree(destDir);
  if (measured.files === 0) {
    throw new DashboardExtractError("extension", "dashboard archive extracted no files");
  }
  if (measured.bytes > MAX_UNCOMPRESSED_BYTES) {
    throw new DashboardExtractError("too-large", `dashboard bundle expands past ${MAX_UNCOMPRESSED_BYTES} bytes`);
  }
}
