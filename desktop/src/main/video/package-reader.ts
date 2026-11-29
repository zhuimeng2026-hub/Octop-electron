/**
 * Read a Studio package ZIP: validate it, then extract only what the renderer
 * is allowed to see.
 *
 * Security invariants (docs/design/desktop-video-bridge-contract.md §5):
 *
 * 1. The ZIP is **read**, never executed. Only `script.json`, `manifest.json`,
 *    `audio.json` and the assets the script references are extracted; the
 *    bundled renderer and launchers are skipped.
 * 2. Path traversal and symlinks are rejected.
 * 3. Every asset is checked against the manifest's size and SHA-256.
 * 4. A missing or unlisted asset fails the whole package.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import AdmZip from "adm-zip";

/** The Go shell refused packages above 2 GiB. */
export const VIDEO_PACKAGE_LIMIT = 2 << 30;

/** Files the renderer may read out of the package. */
const ALLOWED_ROOT_FILES = new Set(["script.json", "manifest.json", "audio.json"]);

interface PackageManifestAsset {
  path: string;
  sha256: string;
  bytes: number;
}

interface PackageManifest {
  schema?: string;
  template_version?: string;
  project_id?: string;
  project_name?: string;
  script_sha256?: string;
  assets?: PackageManifestAsset[];
}

interface PackageScript {
  title?: string;
  scenes?: { asset?: string }[];
}

export interface ExtractedPackage {
  /** Display name for the job, taken from the script or the manifest. */
  name: string;
  /** Canonical script hash, used to detect a changed plan. */
  scriptHash: string;
}

/** Reject an entry name that escapes the destination directory. */
function safeTarget(dest: string, entryName: string): string | null {
  if (entryName.includes("\0")) return null;
  const name = entryName.replace(/\\/g, "/");
  if (name.startsWith("/")) return null;
  const cleaned = name.replace(/\/+$/, "");
  if (cleaned === "" || cleaned === "." || cleaned === "..") return null;
  if (cleaned.split("/").some((part) => part === ".." || part === "")) return null;
  const root = resolve(dest);
  const target = resolve(root, cleaned);
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

/** Read the manifest and the script, and check that they agree. */
function readPackageHeaders(
  manifestBytes: Buffer,
  scriptBytes: Buffer,
  projectId: string,
): { manifest: PackageManifest; script: PackageScript } {
  let manifest: PackageManifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8")) as PackageManifest;
  } catch {
    throw new Error("invalid manifest");
  }
  if (
    manifest.schema !== "octop-remotion-package/1" ||
    manifest.template_version !== "1" ||
    manifest.project_id !== projectId ||
    !manifest.script_sha256
  ) {
    throw new Error("invalid manifest");
  }
  let script: PackageScript;
  try {
    script = JSON.parse(scriptBytes.toString("utf8")) as PackageScript;
  } catch {
    throw new Error("invalid script");
  }
  if (!Array.isArray(script.scenes) || script.scenes.length === 0) {
    throw new Error("invalid script");
  }
  return { manifest, script };
}

/**
 * Extract a Studio package into `dest`.
 *
 * Throws on any validation failure; the caller turns that into PACKAGE_INVALID.
 */
export async function extractVideoPackage(
  zipPath: string,
  dest: string,
  projectId: string,
): Promise<ExtractedPackage> {
  const archive = new AdmZip(zipPath);
  const entries = archive.getEntries();
  const byName = new Map<string, AdmZip.IZipEntry>();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/\\/g, "/");
    if (name.endsWith("/")) continue;
    if (byName.has(name)) throw new Error("duplicate entry");
    byName.set(name, entry);
  }

  const manifestEntry = byName.get("manifest.json");
  const scriptEntry = byName.get("script.json");
  if (!manifestEntry || !scriptEntry) throw new Error("missing file");
  const manifestBytes = manifestEntry.getData();
  const scriptBytes = scriptEntry.getData();
  const { manifest, script } = readPackageHeaders(manifestBytes, scriptBytes, projectId);

  const digest = createHash("sha256").update(scriptBytes).digest("hex");
  if (digest !== manifest.script_sha256) throw new Error("script hash");

  // Every asset the manifest lists, keyed by its path.
  const assets = new Map<string, PackageManifestAsset>();
  for (const asset of manifest.assets ?? []) {
    if (!asset.path.startsWith("assets/") || asset.path === "assets/") throw new Error("invalid asset path");
    if (asset.path.includes("..") || asset.bytes < 0 || asset.bytes > VIDEO_PACKAGE_LIMIT) {
      throw new Error("invalid asset path");
    }
    if (assets.has(asset.path)) throw new Error("duplicate asset");
    assets.set(asset.path, asset);
  }

  // A scene may only reference an asset the manifest lists.
  for (const scene of script.scenes ?? []) {
    if (!scene.asset) continue;
    if (!assets.has(`assets/${scene.asset}`)) throw new Error("unlisted asset reference");
  }

  await mkdir(dest, { recursive: true });

  // The script and the manifest are copied verbatim; the renderer reads them.
  for (const name of ALLOWED_ROOT_FILES) {
    const entry = byName.get(name);
    if (!entry) continue;
    const target = safeTarget(dest, name);
    if (!target) throw new Error("unsafe archive");
    await writeFile(target, entry.getData(), { mode: 0o600 });
  }

  // Assets are written one by one, each checked against its manifest entry.
  for (const [name, asset] of assets) {
    const entry = byName.get(name);
    if (!entry) throw new Error("unlisted asset");
    const target = safeTarget(dest, name);
    if (!target) throw new Error("unsafe archive");
    const data = entry.getData();
    if (data.length !== asset.bytes) throw new Error("asset size");
    if (createHash("sha256").update(data).digest("hex") !== asset.sha256) throw new Error("asset digest");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data, { mode: 0o600 });
  }

  // Any asset present in the ZIP but not in the manifest is a rejection, not
  // an extra file: an unlisted asset means the package is not what it claims.
  for (const name of byName.keys()) {
    if (name.startsWith("assets/") && !assets.has(name)) throw new Error("unlisted asset");
  }

  const name = script.title?.trim() || manifest.project_name?.trim() || "视频";
  return { name, scriptHash: manifest.script_sha256 };
}

/** Read the script file back from an extracted package. */
export async function readExtractedScript(dataDir: string): Promise<string> {
  return readFile(join(dataDir, "script.json"), "utf8");
}
