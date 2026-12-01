import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExternalAppConfig, ExternalAppKind } from "../../shared/ipc-contract";

/**
 * Shell-owned storage for configured external applications.
 *
 * The list lives next to the other client settings in the user-data
 * directory, never in the source tree: a configured path points at a folder on
 * this machine, so it must not travel with the build. Nothing here is
 * hardcoded — an entry only exists once the user adds it.
 */

export const EXTERNAL_APP_KINDS: readonly ExternalAppKind[] = ["cli", "mcp"];

const MAX_ENTRIES = 32;
const MAX_NAME_LEN = 60;
const MAX_PATH_LEN = 512;
const MAX_COMMAND_LEN = 512;
const MAX_ARGS = 32;
const MAX_ARG_LEN = 512;
const MAX_DESCRIPTION_LEN = 200;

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
        .map((entry) => sanitizeEntry(entry))
        .filter((entry): entry is ExternalAppConfig => entry !== null)
        .slice(0, MAX_ENTRIES);
    } catch {
      return [];
    }
  }

  /** Persist the whole list. Entries are sanitized on the way in. */
  save(entries: ExternalAppConfig[]): ExternalAppConfig[] {
    const clean = entries
      .map((entry) => sanitizeEntry(entry))
      .filter((entry): entry is ExternalAppConfig => entry !== null)
      .slice(0, MAX_ENTRIES);
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(clean, null, 2), "utf8");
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
  };
}

function str(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}
