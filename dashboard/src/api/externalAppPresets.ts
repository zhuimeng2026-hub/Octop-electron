/**
 * Known external applications and how to configure them.
 *
 * The customer-facing desktop shell renders a compact navigation that does not
 * include the sidebar's external-application group, so the video tools it
 * depends on (Capsule Cinema for re-rendering, rea-video for breakdowns) would
 * otherwise be unreachable: the user could not configure them at all.
 *
 * A preset knows the application directory, the MCP server inside it and the
 * interpreter that runs it. Configuring one is a single save — the shell
 * validates it and reports why it cannot be used.
 */

import { listExternalApps, saveExternalApp } from "./externalApps";
import type { ExternalAppConfig, ExternalAppEntry } from "../utils/desktopBridge";

/** One known application. */
export interface ExternalAppPreset {
  /** Stable id used as the entry id, so a preset is configured only once. */
  id: string;
  /** Display name shown in the sidebar. */
  name: string;
  /** The application directory on this machine. */
  path: string;
  /** The MCP server script, relative to {@link path}. */
  script: string;
  /** The interpreter, relative to {@link path}. */
  interpreter: string;
  /** What the application does, shown next to the entry. */
  description: string;
}

/**
 * The applications this build knows how to configure.
 *
 * The paths are the ones used on this machine. Whether an application is
 * really installed there is decided by the shell when the entry is saved.
 */
export const EXTERNAL_APP_PRESETS: readonly ExternalAppPreset[] = [
  {
    id: "preset-capsule-cinema",
    name: "胶囊影棚",
    path: "C:\\capsule-cinema",
    script: "scripts/mcp_server.py",
    interpreter: ".venv\\Scripts\\python.exe",
    description: "视频合成与重新渲染（MCP）",
  },
  {
    id: "preset-rea-video",
    name: "rea-video",
    path: "C:\\rea-video",
    script: "scripts/rea_video_mcp.py",
    interpreter: ".venv\\Scripts\\python.exe",
    description: "逐镜头视频拆解（MCP）",
  },
];

/** The entry a preset would create. */
export function presetToConfig(preset: ExternalAppPreset): ExternalAppConfig {
  return {
    id: preset.id,
    name: preset.name,
    kind: "mcp",
    path: preset.path,
    // The interpreter is absolute, so the script goes into the arguments.
    command: `${preset.path}\\${preset.interpreter}`,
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
 * Whether the application actually lives at the preset's path is not decided
 * here — the renderer has no filesystem access. The shell validates the entry
 * when it is saved and reports why it cannot be used, so a preset for an
 * application that is not installed simply comes back with a readable reason.
 */
export async function listUnconfiguredPresets(): Promise<ExternalAppPreset[]> {
  let entries: ExternalAppEntry[];
  try {
    entries = await listExternalApps();
  } catch {
    entries = [];
  }
  const configured = new Set(entries.map((entry) => entry.id));
  return EXTERNAL_APP_PRESETS.filter((preset) => !configured.has(preset.id));
}
