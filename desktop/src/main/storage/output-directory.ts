import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

/**
 * The user's output directory for the video tools.
 *
 * rea-video writes every breakdown into a directory, and by default it picks
 * one inside its own repository (`<component>/out/<video stem>`). That works on
 * a developer machine and is wrong for a customer build: the component lives
 * in a read-only install tree or a green package the user cannot write into,
 * so the breakdown either fails outright or scatters results where nobody
 * expects them.
 *
 * So the output directory is a user setting: a directory the user chose, that
 * the shell validates before anything is written into it. The rules are the
 * ones a directory has to satisfy to be a safe place to write:
 *
 *   - it exists (or can be created),
 *   - it really is a directory,
 *   - it is writable.
 *
 * The check is deliberately read-mostly: the shell creates the directory when
 * the user named one that does not exist yet (that is what "choose a place for
 * my results" means), but it never writes into a directory it did not check.
 */

/** How the output directory is reported back to the renderer. */
export type OutputDirectoryCode =
  | "OK"
  | "EMPTY"
  | "NOT_ABSOLUTE"
  | "NOT_FOUND"
  | "NOT_A_DIRECTORY"
  | "NOT_WRITABLE";

/** The outcome of checking one output directory. */
export interface OutputDirectoryValidation {
  /** Whether the directory can be used as the output root. */
  ok: boolean;
  /** Machine-readable reason; empty when {@link ok}. */
  code: OutputDirectoryCode;
  /** Human-readable detail for the UI. */
  message: string;
  /** The absolute path that was checked. */
  path: string;
}

/** The settings this module persists. */
export interface OutputDirectorySettings {
  /**
   * The absolute directory the video tools write into.
   *
   * Empty means "not configured": the caller then uses the component's own
   * default and the UI asks the user to pick a directory.
   */
  outputRoot: string;
}

/** Maximum length of the stored path, matching the external-app store. */
const MAX_PATH_LEN = 512;

/**
 * Check whether a directory can receive the video tools' output.
 *
 * `create` controls whether a missing directory is an error or something the
 * shell may create: the settings screen creates it (the user named a place for
 * their results), while the pre-flight check before a job does not (by then
 * the path is what the user already chose, and silently creating a typo'd
 * path is worse than reporting it).
 */
export function validateOutputDirectory(
  rawPath: string,
  options: { create?: boolean } = {},
): OutputDirectoryValidation {
  const path = (rawPath ?? "").trim();
  if (!path) {
    return invalid("EMPTY", "尚未设置输出目录", path);
  }
  if (!isAbsolute(path)) {
    return invalid("NOT_ABSOLUTE", "输出目录必须是绝对路径", path);
  }

  if (!existsSync(path)) {
    if (!options.create) {
      return invalid("NOT_FOUND", `目录不存在：${path}`, path);
    }
    try {
      mkdirSync(path, { recursive: true });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return invalid("NOT_WRITABLE", `无法创建目录：${path}（${detail}）`, path);
    }
  }

  let isDirectory = false;
  try {
    isDirectory = statSync(path).isDirectory();
  } catch {
    return invalid("NOT_FOUND", `无法读取目录：${path}`, path);
  }
  if (!isDirectory) {
    return invalid("NOT_A_DIRECTORY", `不是目录：${path}`, path);
  }

  // A write probe is the only reliable test: the ACL can deny writes even
  // when the parent lists the directory as writable.
  const probe = join(path, `.octop-output-probe-${process.pid}-${Date.now()}`);
  try {
    writeFileSync(probe, "", { flag: "wx" });
    unlinkSync(probe);
  } catch {
    return invalid("NOT_WRITABLE", `目录不可写：${path}`, path);
  }

  return { ok: true, code: "OK", message: "目录可用", path };
}

function invalid(
  code: OutputDirectoryCode,
  message: string,
  path: string,
): OutputDirectoryValidation {
  return { ok: false, code, message, path };
}

/**
 * Check the output directory an MCP payload asks for.
 *
 * The video tools are told where to write through the `out_dir` field of
 * their payload. A payload that names a directory which cannot be written to
 * has to be refused *before* the tool is started: otherwise the tool spawns,
 * fails on its first write and leaves the user with a job that dies for a
 * reason nobody explains.
 *
 * Returns null when the payload names no directory (the tool then uses its
 * own default) or names one that is usable.
 */
export function checkPayloadOutputDir(
  payload: Record<string, unknown> | undefined,
): OutputDirectoryValidation | null {
  const raw = payload?.out_dir;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const validation = validateOutputDirectory(raw);
  return validation.ok ? null : validation;
}

/**
 * Persist the output directory next to the other shell settings.
 *
 * The file lives in the application data directory, so a green build keeps
 * the choice with the application and an installed build keeps it per user.
 */
export class OutputDirectoryStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  /** The stored settings; an unreadable file yields the defaults. */
  load(): OutputDirectorySettings {
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as Record<
        string,
        unknown
      >;
      const path =
        typeof raw.outputRoot === "string" ? raw.outputRoot.trim() : "";
      return { outputRoot: path.slice(0, MAX_PATH_LEN) };
    } catch {
      return { outputRoot: "" };
    }
  }

  /** Store the settings. An empty path clears the setting. */
  save(settings: Partial<OutputDirectorySettings>): OutputDirectorySettings {
    const next = { ...this.load(), ...settings };
    const outputRoot = (next.outputRoot ?? "").trim().slice(0, MAX_PATH_LEN);
    const sanitized: OutputDirectorySettings = { outputRoot };
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(sanitized, null, 2), "utf8");
    return sanitized;
  }
}

/** Where the output-directory settings live inside the application data directory. */
export function defaultOutputDirectoryPath(appDataDir: string): string {
  return join(appDataDir, "output-directory.json");
}
