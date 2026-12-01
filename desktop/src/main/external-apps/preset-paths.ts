import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Where the known video tools may live on this machine.
 *
 * The renderer cannot look at the filesystem, so a preset that hard-codes one
 * directory silently breaks when the project sits somewhere else. The shell
 * resolves the candidates instead: the first directory that actually exists
 * wins, and the interpreter is looked up inside it.
 *
 * The candidates are ordered by how likely they are to be the real one: a
 * drive-letter root first (the usual place a project is cloned), then the
 * common data locations.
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
export const PRESET_APPS: readonly PresetApp[] = [
  {
    id: "preset-capsule-cinema",
    name: "胶囊影棚",
    candidates: [
      "D:\\capsule-cinema",
      "C:\\capsule-cinema",
    ],
    script: "scripts/mcp_server.py",
    interpreters: [".venv\\Scripts\\python.exe"],
    description: "视频合成与重新渲染（MCP）",
  },
  {
    id: "preset-rea-video",
    name: "rea-video",
    candidates: [
      "D:\\rea-video",
      "C:\\rea-video",
    ],
    script: "scripts/rea_video_mcp.py",
    interpreters: [".venv\\Scripts\\python.exe"],
    description: "逐镜头视频拆解（MCP）",
  },
];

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
 * Find where a preset lives on this machine.
 *
 * Returns null when no candidate directory exists, so the caller can report a
 * readable reason instead of writing an entry that can never work.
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
