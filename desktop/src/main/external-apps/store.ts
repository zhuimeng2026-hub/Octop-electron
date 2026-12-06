import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExternalAppConfig, ExternalAppKind, ExtensionInstance, ExtensionManifest } from "../../shared/ipc-contract";

/**
 * Shell-owned storage for configured external applications.
 *
 * The list lives next to the other client settings in the user-data
 * directory, never in the source tree: a configured path points at a folder on
 * this machine, so it must not travel with the build. Nothing here is
 * hardcoded — an entry only exists once the user adds it.
 *
 * On disk the file holds **instances** (a manifest id plus whitelisted user
 * overrides), not a copy of the manifest. Legacy flat entries are still read
 * and are upgraded to the instance shape on the next write. The in-memory API
 * stays `ExternalAppConfig[]` so the rest of the shell does not need to change.
 */

export const EXTERNAL_APP_KINDS: readonly ExternalAppKind[] = ["cli", "mcp"];

const MAX_ENTRIES = 32;
const MAX_NAME_LEN = 60;
const MAX_PATH_LEN = 512;
const MAX_COMMAND_LEN = 512;
const MAX_ARGS = 32;
const MAX_ARG_LEN = 512;
const MAX_DESCRIPTION_LEN = 200;

/** Keys a user instance may override. Identity fields never appear here. */
const ALLOWED_OVERRIDE_KEYS = new Set(["path", "name", "transport.url", "transport.headers"]);

export class ExternalAppStore {
  private readonly filePath: string;
  /** Where the list used to live, read once when the new file is absent. */
  private readonly legacyPaths: readonly string[];

  constructor(filePath: string, legacyPaths: readonly string[] = []) {
    this.filePath = filePath;
    this.legacyPaths = legacyPaths;
  }

  /** The stored entries, oldest first. A broken file yields an empty list. */
  load(): ExternalAppConfig[] {
    return this.readFrom(this.filePath);
  }

  /**
   * Adopt the list from where it used to live.
   *
   * The application moved its data next to the executable, so a list written
   * to the old location would otherwise be lost. This runs once at boot, not
   * on every read: a read that migrated would silently merge the old entries
   * into a list the user is editing.
   *
   * Returns the entries that were carried over.
   */
  migrate(): ExternalAppConfig[] {
    if (existsSync(this.filePath)) return [];
    for (const legacy of this.legacyPaths) {
      const migrated = this.readFrom(legacy);
      if (migrated.length > 0) {
        this.save(migrated);
        return migrated;
      }
    }
    return [];
  }

  /** Read and sanitize one file. A broken or missing file yields an empty list. */
  private readFrom(path: string): ExternalAppConfig[] {
    if (!existsSync(path)) return [];
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
      const entries = Array.isArray(raw) ? raw : [];
      return entries
        .map((entry) => this.readEntry(entry))
        .filter((entry): entry is ExternalAppConfig => entry !== null)
        .slice(0, MAX_ENTRIES);
    } catch {
      return [];
    }
  }

  /** Read one stored record: a new instance or a legacy flat entry. */
  private readEntry(raw: unknown): ExternalAppConfig | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    if (isExtensionInstance(record)) {
      return instanceToConfig(record);
    }
    return sanitizeEntry(record);
  }

  /** Persist the whole list as instances. Entries are sanitized on the way in. */
  save(entries: ExternalAppConfig[]): ExternalAppConfig[] {
    const clean = entries
      .map((entry) => sanitizeEntry(entry))
      .filter((entry): entry is ExternalAppConfig => entry !== null)
      .slice(0, MAX_ENTRIES);
    const instances = clean.map((entry) => configToInstance(entry));
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(instances, null, 2), "utf8");
    return clean;
  }

  /**
   * Insert or replace one entry by id.
   *
   * The id is preserved when the caller edits an existing entry and generated
   * when a new one is added, so the sidebar can address entries it knows.
   */
  upsert(entry: ExternalAppConfig): ExternalAppConfig[] {
    const clean = sanitizeEntry(entry);
    if (!clean) return this.load();
    const entries = this.load();
    const index = entries.findIndex((item) => item.id === clean.id);
    if (index >= 0) entries[index] = clean;
    else entries.push(clean);
    return this.save(entries);
  }

  /** Remove one entry. Returns the remaining list. */
  remove(id: string): ExternalAppConfig[] {
    return this.save(this.load().filter((entry) => entry.id !== id));
  }
}

/** Where the external-application list lives inside the application data directory. */
export function defaultExternalAppsPath(appDataDir: string): string {
  return join(appDataDir, "external-apps.json");
}

/**
 * Convert a runtime config into the persisted instance shape.
 *
 * Only fields from the override whitelist are written. Identity fields
 * (`id`, `kind`, `transport.type`) live in the inlined manifest instead and
 * can never be changed by a user override.
 */
