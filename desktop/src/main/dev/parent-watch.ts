/**
 * Parent-process watchdog for unpackaged dev runs.
 *
 * The Windows launcher (`scripts/dev-hot.ps1`) spawns this shell and owns the
 * source watcher plus the rebuild loop. If the launcher disappears — console
 * window closed, Ctrl+C, killed from Task Manager, crashed — the shell must not
 * keep running: it would hold port 5173 and the single-instance lock with no
 * watcher behind it. That is the worst failure mode this project has, because
 * it looks perfectly healthy in the UI while the main process stays frozen on
 * an old bundle forever.
 *
 * So the launcher hands us its own PID in `OCTOP_PARENT_PID` and we poll it with
 * `process.kill(pid, 0)`, which throws `ESRCH` once the process is gone. Plain
 * node: no native addon, no job object, nothing Windows-specific — the same
 * code works for any future POSIX launcher.
 */

/** Env var the launcher uses to pass its own process id. */
export const DEV_PARENT_PID_ENV = "OCTOP_PARENT_PID";

export interface ParentWatchHost {
  /** PID from the environment; absent/empty/NaN turns the watchdog off. */
  parentPid?: string | number;
  /** True while that PID still exists. Must not throw. */
  isAlive: (pid: number) => boolean;
  /** Ask the app to quit through the normal close path (tray, lock released). */
  quit: () => void;
  /** Poll interval in ms. */
  pollMs?: number;
  /** Schedule a repeating check; returns an unsubscribe function. */
  schedule?: (tick: () => void, everyMs: number) => () => void;
}

export interface ParentWatcher {
  /** Stop polling; safe to call more than once. */
  stop: () => void;
  /** Run one check now (used by tests and the initial check at boot). */
  check: () => boolean;
}

/**
 * Watch the launcher process.
 *
 * Returns `null` when the launcher did not identify itself — packaged builds,
 * a manual `electron desktop/src`, and tests all keep the lifecycle they had
 * before, so nothing here can ever stop a normal run.
 */
export function watchParentProcess(host: ParentWatchHost): ParentWatcher | null {
  const pid =
    typeof host.parentPid === "number"
      ? host.parentPid
      : Number.parseInt((host.parentPid ?? "").trim(), 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;

  const everyMs = host.pollMs ?? 1000;
  const schedule =
    host.schedule ??
    ((tick: () => void, ms: number) => {
      const handle = setInterval(tick, ms);
      handle.unref?.();
      return () => clearInterval(handle);
    });

  let stopped = false;
  let fired = false;
  let unsubscribe: () => void = () => {};

  function check(): boolean {
    // Latch: `quit` tears the process down, but a poll already in flight must
    // never schedule a second exit.
    if (fired) return true;
    if (stopped) return false;
    let alive = true;
    try {
      alive = host.isAlive(pid);
    } catch {
      // A flaky check is not evidence the launcher died. Keep running.
      alive = true;
    }
    if (alive) return false;
    fired = true;
    stopped = true;
    unsubscribe();
    host.quit();
    return true;
  }

  unsubscribe = schedule(check, everyMs);
  check();

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
    },
    check,
  };
}

/**
 * Default liveness probe: `process.kill(pid, 0)` only tests for existence on
 * every platform node supports.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
