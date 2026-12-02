import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ClientSettings } from "../../shared/ipc-contract";

/**
 * Shell-owned client settings, persisted separately from ``config.json``. The
 * renderer may read/write these through the bridge but can never point the
 * update check at another host or authorize an install (§5.3 / §6.2).
 */

const DEFAULTS: ClientSettings = {
  launchAtLogin: false,
  closeBehavior: "tray",
  themeBackground: "system",
  stableOnly: true,
  dashboardAutoUpdate: true,
};

const SETTING_KEYS = new Set(Object.keys(DEFAULTS));

export class ClientSettingsStore {
  private readonly filePath: string;
  /** Where the settings used to live, read once when the new file is absent. */
  private readonly legacyPaths: readonly string[];

  constructor(filePath: string, legacyPaths: readonly string[] = []) {
    this.filePath = filePath;
    this.legacyPaths = legacyPaths;
  }

  load(): ClientSettings {
    return this.readFrom(this.filePath) ?? { ...DEFAULTS };
  }

  /**
   * Adopt the settings from where they used to live.
   *
   * The application moved its data next to the executable, so settings written
   * to the old location would otherwise be lost. This runs once at boot, not
   * on every read: a read that migrated would overwrite the current settings
   * with the old ones on every start.
   */
  migrate(): void {
    if (existsSync(this.filePath)) return;
    for (const legacy of this.legacyPaths) {
      const migrated = this.readFrom(legacy);
      if (migrated) {
        this.save(migrated);
        return;
      }
    }
  }

  /** Read one file. Returns null when it is missing or unreadable. */
  private readFrom(path: string): ClientSettings | null {
    if (!existsSync(path)) return null;
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const out = { ...DEFAULTS };
      for (const key of SETTING_KEYS) {
        const value = raw[key];
        if (value === undefined) continue;
        // Basic shape validation: only accept known scalar values.
        if (key === "stableOnly" || key === "launchAtLogin" || key === "dashboardAutoUpdate") {
          if (typeof value === "boolean") (out as Record<string, unknown>)[key] = value;
        } else if (typeof value === "string") {
          (out as Record<string, unknown>)[key] = value;
        }
      }
      return out;
    } catch {
      return null;
    }
  }

  save(patch: Partial<ClientSettings>): ClientSettings {
    const next = { ...this.load(), ...patch };
    const sanitized: Record<string, unknown> = {};
    for (const key of SETTING_KEYS) {
      const value = (next as Record<string, unknown>)[key];
      if (key === "stableOnly" || key === "launchAtLogin" || key === "dashboardAutoUpdate") {
        sanitized[key] = value === true;
      } else if (key === "closeBehavior") {
        sanitized[key] = value === "quit" ? "quit" : "tray";
      } else if (key === "themeBackground") {
        sanitized[key] = ["system", "light", "dark"].includes(String(value))
          ? value
          : "system";
      }
    }
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(sanitized, null, 2), "utf8");
    return sanitized as unknown as ClientSettings;
  }
}

export function defaultClientSettingsPath(userDataDir: string): string {
  return join(userDataDir, "desktop-settings.json");
}
