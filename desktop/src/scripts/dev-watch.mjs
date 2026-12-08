#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, watch, writeFileSync, rmSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_DEBOUNCE_MS, RESTART_ROOTS, isIgnored } from "./dev-watch-rules.mjs";
import {
  classifyShellExit,
  classifyShellProcess,
  descendantsOf,
  parseProcessList,
} from "./dev-watch-process.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const shellDir = resolve(scriptDir, "..");
const repoRoot = resolve(shellDir, "../..");
const electronVite = join(shellDir, "node_modules", "electron-vite", "bin", "electron-vite.js");
const outDir = join(shellDir, "out");
const stagingDir = join(shellDir, ".dev-out");
const backupDir = join(shellDir, ".dev-out-backup");
const separator = process.argv.indexOf("--");
const options = process.argv.slice(2, separator < 0 ? undefined : separator);
const electronArgs = separator < 0 ? [] : process.argv.slice(separator + 1);
const noBuild = options.includes("--no-build");
const noSandbox = options.includes("--no-sandbox");
const noWatch = options.includes("--no-watch");
const debounceOption = options.find((arg) => arg.startsWith("--debounce-ms="));
const debounceMs = debounceOption ? Number(debounceOption.split("=")[1]) : DEFAULT_DEBOUNCE_MS;
const restartMarker = join(tmpdir(), `octop-dev-${randomUUID()}.restart`);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OCTOP_DESKTOP_URL;
env.OCTOP_DESKTOP_BACKEND_URL ??= "https://ocbot.aixifs.com/videogen";
env.OCTOP_DASHBOARD_DIR ??= join(repoRoot, "src", "octop", "dashboard");
env.OCTOP_DASHBOARD_DEV = "1";
env.OCTOP_DASHBOARD_SOURCE ??= join(repoRoot, "dashboard");
env.OCTOP_DASHBOARD_DEV_PORT ??= "5173";
env.OCTOP_DEV_RESTART_MARKER = restartMarker;
env.OCTOP_PARENT_PID = String(process.pid);

/**
 * Chromium's own storage for this checkout.
 *
 * The helper processes of a shell carry `--user-data-dir=<this path>`, so it
 * is how the launcher recognises the leftovers of an earlier session — they
 * hold the disk cache the successor needs to move.
 */
const userDataDir = env.OCTOP_DESKTOP_DATA_DIR ?? join(repoRoot, ".octop", "desktop-data");

/** Consecutive starts that lost the single-instance lock before giving up. */
const LOCK_BUSY_RETRIES = 3;
/** Pause between clearing a stale instance and starting again. */
const LOCK_BUSY_DELAY_MS = 1500;
/** A shell that survives this long is healthy; the retry counter resets. */
const HEALTHY_AFTER_MS = 20_000;
/** How long to wait for a predecessor's tree to disappear before killing it. */
const STALE_WAIT_MS = 6000;

const log = (message) => console.log(`[dev] ${message}`);
const report = (message) => console.error(`[dev] ${message}`);
const shellInputs = RESTART_ROOTS.map((name) => join(shellDir, name));
const buildInputs = new Set([
  "electron.vite.config.ts",
  "package.json",
  "splash.html",
  "error.html",
  "tsconfig.json",
]);

let appProcess;
let buildProcess;
let stopped = false;
let restartRequested = false;
let debounceTimer;
let buildRunning = false;
let pendingChange = false;
let lockBusyAttempts = 0;
let recoveringLock = false;
let healthyTimer;
const watchers = [];

function forceStop(child) {
  if (process.platform === "win32" && child.pid) {
    const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.on("error", () => child.kill());
    killer.on("exit", (code) => {
      if (code !== 0 && child.exitCode === null && child.signalCode === null) child.kill();
    });
    killer.unref();
  } else {
    child.kill("SIGKILL");
  }
}

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

/**
 * Every `electron.exe` on the machine, with the parent id it was started
 * with.
 *
 * Windows keeps that parent id after the parent is gone, so a shell's helpers
 * stay recognisable once the shell itself has exited.
 */
