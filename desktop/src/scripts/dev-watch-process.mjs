/**
 * Process bookkeeping for the development launcher (`dev-watch.mjs`).
 *
 * The launcher owns exactly one Electron shell at a time. Two situations
 * break that, and both look the same from the outside — a process that went
 * away:
 *
 * - The predecessor has not released the single-instance lock yet. The
 *   successor starts, loses the race and quits; read as "the user closed the
 *   app" that ends the development session.
 * - An instance from an earlier session is still alive. It holds the lock,
 *   the Chromium disk cache and port 5173, so the new shell cannot start at
 *   all.
 *
 * This module is the pure decision layer: it classifies an exit code and
 * recognises the processes that belong to this checkout. The launcher does
 * the killing.
 */

/**
 * Exit code the shell uses when another instance owns the single-instance
 * lock. Mirrors `DEV_LOCK_BUSY_EXIT_CODE` in `main/dev/dev-restart.ts`.
 */
export const LOCK_BUSY_EXIT_CODE = 4;

/**
 * Exit code the shell uses when it stops for a rebuild and expects the
 * launcher to start a successor. Mirrors `DEV_RELAUNCH_EXIT_CODE` in
 * `main/dev/dev-restart.ts`.
 */
export const RELAUNCH_EXIT_CODE = 3;

/**
 * What the launcher should do with a shell process that ended.
 *
 * - `restart`   — the launcher asked this process to quit; a successor follows.
 * - `lock-busy` — another instance owns the lock; clear it and start again.
 * - `stop`      — the user closed the app; the development session is over.
 * - `crash`     — the process died on its own; keep watching for a fix.
 */
export function classifyShellExit(code, { restartRequested = false } = {}) {
  if (restartRequested) return "restart";
  if (code === RELAUNCH_EXIT_CODE) return "restart";
  if (code === LOCK_BUSY_EXIT_CODE) return "lock-busy";
  if (code === 0) return "stop";
  return "crash";
}

/**
 * Recognise the processes that belong to this checkout's development shell.
 *
 * The browser process is `electron.exe <shellDir>`; Chromium's helpers carry
 * `--user-data-dir=<userDataDir>` instead, and the Dashboard's Vite server
 * carries neither (it is a child of the browser process, so killing that tree
 * takes it along). Every subsystem spells a path with the separator it
 * prefers, so the comparison normalises it first.
 *
 * @returns {{ role: "main" | "helper" }} | null `null` for anything else.
 */
export function classifyShellProcess(commandLine, { shellDir = "", userDataDir = "" } = {}) {
  const command = String(commandLine ?? "").replace(/\\/g, "/").toLowerCase();
  if (!command) return null;
  const shell = String(shellDir ?? "").replace(/\\/g, "/").toLowerCase();
  const data = String(userDataDir ?? "").replace(/\\/g, "/").toLowerCase();
  if (shell && command.includes(shell) && !command.includes("--type=")) return { role: "main" };
  if (data && command.includes(data)) return { role: "helper" };
  return null;
}

/**
 * Parse the launcher's process query: one `<pid>\t<parentPid>\t<command
 * line>` per line.
 */
export function parseProcessList(stdout) {
  const processes = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const first = line.indexOf("\t");
    const second = first < 0 ? -1 : line.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const pid = Number.parseInt(line.slice(0, first), 10);
    const parentPid = Number.parseInt(line.slice(first + 1, second), 10);
    if (!Number.isInteger(pid) || !Number.isInteger(parentPid)) continue;
    processes.push({ pid, parentPid, commandLine: line.slice(second + 1) });
  }
  return processes;
}

/**
 * The processes that descend from `rootPids`, roots included.
 *
 * Windows keeps the parent id in the process record after the parent is
 * gone, so the helpers of a shell that just exited are still recognisable —
 * they are the ones holding the disk cache the successor needs.
 */
export function descendantsOf(rootPids, processes) {
  const known = new Set(rootPids.map((pid) => Number(pid)));
  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of processes) {
      if (known.has(entry.pid) || !known.has(entry.parentPid)) continue;
      known.add(entry.pid);
      changed = true;
    }
  }
  return processes.filter((entry) => known.has(entry.pid));
}
