/**
 * Restart rules for the Windows dev launcher (`scripts/dev-hot.ps1`).
 *
 * The shell runs straight from `desktop/src` in unpackaged dev mode. The
 * Dashboard has its own Vite HMR, but main / preload / shared / renderer do
 * not: the only way for an edit there to take effect is a rebuild plus a
 * fresh Electron process. This module is the pure decision layer — it says
 * which paths are worth watching, which edits mean "rebuild and restart",
 * and how a burst of saves collapses into one restart. No fs, no child
 * processes: `dev-hot.ps1` feeds it file writes and acts on the verdict.
 *
 * Kept in JavaScript so the PowerShell launcher and `node --test` agree on
 * one implementation instead of two drifting copies of the same rules.
 */

/** Shell sources whose changes need a rebuild; relative to `desktop/src`. */
export const RESTART_ROOTS = Object.freeze(["main", "preload", "shared", "renderer"]);

/** The Dashboard hot-reloads through Vite; a save there must never restart. */
export const HMR_ROOT = "dashboard";

/** Extensions that can change the build output; everything else is noise. */
export const SOURCE_EXTENSIONS = Object.freeze([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json",
  ".css", ".less", ".scss", ".sass", ".svg", ".html",
]);

/**
 * Directories a watcher must never descend into. They hold build output
 * (`out`, `dist`), installed packages, local runtime state (`.octop`) or the
 * shell's own log — watching them makes every rebuild schedule the next one.
 * `build` is on the list because the Dashboard and the packaged output both
 * use it; the shell's own `desktop/src/build` holds only the builder config
 * and is picked up by the `electron.vite.config.ts` dependency above.
 */
export const IGNORED_SEGMENTS = Object.freeze([
  "node_modules", "out", "dist", "build", ".octop", "logs", "release", ".git",
]);

/** 1–2 s, per the Issue: long enough to swallow a save burst, short enough to feel live. */
export const DEFAULT_DEBOUNCE_MS = 1500;

function segmentsOf(path) {
  const parts = Array.isArray(path) ? path : String(path ?? "").split(/[\\/]/);
  return parts
    .map((segment) => String(segment))
    .filter((segment) => segment !== "" && segment !== ".");
}

function extensionOf(path) {
  const name = segmentsOf(path).at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

/**
 * Classify one write against the repository root.
 *
 * @returns {"restart" | "hmr" | "ignore"}
 *   `restart` — shell source; rebuild + relaunch Electron.
 *   `hmr`     — Dashboard source; Vite already handles it.
 *   `ignore`  — anything else: artifacts, logs, runtime state, unknown paths.
 */
export function classifyPath(absPath, { repoRoot = "", ...options } = {}) {
  const path = segmentsOf(absPath);
  let root = segmentsOf(repoRoot);
  // Compare case-insensitively: the launcher normalises to one casing, but a
  // Windows drive letter or a hand-typed path may not.
  if (root.length > 0) {
    const loweredPath = path.map((segment) => segment.toLowerCase());
    const loweredRoot = root.map((segment) => segment.toLowerCase());
    const at = loweredPath.lastIndexOf(loweredRoot.at(-1));
    if (at < 0) return "ignore";
    root = []; // matched; drop the root prefix below
    const rest = path.slice(at + 1);
    return classifyRelative(rest, options);
  }
  return classifyRelative(path, options);
}

/** Same rules, but for a path already relative to the repository root. */
export function classifyRelative(relativePath, options = {}) {
  const segments = segmentsOf(relativePath);
  if (segments.length === 0) return "ignore";
  if (isIgnored(segments, options)) return "ignore";

  const [top] = segments;
  const extension = extensionOf(segments.at(-1));
  if (extension === "") return "ignore";
  if (!SOURCE_EXTENSIONS.includes(extension)) return "ignore";

  if (top === HMR_ROOT) return "hmr";
  if (top === "desktop" && segments[1] === "src" && RESTART_ROOTS.includes(segments[2])) {
    return "restart";
  }
  return "ignore";
}

/**
 * True when a path must not be watched at all. `ignoredDirs` lets the caller
 * add machine-specific roots (a checkout inside another checkout, say).
 */
export function isIgnored(segments, { ignoredDirs = [] } = {}) {
  const extra = new Set(ignoredDirs.map((dir) => String(dir).toLowerCase()));
  return segments.some((segment) => {
    const value = segment.toLowerCase();
    if (extra.has(value)) return true;
    return IGNORED_SEGMENTS.includes(value);
  });
}

/**
 * Watcher roots for the launcher, as repository-relative paths. Deriving them
 * from a path that is already ignored still yields the enclosing source root,
 * which is what the PowerShell `FileSystemWatcher` needs.
 */
export function watchRoots() {
  return [
    ...RESTART_ROOTS.map((dir) => `desktop/src/${dir}`),
    HMR_ROOT,
  ];
}

/**
 * Collapse a burst of writes into one action. `schedule` records the latest
 * trigger and (re)arms a timer; only the moment the window stays quiet for
 * `debounceMs` does `flush` report. A save that lands while the rebuild is
 * already running queues exactly one more run — never a queue of ten.
 */
export function createDebouncer({ debounceMs = DEFAULT_DEBOUNCE_MS, onFire, timer } = {}) {
  if (typeof onFire !== "function") throw new TypeError("createDebouncer needs onFire");
  if (!Number.isInteger(debounceMs) || debounceMs <= 0) {
    throw new TypeError(`invalid debounceMs: ${debounceMs}`);
  }
  const clock = timer ?? { setTimeout, clearTimeout };
  let handle = null;
  let pending = [];
  let dropped = 0;

  function fire() {
    handle = null;
    const batch = pending;
    pending = [];
    onFire(batch, { dropped });
    dropped = 0;
  }

  return {
    /** Record a write; the debounce window restarts on every call. */
    schedule(item) {
      pending.push(item);
      if (handle !== null) clock.clearTimeout(handle);
      handle = clock.setTimeout(fire, debounceMs);
      return pending.length;
    },
    /** Drop the pending batch (used on shutdown so a rebuild cannot start late). */
    cancel() {
      if (handle !== null) clock.clearTimeout(handle);
      handle = null;
      dropped += pending.length;
      pending = [];
    },
    /** Test seam: fire the pending batch now instead of waiting. */
    flushNow() {
      if (handle === null) return 0;
      clock.clearTimeout(handle);
      const count = pending.length;
      fire();
      return count;
    },
    get pendingCount() {
      return pending.length;
    },
    get armed() {
      return handle !== null;
    },
  };
}