function listElectronProcesses() {
  return new Promise((resolveList) => {
    if (process.platform !== "win32") return resolveList([]);
    const script =
      "$ErrorActionPreference='SilentlyContinue'; " +
      "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | " +
      "ForEach-Object { \"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)\" }";
    const probe = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let output = "";
    probe.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    probe.once("error", () => resolveList([]));
    probe.once("close", () => resolveList(parseProcessList(output)));
  });
}

/** Kill a process and everything it started. */
function killProcessTree(pid) {
  return new Promise((resolveKill) => {
    if (!pid) return resolveKill(false);
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.once("error", () => resolveKill(false));
    killer.once("close", (code) => resolveKill(code === 0));
  });
}

/**
 * Wait for the tree of `rootPids` to disappear, then kill whatever is left.
 *
 * A shell that exits leaves Chromium's helpers behind for a moment: the GPU
 * process and the network service still hold the disk cache, and the next
 * instance fails with "Unable to move the cache: access denied (0x5)" before
 * it even reaches the single-instance lock. The successor has to wait for
 * them rather than race them.
 */
async function waitForTreeGone(rootPids) {
  if (process.platform !== "win32") return;
  const deadline = Date.now() + STALE_WAIT_MS;
  let stragglers = [];
  while (Date.now() < deadline) {
    const all = await listElectronProcesses();
    // Two ways to spot a leftover, because neither is reliable on its own:
    // the parent id can be reused once the shell exits, and a helper can be
    // re-parented. Matching this checkout's paths catches both — it is safe
    // here because this runs before the successor is started.
    const byTree = descendantsOf(rootPids, all);
    const byPath = all.filter((entry) =>
      classifyShellProcess(entry.commandLine, { shellDir, userDataDir }),
    );
    const merged = new Map();
    for (const entry of [...byTree, ...byPath]) merged.set(entry.pid, entry);
    stragglers = [...merged.values()];
    if (!stragglers.length) return;
    await delay(250);
  }
  for (const entry of stragglers) await killProcessTree(entry.pid);
  // A forced kill is asynchronous: give the OS a moment to reap the trees so
  // the successor does not race a helper still holding the disk cache.
  await delay(500);
}

/**
 * Clear the shells left behind by an earlier session.
 *
 * They own the single-instance lock, the disk cache and port 5173, so the
 * new session cannot start until they are gone. Only the browser process of
 * this checkout is targeted; killing its tree takes the helpers and the
 * Dashboard's Vite server with it.
 */
async function stopStaleShells() {
  if (process.platform !== "win32") return;
  const stale = (await listElectronProcesses()).filter((entry) =>
    classifyShellProcess(entry.commandLine, { shellDir, userDataDir }),
  );
  if (!stale.length) return;
  const mains = stale.filter(
    (entry) => classifyShellProcess(entry.commandLine, { shellDir, userDataDir })?.role === "main",
  );
  report(`clearing ${mains.length || stale.length} leftover shell process(es) from an earlier session`);
  for (const entry of mains) await killProcessTree(entry.pid);
  await waitForTreeGone(mains.map((entry) => entry.pid));
  const left = (await listElectronProcesses()).filter((entry) =>
    classifyShellProcess(entry.commandLine, { shellDir, userDataDir }),
  );
  for (const entry of left) await killProcessTree(entry.pid);
}

