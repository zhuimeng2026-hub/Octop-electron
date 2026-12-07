import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { realpathSync } from "node:fs";
import type {
  ExternalAppConfig,
  ExternalAppErrorCode,
  ExternalAppValidation,
} from "../../shared/ipc-contract";

/**
 * Path and command validation for external applications.
 *
 * Everything here is read-only: the shell never creates or modifies the
 * folder the user pointed at, it only checks that the path exists, is a
 * directory, and that the configured command can be found inside it.
 */

/** Names that resolve to the current interpreter on Windows. */
/**
 * Resolve the command of an entry to an absolute path.
 *
 * A command that is already absolute is returned unchanged. A relative command
 * is resolved against the application directory. A bare name is looked up in
 * the application directory first and then on `PATH`.
 */
export function resolveCommand(entry: ExternalAppConfig, options: { strictGreenRoot?: string } = {}): string {
  const command = entry.command.trim();
  if (!command) return "";
  if (isAbsolute(command)) return command;

  const inAppDir = join(entry.path, command);
  if (existsSync(inAppDir)) return inAppDir;

  if (options.strictGreenRoot) return command;
  const found = findOnPath(command);
  return found ?? command;
}

/** Look a bare executable name up in `PATH`. */
export function findOnPath(command: string): string | null {
  return findAllOnPath(command)[0] ?? null;
}

/**
 * Every `PATH` entry that could be this executable, in lookup order.
 *
 * `findOnPath` returns the first hit, which is not always the one that works:
 * a toolchain shim (`ffmpeg.bat`) can sit in front of a full build further
 * down the `PATH`, and the shim may point at a binary that lacks the features
 * the caller needs. Callers that can tell a good candidate from a bad one
 * iterate over this list instead.
 */
export function findAllOnPath(command: string): string[] {
  const pathVar = process.env.PATH ?? "";
  if (!pathVar) return [];
  const isWindows = process.platform === "win32";
  const extensions = isWindows
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
    : [""];

  const found: string[] = [];
  const seen = new Set<string>();
  for (const dir of pathVar.split(isWindows ? ";" : ":")) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = join(dir, `${command}${ext}`);
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          seen.add(key);
          found.push(candidate);
        }
      } catch {
        // An unreadable PATH entry must not abort the lookup.
      }
    }
  }
  return found;
}

/**
 * Validate one entry.
 *
 * The result is always safe to show in the UI: `ok` tells whether the entry
 * can be used, `code` gives a machine-readable reason, and `message` a
 * human-readable one.
 */
export function validateEntry(entry: ExternalAppConfig, options: { strictGreenRoot?: string } = {}): ExternalAppValidation {
  const path = entry.path.trim();
  if (!path) {
    return invalid(entry.id, "PATH_EMPTY", "未配置应用目录", path);
  }
  if (!isAbsolute(path)) {
    return invalid(entry.id, "INVALID_CONFIG", "应用目录必须是绝对路径", path);
  }
  if (!existsSync(path)) {
    return invalid(entry.id, "NOT_FOUND", `目录不存在：${path}`, path);
  }

  let isDirectory = false;
  try {
    isDirectory = statSync(path).isDirectory();
  } catch {
    return invalid(entry.id, "NOT_FOUND", `无法读取目录：${path}`, path);
  }
  if (!isDirectory) {
    return invalid(entry.id, "NOT_A_DIRECTORY", `不是目录：${path}`, path);
  }

  if (options.strictGreenRoot && !isPhysicalInside(path, options.strictGreenRoot)) {
    return invalid(entry.id, "INVALID_CONFIG", "strict packaged entries must live inside the application directory", path);
  }

  if (!entry.command.trim()) {
    return invalid(entry.id, "COMMAND_MISSING", "未配置启动命令", path);
  }

  const rawCommand = entry.command.trim();
  if (options.strictGreenRoot && !isAbsolute(rawCommand)) {
    const local = join(path, rawCommand);
    if (!existsSync(local)) return invalid(entry.id, "COMMAND_MISSING", "command must be bundled in the application directory", local);
  }
  if (options.strictGreenRoot && isAbsolute(rawCommand) && !isPhysicalInside(rawCommand, options.strictGreenRoot)) {
    return invalid(entry.id, "INVALID_CONFIG", "command must be bundled in the application directory", rawCommand);
  }

  const resolved = resolveCommand(entry, options);
  const resolvedExists = existsSync(resolved);
  if (!resolvedExists) {
    return invalid(
      entry.id,
      "COMMAND_MISSING",
      `找不到命令：${entry.command}`,
      resolved,
    );
  }

  // A resolved path must be runnable. On Windows the extension decides
  // whether the file can be executed; on POSIX the executable bit does.
  if (!isRunnable(resolved)) {
    return invalid(
      entry.id,
      "NOT_EXECUTABLE",
      `命令不可执行：${resolved}`,
      resolved,
    );
  }

  if (options.strictGreenRoot && !isPhysicalInside(resolved, options.strictGreenRoot)) {
    return invalid(entry.id, "INVALID_CONFIG", "command must be bundled in the application directory", resolved);
  }
  const cwd = resolveCwd(entry);
  if (options.strictGreenRoot && !isPhysicalInside(cwd, options.strictGreenRoot)) {
    return invalid(entry.id, "INVALID_CONFIG", "working directory must be bundled in the application directory", cwd);
  }

  return {
    id: entry.id,
    ok: true,
    code: "",
    message: "配置有效",
    resolvedPath: resolved,
    ready: true,
  };
}

export function isPhysicalInside(candidate: string, root: string): boolean {
  try {
    const physicalCandidate = realpathSync.native(candidate);
    const physicalRoot = realpathSync.native(root);
    const rel = relative(physicalRoot, physicalCandidate);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  } catch {
    return false;
  }
}

/**
 * Validate an ad-hoc directory the user just picked, before it is saved.
 *
 * The id is empty because nothing is stored yet; the sidebar uses the result
 * to show why a folder cannot be used.
 */
export function validatePath(path: string): ExternalAppValidation {
  return validateEntry({
    id: "",
    name: "",
    kind: "cli",
    path,
    command: "",
    args: [],
    enabled: true,
  });
}

/** True when the file at `file` can be executed on this platform. */
export function isRunnable(file: string): boolean {
  let stats;
  try {
    stats = statSync(file);
  } catch {
    return false;
  }
  if (!stats.isFile()) return false;
  if (process.platform === "win32") {
    // Windows decides by extension: a `.cmd`/`.bat` runs through the shell,
    // everything else needs a known executable extension.
    const ext = file.toLowerCase().split(".").pop() ?? "";
    return [".exe", ".cmd", ".bat", ".com", ".ps1"].includes(`.${ext}`);
  }
  try {
    // mode & 0o111 — any execute bit set is enough.
    return (stats.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * Resolve the working directory of an entry.
 *
 * A configured `cwd` wins; otherwise the application directory is used.
 */
export function resolveCwd(entry: ExternalAppConfig): string {
  const cwd = entry.cwd?.trim();
  if (cwd && isAbsolute(cwd)) return resolve(cwd);
  return resolve(entry.path);
}

function invalid(
  id: string,
  code: ExternalAppErrorCode,
  message: string,
  resolvedPath: string,
): ExternalAppValidation {
  return { id, ok: false, code, message, resolvedPath, ready: false };
}
