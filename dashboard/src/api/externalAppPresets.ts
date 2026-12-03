/**
 * Known external applications and how to configure them.
 *
 * The customer-facing desktop shell renders a compact navigation that does
 * not include the sidebar's external-application group, so the video tools it
 * depends on (Capsule Cinema for re-rendering, rea-video for breakdowns) would
 * otherwise be unreachable: the user could not configure them at all.
 *
 * A preset knows the application directory, the MCP server inside it and the
 * interpreter that runs it. Configuring one is a single save — the shell
 * validates it and reports why it cannot be used.
 *
 * The paths are resolved by the shell, not here: the renderer has no
 * filesystem access, so a directory hard-coded in this file would silently
 * break whenever the project lives somewhere else. The shell probes its
 * candidate folders and reports what it found.
 */

import { listExternalApps, saveExternalApp } from "./externalApps";
import { normalizeExternalAppDir } from "../utils/externalAppPath";
import type {
  ExternalAppConfig,
  ExternalAppEntry,
  ExternalAppPresetInfo,
} from "../utils/desktopBridge";

/** One known application, as the shell resolved it on this machine. */
export interface ExternalAppPreset extends ExternalAppPresetInfo {}

/**
 * The applications this build knows how to configure.
 *
 * The shell owns the list; this module only forwards it. When the bridge has
 * no preset surface (an older shell), the list is empty and the drawer shows
 * nothing to configure.
 */
export async function listExternalAppPresets(): Promise<ExternalAppPreset[]> {
  const bridge = getBridge();
  if (!bridge?.presets) return [];
  try {
    return await bridge.presets();
  } catch {
    // A failed probe must not break the sidebar.
    return [];
  }
}

/** The entry a preset would create. */
export function presetToConfig(preset: ExternalAppPreset): ExternalAppConfig {
  return {
    id: preset.id,
    name: preset.name,
    kind: "mcp",
    path: preset.path,
    // The interpreter is absolute, so the script goes into the arguments.
    command: preset.command,
    args: [preset.script],
    cwd: preset.path,
    description: preset.description,
    enabled: true,
  };
}

/**
 * Configure one preset and persist it.
 *
 * Returns the fresh list so the caller can show the validation state: an
 * entry whose directory is missing comes back with a readable reason instead
 * of being silently dropped.
 */
export async function applyExternalAppPreset(
  preset: ExternalAppPreset,
): Promise<ExternalAppEntry[]> {
  return saveExternalApp(presetToConfig(preset));
}

/**
 * The presets that are not configured yet.
 *
 * A preset counts as configured when an entry with the same id exists, so
 * configuring one twice does not create a duplicate.
 *
 * Whether the application actually lives on this machine is decided by the
 * shell: a preset that is not installed is left out, so the drawer does not
 * offer a configuration that can only fail.
 */
export async function listUnconfiguredPresets(): Promise<ExternalAppPreset[]> {
  const [presets, entries] = await Promise.all([
    listExternalAppPresets(),
    listExternalApps().catch(() => [] as ExternalAppEntry[]),
  ]);
  const configured = new Set(entries.map((entry) => entry.id));
  // The id alone does not identify an application: a hand-added entry carries
  // its own id, so a preset for the very same directory would still look
  // unconfigured and "auto configure" would add a second copy of it. The
  // directory is the stable identity — two entries pointing at it are the same
  // application configured twice.
  const configuredPaths = new Set(
    entries
      .filter((entry) => entry.kind === "mcp" && entry.enabled)
      .map((entry) => normalizeExternalAppDir(entry.path)),
  );
  return presets.filter(
    (preset) =>
      preset.available &&
      !configured.has(preset.id) &&
      !configuredPaths.has(normalizeExternalAppDir(preset.path)),
  );
}

/** The bridge, when the shell exposes it. */
function getBridge() {
  return typeof window === "undefined"
    ? null
    : window.octopDesktop?.externalApps ?? null;
}
