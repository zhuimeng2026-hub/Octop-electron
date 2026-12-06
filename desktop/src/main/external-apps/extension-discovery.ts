import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MANIFEST_FILE_NAME,
  type ExtensionManifest,
  parseExtensionManifest,
} from "./extension-manifest";

/**
 * Read-only discovery of installed extensions.
 *
 * Three roots are scanned, in priority order: managed components, the user's
 * own `extensions/` directory, and the directories of already-configured
 * entries. A later sighting of the same id never overrides an earlier one.
 * Nothing here creates a directory or writes a file.
 */

export interface DiscoveredExtension {
  manifest: ExtensionManifest;
  /** Absolute directory that holds the manifest. */
  directory: string;
  /** Where the manifest was found, for diagnostics. */
  source: "managed" | "user" | "configured";
}

export interface RejectedExtension {
  /** Absolute directory whose manifest was rejected. */
  directory: string;
  source: "managed" | "user" | "configured";
  /** Machine-readable reason. */
  code: string;
  /** Human-readable reason for the UI. */
  message: string;
}

export interface DiscoveryResult {
  extensions: DiscoveredExtension[];
  rejected: RejectedExtension[];
}

export interface DiscoveryOptions {
  appDataDirectory: string;
  /** Absolute directories of already-configured entries (highest-numbered priority). */
  configuredDirectories?: readonly string[];
}

interface Candidate {
  directory: string;
  source: RejectedExtension["source"];
}

/** List immediate child directories of `root`, or [] when it does not exist. */
function childDirectories(root: string): Candidate[] {
  if (!existsSync(root)) return [];
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  return names.map((name) => ({ directory: join(root, name), source: "user" as const }));
}

/** Scan for manifests under the configured roots. Always read-only. */
export function discoverExtensions(options: DiscoveryOptions): DiscoveryResult {
  const appData = options.appDataDirectory;
  const candidates: Candidate[] = [
    ...childDirectories(join(appData, "components")).map((c) => ({ ...c, source: "managed" as const })),
    ...childDirectories(join(appData, "extensions")),
    ...(options.configuredDirectories ?? []).map((directory) => ({
      directory,
      source: "configured" as const,
    })),
  ];

  const extensions: DiscoveredExtension[] = [];
  const rejected: RejectedExtension[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const manifestPath = join(candidate.directory, MANIFEST_FILE_NAME);
    if (!existsSync(manifestPath)) continue;

    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    } catch (error) {
      rejected.push({
        directory: candidate.directory,
        source: candidate.source,
        code: "MANIFEST_INVALID",
        message: `manifest 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    const parsed = parseExtensionManifest(raw);
    if (!parsed.ok) {
      rejected.push({
        directory: candidate.directory,
        source: candidate.source,
        code: parsed.code,
        message: parsed.message,
      });
      continue;
    }

    // Managed first, then user, then configured: candidates are ordered by
    // priority, so the first sighting of an id wins.
    if (seen.has(parsed.manifest.id)) continue;
    seen.add(parsed.manifest.id);
    extensions.push({
      manifest: parsed.manifest,
      directory: candidate.directory,
      source: candidate.source,
    });
  }

  return { extensions, rejected };
}
