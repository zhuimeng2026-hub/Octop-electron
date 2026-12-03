#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, watch, writeFileSync, rmSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_DEBOUNCE_MS, RESTART_ROOTS, isIgnored } from "./dev-watch-rules.mjs";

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

async function runBuild() {
  await rm(stagingDir, { recursive: true, force: true });
  return new Promise((resolveBuild) => {
    log("building Electron shell");
    buildProcess = spawn(process.execPath, [electronVite, "build", "--outDir", stagingDir], {
      cwd: shellDir,
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    buildProcess.once("error", (error) => {
      report(`build could not start: ${error.message}`);
      resolveBuild(false);
    });
    buildProcess.once("exit", (code) => {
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
        report(`shell build failed (exit ${code ?? "unknown"})`);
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
  appProcess.once("error", (error) => {
    report(`Electron launch failed: ${error.message}`);
    stop(1);
  });
  appProcess.once("exit", (code, signal) => {
    appProcess = undefined;
    if (restartRequested && !stopped) {
      restartRequested = false;
      if (code !== 0) return;
    }
    if (code !== 0 && !stopped && !noWatch) {
      report(`Electron exited unexpectedly (${code ?? signal ?? "unknown"}); waiting for a corrected save`);
      return;
    }
    log(`Electron exited (${code ?? signal ?? "unknown"}); stopping watcher`);
    stop(code ?? 0);
  });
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
      log("waiting for the current app to shut down");
      await requestAppQuit();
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
