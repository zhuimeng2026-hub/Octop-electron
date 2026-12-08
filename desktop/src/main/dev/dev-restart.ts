/**
 * Restart handshake for unpackaged dev runs.
 *
 * The development launcher watches the shell sources and
 * rebuilds when they change. A rebuilt `out/main/index.js` only takes effect
 * in a fresh process, so the launcher has to stop this one and start another —
 * which means the shell must be a cooperative citizen: it has to exit *before*
 * the successor asks for the single-instance lock. Otherwise the successor
 * loses the race, quits on `gotLock === false`, and the tray disappears for
 * good. That is the whole reason this handshake exists instead of the launcher
 * simply killing the tree.
 *
 * Exit code 3 is the contract: "I stopped because a rebuild is waiting".
 * The launcher sees it, waits for this PID to be gone, then relaunches. Any
 * other code (including 0, the user closing the window) means stop for real.
 * Keeping the number here — rather than duplicated in the launcher — is what
 * documents the code at the point where Electron exits.
 *
 * Exit code 4 is the other half of that contract: "I never started, because
 * another instance owns the single-instance lock". Without it the launcher
 * would read that as the user closing the app and end the session.
 */

/** Process exit code used for a launcher-requested restart. */
export const DEV_RELAUNCH_EXIT_CODE = 3;

/**
 * Process exit code used when another shell already owns the single-instance
 * lock.
 *
 * The launcher has to tell this apart from "the user closed the app", because
 * both arrive as a process that went away. Exit code 0 means the user closed
 * the window and the development session is over; this code means the
 * predecessor is still alive and the launcher should clear it and start again.
 */
export const DEV_LOCK_BUSY_EXIT_CODE = 4;

/** Where the launcher points us at its restart marker file. */
export const DEV_RESTART_MARKER_ENV = "OCTOP_DEV_RESTART_MARKER";

/** Node's `process.exit` shape, narrowed so tests need no real process. */
export interface DevRestartHost {
  /** Marker path from the environment; empty (or absent) turns the handshake off. */
  markerPath?: string;
  /** True when the marker file exists. */
  markerExists: (path: string) => boolean;
  /** Ask the app to quit so windows, tray and the lock are released normally. */
  quit: () => void;
  /** Poll interval for the marker, in ms. */
  pollMs?: number;
  /** Schedule a repeating check; returns an unsubscribe function. */
  schedule?: (tick: () => void, everyMs: number) => () => void;
}

export interface DevRestartWatcher {
  /** Stop polling; safe to call more than once. */
  stop: () => void;
  /** Run one poll now (used by tests and by the first check at boot). */
  check: () => boolean;
}

/**
 * Watch for the launcher's restart request.
 *
 * Returns `null` for runs without the launcher-provided marker.
 */
export function watchDevRestart(host: DevRestartHost): DevRestartWatcher | null {
  const markerPath = (host.markerPath ?? "").trim();
  if (!markerPath) return null;

  const everyMs = host.pollMs ?? 500;
  const schedule = host.schedule ??
    ((tick: () => void, ms: number) => {
      const handle = setInterval(tick, ms);
      handle.unref?.();
      return () => clearInterval(handle);
    });

  let stopped = false;
  let requested = false;
  let unsubscribe: () => void = () => {};

  function check(): boolean {
    // Once a restart is requested the answer stays "restarting" for the process
    // lifetime: the marker is deleted by the launcher, and a late
    // poll must not re-trigger a quit during teardown.
    if (requested) return true;
    if (stopped) return false;
    let exists = false;
    try {
      exists = host.markerExists(markerPath);
    } catch {
      // A flaky stat (the launcher may be replacing the file) is not a request.
      exists = false;
    }
    if (!exists) return false;
    // Latch before quitting: `quit` tears the process down, but a second poll
    // must never schedule a second exit.
    requested = true;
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
