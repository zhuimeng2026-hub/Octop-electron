import {
  existsSync,
  lstatSync,
  mkdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/**
 * Where the shell keeps its own configuration.
 *
 * The customer build is meant to be a green application: copy the folder to a
 * USB stick, run it, and it works — no installer, no registry, no machine-wide
 * state. That only holds if everything the shell writes lives inside the
 * application folder, so the whole thing travels together.
 *
 * Electron's `userData` directory is the opposite of that: it lives under
 * ``%APPDATA%`` and is shared by every copy of the app on the machine. It is
 * used only as a fallback, for the case where the application folder cannot
 * be written to — an installed build under ``Program Files``, for example,
 * where the directory is read-only for a normal user.
 *
 * The resolution order is therefore:
 *
 *   1. ``OCTOP_DESKTOP_DATA_DIR`` — an explicit override, for tests and for
 *      deployments that want the data somewhere else.
 *   2. A ``data`` directory beside the executable — the green layout.
 *   3. The user-data directory — the fallback for a read-only install.
 *
 * The directory is created on demand; the caller only has to read the result.
 */

/** Name of the data directory created beside the executable. */
export const APP_DATA_DIR_NAME = "data";

export interface WindowsGreenPaths {
  root: string;
  data: string;
  sessionData: string;
  temp: string;
  logs: string;
  crashDumps: string;
}

/** Environment overrides for tools launched by a packaged green build. */
export function windowsGreenEnvironment(paths: WindowsGreenPaths): NodeJS.ProcessEnv {
  const cache = join(paths.data, "cache");
  const profile = join(paths.data, "profile");
  return {
    TEMP: paths.temp,
    TMP: paths.temp,
    TMPDIR: paths.temp,
    XDG_CACHE_HOME: cache,
    PIP_CACHE_DIR: join(cache, "pip"),
    PYTHONPYCACHEPREFIX: join(cache, "pycache"),
    UV_CACHE_DIR: join(cache, "uv"),
    npm_config_cache: join(cache, "npm"),
    YARN_CACHE_FOLDER: join(cache, "yarn"),
    // Keep child tools that consult conventional Windows profile variables
    // from writing configuration outside the portable tree.
    HOME: profile,
    USERPROFILE: profile,
    APPDATA: join(profile, "AppData", "Roaming"),
    LOCALAPPDATA: join(profile, "AppData", "Local"),
  };
}

/** Resolve the strict packaged-Windows layout without consulting user paths. */
export function windowsGreenPaths(executableDir: string): WindowsGreenPaths {
  const data = join(executableDir, APP_DATA_DIR_NAME);
  return {
    root: executableDir,
    data,
    sessionData: data,
    temp: join(data, "temp"),
    logs: join(data, "logs"),
    crashDumps: join(data, "crash-dumps"),
  };
}

/** Create and write-probe every strict packaged-Windows directory. */
export function prepareWindowsGreenPaths(paths: WindowsGreenPaths): string | null {
  try {
    for (const path of [
      paths.data, paths.temp, paths.logs, join(paths.logs, "desktop"), paths.crashDumps,
      join(paths.data, "cache"),
      ...["pip", "pycache", "uv", "npm", "yarn"].map((name) => join(paths.data, "cache", name)),
      join(paths.data, "profile"), join(paths.data, "profile", "AppData"),
      join(paths.data, "profile", "AppData", "Roaming"),
      join(paths.data, "profile", "AppData", "Local"),
    ]) {
      mkdirSync(path, { recursive: true });
      const info = lstatSync(path);
      // Never follow a pre-existing junction/symlink from the green tree.
      // Fail closed without removing or replacing the user's target.
      if (!info.isDirectory() || info.isSymbolicLink()) return paths.root;
      const probe = join(path, `.octop-write-probe-${process.pid}-${Date.now()}`);
      writeFileSync(probe, "", { flag: "wx" });
      unlinkSync(probe);
    }
    for (const name of ["runtime", "components", "components-data", "video-runtime", "portable-cache", "tools"]) {
      try {
        const info = lstatSync(join(paths.data, name));
        if (!info.isDirectory() || info.isSymbolicLink()) return paths.root;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return null;
  } catch {
    return paths.root;
  }
}

export interface AppDataDirOptions {
  /** Explicit override, usually from an environment variable. */
  override?: string;
  /** Directory that holds the executable. */
  executableDir: string;
  /** The Electron user-data directory, used as the fallback. */
  userDataDir: string;
  /** Whether a directory exists. Injectable for tests. */
  exists?: (path: string) => boolean;
  /** Whether a path is a writable directory. Injectable for tests. */
  isWritable?: (path: string) => boolean;
}

/** Whether a directory can be written to, creating it when it is missing. */
function defaultIsWritable(path: string): boolean {
  try {
    // The directory may not exist yet — creating it is part of the test, since
    // a folder that cannot be created cannot hold the data either.
    mkdirSync(path, { recursive: true });
  } catch {
    return false;
  }
  try {
    if (!statSync(path).isDirectory()) return false;
  } catch {
    return false;
  }
  try {
    // A write probe is the only reliable test: the ACL can deny writes even
    // when the directory is listed as writable by the parent.
    const probe = join(path, ".octop-write-probe");
    writeFileSync(probe, "");
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the directory the shell writes its configuration to.
 *
 * The returned directory always exists when this returns — a failure to
 * create it falls back to the user-data directory, which Electron has
 * already created.
 *
 * Note that the shell redirects Electron's own user-data directory to the
 * application folder before the app is ready, so in the green layout
 * `userDataDir` already points at the application data directory. The
 * fallback below therefore lands in the same place — it only matters when
 * the redirect could not be performed (a read-only installation).
 */
export function resolveAppDataDir(options: AppDataDirOptions): string {
  const exists = options.exists ?? existsSync;
  const isWritable = options.isWritable ?? defaultIsWritable;

  const override = (options.override ?? "").trim();
  if (override) {
    ensureDir(override, isWritable);
    return override;
  }

  const besideExe = join(options.executableDir, APP_DATA_DIR_NAME);
  if (isWritable(besideExe)) {
    ensureDir(besideExe, isWritable);
    return besideExe;
  }

  // The application folder cannot hold the data. Keep the app usable and fall
  // back to the per-user location, which is writable on every machine. The
  // `data` sub-directory keeps the same layout as the green build, so the
  // two are easy to tell apart.
  const fallback = join(options.userDataDir, APP_DATA_DIR_NAME);
  ensureDir(fallback, isWritable);
  return fallback;
}

/** Create the directory if it is not there yet. */
function ensureDir(path: string, isWritable: (path: string) => boolean): void {
  if (existsSync(path) && isWritable(path)) return;
  try {
    mkdirSync(path, { recursive: true });
  } catch {
    // The caller falls back to another location when this is not possible.
  }
}

/**
 * Read a file from the application data directory, tolerating a missing one.
 *
 * Used to pick up a configuration that was written next to the application
 * before the data directory was introduced.
 */
export function readLegacyFileBeside(
  executableDir: string,
  fileName: string,
): string | null {
  const path = join(executableDir, fileName);
  try {
    if (!existsSync(path)) return null;
    return path;
  } catch {
    return null;
  }
}

/**
 * Decide where Chromium's own storage should live.
 *
 * Electron's user-data directory holds the cache, the local storage and the
 * GPU cache. On a green build these belong next to the application: a copied
 * directory then carries the whole state, and the machine it was used on is
 * left untouched.
 *
 * Returns null when the application folder cannot hold the data — the caller
 * then keeps Electron's default location, which is writable everywhere.
 */
export function resolveUserDataRedirect(options: {
  /** Explicit override, usually from an environment variable. */
  override?: string;
  /** Directory that holds the executable. */
  executableDir: string;
}): string | null {
  const override = (options.override ?? "").trim();
  if (override) return override;
  const besideExe = join(options.executableDir, APP_DATA_DIR_NAME);
  try {
    mkdirSync(besideExe, { recursive: true });
    // A write probe decides it: creating the directory succeeds on a
    // read-only share as well.
    const probe = join(besideExe, ".octop-write-probe");
    writeFileSync(probe, "");
    unlinkSync(probe);
    return besideExe;
  } catch {
    return null;
  }
}