export function configToInstance(entry: ExternalAppConfig): ExtensionInstance {
  const manifest: ExtensionManifest = {
    schemaVersion: 1,
    id: entry.id,
    name: { en: entry.name },
    kind: entry.kind,
    transport: {
      type: "stdio",
      command: entry.command,
      args: entry.args,
    },
    workingDirectory: entry.cwd ?? ".",
    capabilities: { tools: entry.kind === "mcp", resources: false, prompts: false },
  };
  // The path is a user-owned field (the app directory they picked), so it is
  // stored as an override. That keeps reads round-tripping instead of losing
  // the directory when the flat entry is upgraded to an instance.
  const overrides: ExtensionInstance["overrides"] = {
    path: entry.path,
    ...(entry.remoteUrl ? { "transport.url": entry.remoteUrl } : {}),
    ...(entry.remoteHeaders ? { "transport.headers": entry.remoteHeaders } : {}),
  };
  return {
    id: entry.id,
    manifestId: entry.id,
    enabled: entry.enabled,
    inlineManifest: manifest,
    ...(entry.transport === "streamable_http" ? { inlineTransport: "streamable_http" as const } : {}),
    overrides,
  };
}

/** Rebuild a runtime config from a stored instance, applying whitelisted overrides. */
export function instanceToConfig(instance: ExtensionInstance): ExternalAppConfig | null {
  const manifest = instance.inlineManifest;
  if (!manifest) return null;
  const overrides = sanitizeOverrides(instance.overrides);
  // Identity fields come from the manifest; overrides may never replace them.
  const command = manifest.transport.type === "stdio" ? manifest.transport.command : "streamable_http";
  const args = manifest.transport.type === "stdio" ? manifest.transport.args : [];
  const name = overrides.name || manifest.name.en || manifest.name.zh || instance.manifestId;
  const path = overrides.path || ".";
  const remote = instance.inlineTransport === "streamable_http" || manifest.transport.type === "streamable_http";
  return sanitizeEntry({
    id: instance.id,
    name,
    kind: manifest.kind === "mcp" ? "mcp" : "cli",
    path,
    command,
    args,
    cwd: manifest.workingDirectory || null,
    description: null,
    enabled: instance.enabled !== false,
    ...(remote
      ? {
          transport: "streamable_http" as const,
          remoteUrl: overrides["transport.url"] ?? (manifest.transport.type === "streamable_http" ? manifest.transport.url : ""),
          remoteHeaders: overrides["transport.headers"] ?? (manifest.transport.type === "streamable_http" ? manifest.transport.headers : {}),
        }
      : {}),
  });
}

/** Keep only whitelisted override keys, with sane lengths. */
export function sanitizeOverrides(raw: unknown): NonNullable<ExtensionInstance["overrides"]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: NonNullable<ExtensionInstance["overrides"]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_OVERRIDE_KEYS.has(key)) continue;
    if (key === "path" && typeof value === "string") result.path = str(value, MAX_PATH_LEN);
    if (key === "name" && typeof value === "string") result.name = str(value, MAX_NAME_LEN);
    if (key === "transport.url" && typeof value === "string") result["transport.url"] = str(value, MAX_PATH_LEN);
    if (key === "transport.headers" && value && typeof value === "object" && !Array.isArray(value)) {
      const headers: Record<string, string> = {};
      for (const [h, v] of Object.entries(value as Record<string, unknown>)) {
        if (typeof v === "string") headers[h] = str(v, 512);
      }
      result["transport.headers"] = headers;
    }
  }
  return result;
}

/** Whether a stored record uses the new instance shape. */
export function isExtensionInstance(raw: Record<string, unknown>): raw is ExtensionInstance & Record<string, unknown> {
  return typeof raw.manifestId === "string" && typeof raw.id === "string";
}

/**
 * Validate and normalize one entry.
 *
 * Returns null when the entry cannot be repaired into a usable shape — a
 * missing id, an unknown kind, or an empty path. Everything else is clamped
 * to a sane length so a hand-edited file cannot bloat the store.
 */
export function sanitizeEntry(raw: unknown): ExternalAppConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;

  const id = str(entry.id, 64);
  if (!id) return null;

  const kind = entry.kind === "mcp" ? "mcp" : entry.kind === "cli" ? "cli" : null;
  if (!kind) return null;

  const path = str(entry.path, MAX_PATH_LEN);
  if (!path) return null;

  const command = str(entry.command, MAX_COMMAND_LEN);
  if (!command) return null;

  const args = Array.isArray(entry.args)
    ? entry.args
        .map((arg) => str(arg, MAX_ARG_LEN))
        .filter((arg): arg is string => arg.length > 0)
        .slice(0, MAX_ARGS)
    : [];

  const name = str(entry.name, MAX_NAME_LEN) || id;

  return {
    id,
    name,
    kind,
    path,
    command,
    args,
    cwd: str(entry.cwd, MAX_PATH_LEN) || null,
    description: str(entry.description, MAX_DESCRIPTION_LEN) || null,
    enabled: entry.enabled !== false,
    ...(entry.transport === "streamable_http" ? { transport: "streamable_http" as const } : {}),
    ...(typeof entry.remoteUrl === "string" ? { remoteUrl: str(entry.remoteUrl, MAX_PATH_LEN) } : {}),
    ...(entry.remoteHeaders && typeof entry.remoteHeaders === "object" && !Array.isArray(entry.remoteHeaders)
      ? { remoteHeaders: sanitizeOverrides({ "transport.headers": entry.remoteHeaders })["transport.headers"] ?? {} }
      : {}),
  };
}

function str(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}