async function runBuild() {
  await rm(stagingDir, { recursive: true, force: true });
  return new Promise((resolveBuild) => {
    log("building Electron shell");
    // The build runs with its own pipes instead of inheriting this process's
    // streams. The Electron app is launched with inherited streams, and
    // Chromium reconfigures the console handles it was given — when the host
    // denies it access to its disk cache ("Unable to move the cache: access
    // denied (0x5)"), the handles it touches are left in a state where the
    // *next* inherited child dies before it can print anything. The build
    // then failed with exit code 5 and no output at all, which reads like a
    // broken toolchain.
    buildProcess = spawn(process.execPath, [electronVite, "build", "--outDir", stagingDir], {
      cwd: shellDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let buildStderr = "";
    buildProcess.stdout?.on("data", (chunk) => {
      process.stdout.write(chunk);
    });
    buildProcess.stderr?.on("data", (chunk) => {
      buildStderr = `${buildStderr}${chunk}`.slice(-4000);
      process.stderr.write(chunk);
    });
    buildProcess.once("error", (error) => {
      report(`build could not start: ${error.message}`);
      resolveBuild(false);
    });
    // 'close' waits for the stdio streams to end, so the captured stderr is
    // complete by the time the outcome is known.
    buildProcess.once("close", (code) => {
      buildProcess = undefined;
      if (code === 0) {
        const required = [
          "main/index.js",
          "preload/index.js",
          "preload/early.js",
          "preload/video.js",
          "renderer/splash.html",
          "renderer/error.html",
        ];
        const missing = required.filter((relativePath) => !existsSync(join(stagingDir, relativePath)));
        if (missing.length) {
          report(`shell build output is incomplete (${missing.join(", ")}); current app remains running`);
          resolveBuild(false);
          return;
        }
        log("shell build complete");
        resolveBuild(true);
      } else {
        report(
          `shell build failed (exit ${code ?? "unknown"})${
            buildStderr.trim() ? `: ${buildStderr.trim().slice(-800)}` : ""
          }`,
        );
        resolveBuild(false);
      }
    });
  });
}

async function promoteBuild() {
  await rm(backupDir, { recursive: true, force: true });
  if (existsSync(outDir)) await rename(outDir, backupDir);
  try {
    await rename(stagingDir, outDir);
    await rm(backupDir, { recursive: true, force: true });
  } catch (error) {
    if (existsSync(backupDir) && !existsSync(outDir)) await rename(backupDir, outDir);
    throw error;
  }
}

function electronBinary() {
  if (process.platform === "darwin") {
    return join(shellDir, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron");
  }
  return join(shellDir, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
}

function startApp() {
  const args = [shellDir, ...electronArgs];
  if (noSandbox) args.push("--no-sandbox", "--disable-gpu");
  log(`launching Electron (Dashboard Vite :${env.OCTOP_DASHBOARD_DEV_PORT}; backend: ${env.OCTOP_DESKTOP_BACKEND_URL})`);
  appProcess = spawn(electronBinary(), args, {
    cwd: shellDir,
    env,
    stdio: "inherit",
    windowsHide: false,
  });
  clearTimeout(healthyTimer);
  healthyTimer = setTimeout(() => {
    // The shell survived its startup, so whatever went wrong before is over.
    if (appProcess) lockBusyAttempts = 0;
  }, HEALTHY_AFTER_MS);
  healthyTimer.unref?.();
  appProcess.once("error", (error) => {
    report(`Electron launch failed: ${error.message}`);
    stop(1);
  });
  appProcess.once("exit", (code, signal) => {
    appProcess = undefined;
    const wasRestart = restartRequested;
    restartRequested = false;
    const verdict = classifyShellExit(code, { restartRequested: wasRestart });
    if (verdict === "restart" && !stopped) {
      // We asked this process to quit, so the successor takes over — whatever
      // exit code it produced.
      return;
    }
    if (verdict === "lock-busy" && !stopped) {
      report("another instance owns the single-instance lock; clearing it and starting again");
      void recoverFromLockBusy();
      return;
    }
    if (verdict === "crash" && !stopped && !noWatch) {
      report(`Electron exited unexpectedly (${code ?? signal ?? "unknown"}); waiting for a corrected save`);
      return;
    }
    log(`Electron exited (${code ?? signal ?? "unknown"}); stopping watcher`);
    stop(code ?? 0);
  });
}

/**
 * Start again after losing the single-instance lock.
 *
 * The predecessor is still alive and owns the lock, the disk cache and port
 * 5173. Clearing it and waiting a moment is enough — the new shell then
 * starts against a clean slate instead of quitting on the spot.
 */
async function recoverFromLockBusy() {
  if (recoveringLock || stopped) return;
  recoveringLock = true;
  try {
    if (lockBusyAttempts >= LOCK_BUSY_RETRIES) {
      report(
        `the shell could not take the single-instance lock after ${LOCK_BUSY_RETRIES} attempts; giving up`,
      );
      stop(1);
      return;
    }
    lockBusyAttempts += 1;
    log(`starting again (attempt ${lockBusyAttempts}/${LOCK_BUSY_RETRIES})`);
    await stopStaleShells();
    await delay(LOCK_BUSY_DELAY_MS);
    if (stopped) return;
    startApp();
  } finally {
    recoveringLock = false;
  }
}

function requestAppQuit() {
  const child = appProcess;
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveQuit) => {
    const timeout = setTimeout(() => {
      report("Electron did not quit within 10 seconds; terminating its process tree");
      forceStop(child);
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timeout);
      rmSync(restartMarker, { force: true });
      resolveQuit();
    });
    try {
      writeFileSync(restartMarker, "");
    } catch (error) {
      report(`could not write the restart marker: ${error.message}`);
      forceStop(child);
    }
  });
}

async function rebuildAndRestart() {
  if (stopped || buildRunning) return;
  buildRunning = true;
  const hadRunningApp = Boolean(appProcess);
  let success = false;
  try {
    do {
      clearTimeout(debounceTimer);
      pendingChange = false;
      success = await runBuild();
    } while (pendingChange && !stopped);
    if (stopped || !success) return;
    if (hadRunningApp && appProcess) {
      restartRequested = true;
      const oldPid = appProcess.pid;
      log("waiting for the current app to shut down");
      await requestAppQuit();
      // The shell is gone, but Chromium's helpers may still be holding the
      // disk cache; the successor has to wait for them.
      await waitForTreeGone([oldPid]);
    }
    if (stopped) return;
    try {
      await promoteBuild();
    } catch (error) {
      report(`could not install the completed shell build: ${error.message}`);
      if (!appProcess) startApp();
      return;
    }
    if (!appProcess) {
      startApp();
    }
  } finally {
    buildRunning = false;
    if (pendingChange && !stopped) scheduleBuild();
  }
}

function scheduleBuild() {
  pendingChange = true;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    if (buildRunning) return;
    void rebuildAndRestart();
  }, debounceMs);
}

