import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Legacy filesystem discovery for manually installed external applications.
 *
 * These candidates are only a compatibility fallback for users who cloned
 * rea-video themselves into the old C:/D: locations. They are not the
 * portable/green component layout. Managed components must be resolved from
 * their injected manifest by managed-components.ts, rooted at Octop's app
 * data directory.
 */
/** A known application, described by the folders it may be installed in. */
export interface PresetApp {
  /** Stable id used as the external-application entry id. */
  id: string;
  /** Display name. */
  name: string;
  /** Candidate application directories, most likely first. */
  candidates: string[];
  /** The MCP server script, relative to the application directory. */
  script: string;
  /** Interpreters to try inside the application directory, most likely first. */
  interpreters: string[];
  /** What the application does. */
  description: string;
}

/**
 * The applications this build knows how to configure.
 *
 * The interpreter is relative to the application directory, so the entry works
 * wherever the project was cloned to.
 */
/**
 * Only rea-video has a legacy manual-install MCP preset.
 *
 * Capsule Cinema has no `scripts/mcp_server.py` MCP server. Add a Capsule
 * preset only after an Octop-side adapter with a verified invocation contract
 * exists. User-defined external-app entries remain supported independently.
 */
export const PRESET_APPS: readonly PresetApp[] = [
  {
    // Keep this id stable for existing UI references. The candidates below
    // are legacy manual-clone locations, never managed component locations.
    id: "preset-rea-video",
    name: "rea-video（legacy 手工安装）",
    candidates: [
      "D:\\\\rea-video",
      "C:\\\\rea-video",
    ],
    script: "scripts/rea_video_mcp.py",
    interpreters: [".venv\\\\Scripts\\\\python.exe"],
    description: "逐镜头视频拆解（legacy 手工安装回退；非绿色版受管组件）",
  },
];;

/** The resolved location of a preset on this machine. */
export interface ResolvedPreset {
  /** The application directory that was found. */
  path: string;
  /** The absolute interpreter that runs the server script. */
  command: string;
  /** The script, relative to {@link path}. */
  script: string;
}

/**
 * Resolve a legacy manual-install preset on this machine.
 *
 * This resolver is intentionally separate from managed-components.ts. It only
 * checks legacy user clone locations and must not be used for portable component
 * manifests. Returns null when no candidate directory exists.
 */
export function resolvePreset(app: PresetApp): ResolvedPreset | null {
  for (const candidate of app.candidates) {
    if (!existsSync(candidate)) continue;
    const command = pickInterpreter(candidate, app.interpreters);
    if (!command) continue;
    return { path: candidate, command, script: app.script };
  }
  return null;
}

/**
 * The first interpreter that exists inside the application directory.
 *
 * A project without a local virtual environment is still usable when the
 * system interpreter can run it, but guessing a system interpreter is
 * unreliable — so only the ones the project declares are considered.
 */
function pickInterpreter(appDir: string, interpreters: string[]): string | null {
  for (const relative of interpreters) {
    const candidate = join(appDir, relative);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