function stop(code = 0) {
  if (stopped) return;
  stopped = true;
  clearTimeout(debounceTimer);
  for (const watcher of watchers) watcher.close();
  if (buildProcess) forceStop(buildProcess);
  void requestAppQuit();
  process.exitCode = code;
}

function watchSource(path, recursive = false) {
  const watcher = watch(path, { recursive }, (_event, filename) => {
    const name = filename?.toString();
    if (name && (isIgnored(name.split(/[\\/]/)) || /\.test\.(?:ts|tsx|mjs)$/.test(name))) return;
    log(`shell source changed${name ? `: ${name}` : ""}`);
    scheduleBuild();
  });
  watchers.push(watcher);
}

if (!noWatch) {
  // Watch the shell root for atomic file replacement; build output is excluded.
  watchers.push(watch(shellDir, {}, (_event, filename) => {
    if (filename && buildInputs.has(filename.toString())) {
      log(`shell build input changed: ${filename}`);
      scheduleBuild();
    }
  }));
  for (const input of shellInputs) watchSource(input, true);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => stop(0));
}

if (noBuild && !existsSync(join(shellDir, "out", "main", "index.js"))) {
  report("out/main/index.js is missing; run 'pnpm build' first or start without --no-build");
  stop(1);
} else if (noBuild) {
  startApp();
} else if (await runBuild()) {
  try {
    await promoteBuild();
    startApp();
  } catch (error) {
    report(`could not install the completed shell build: ${error.message}`);
    stop(1);
  }
} else if (noWatch) {
  stop(1);
} else {
  report("watching for a corrected save before the first app launch");
}
