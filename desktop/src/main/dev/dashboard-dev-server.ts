import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { desktopLog } from "../log/desktop-log";

/**
 * Local Dashboard dev server. The packaged shell serves a static build from
 * ``octop://app``. ``pnpm dev`` instead runs Vite and loads that origin, so
 * edits to ``dashboard/`` hot-reload without a production rebuild.
 */

const DEFAULT_PORT = 5173;
const READY_TIMEOUT_MS = 90_000;

/**
 * The shell log keeps phase timings; Vite's own console goes here as well so
 * a startup delay can be diagnosed after the PowerShell window is gone.
 */
function viteLogPath(): string {
  const installed = desktopLog().path;
  const dir = installed ? dirname(installed) : join(process.cwd(), "logs");
  return join(dir, "vite.log");
}

function appendViteLog(path: string, text: string): void {
  try {
    appendFileSync(path, text);
  } catch {
    // Logging must never abort dev startup.
  }
}

export interface DashboardDev {
  sourceDir: string;
  port: number;
}

interface ViteExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export function dashboardDevOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** ``null`` when this launch should keep serving the static Dashboard. */
export function readDashboardDev(env: NodeJS.ProcessEnv): DashboardDev | null {
  if (env.OCTOP_DASHBOARD_DEV !== "1") return null;
  const sourceDir = (env.OCTOP_DASHBOARD_SOURCE ?? "").trim();
  if (!sourceDir) {
    throw new Error("OCTOP_DASHBOARD_DEV=1 requires OCTOP_DASHBOARD_SOURCE");
  }
  const raw = (env.OCTOP_DASHBOARD_DEV_PORT ?? "").trim();
  const port = raw === "" ? DEFAULT_PORT : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid OCTOP_DASHBOARD_DEV_PORT: ${env.OCTOP_DASHBOARD_DEV_PORT}`);
  }
  return { sourceDir, port };
}

export function viteLaunch(options: {
  sourceDir: string;
  port: number;
  /** External backend the dev server proxies to (S7 — never a local sidecar). */
  apiTarget: string;
  baseEnv: NodeJS.ProcessEnv;
}): { command: string; args: [string, ...string[]]; cwd: string; env: NodeJS.ProcessEnv } {
  const entry = join(options.sourceDir, "node_modules", "vite", "bin", "vite.js");
  return {
    command: process.execPath,
    args: [entry, "--host", "127.0.0.1", "--port", String(options.port), "--strictPort"],
    cwd: options.sourceDir,
    env: {
      ...options.baseEnv,
      ELECTRON_RUN_AS_NODE: "1",
      // S7: the Vite dev server proxies to the external backend, exactly like
      // the packaged shell does. There is no local backend port to point at.
      VITE_API_TARGET: options.apiTarget,
      VITE_DEV_PORT: String(options.port),
      VITE_HMR_CLIENT_PORT: String(options.port),
    },
  };
}

/** Resolve once the dev server answers. 5xx and connection errors keep waiting. */
export async function waitForDevServer(
  url: string,
  timeoutMs = READY_TIMEOUT_MS,
  exited?: () => ViteExit | null,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    const gone = exited?.();
    if (gone) {
      throw new Error(`vite exited code=${gone.code ?? "null"} signal=${gone.signal ?? "null"}`);
    }
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.status < 500) return;
      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await delay(250);
  }
  throw new Error(`dashboard dev server did not become ready (${lastError})`);
}

let child: ChildProcess | null = null;

export async function startDashboardDevServer(options: {
  sourceDir: string;
  port: number;
  /** External backend the dev server proxies to (S7 — never a local sidecar). */
  apiTarget: string;
}): Promise<void> {
  if (child) return;
  const launch = viteLaunch({ ...options, baseEnv: process.env });
  try {
    await access(launch.args[0]);
  } catch {
    throw new Error(`${launch.args[0]} is missing — run npm install in dashboard/`);
  }

  const startedAt = Date.now();
  const logPath = viteLogPath();
  try {
    mkdirSync(dirname(logPath), { recursive: true });
  } catch {
    // Same policy as appendViteLog: logging never blocks startup.
  }
  appendViteLog(
    logPath,
    `\n[${new Date().toISOString()}] [dev] vite spawn: ${launch.command} ${launch.args.join(" ")}\n`,
  );
  desktopLog().info(`[dev] vite spawn (console mirrored to ${logPath})`);

  // Own the actual Vite process so closing the shell releases the dev port.
  const proc = spawn(launch.command, launch.args, {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child = proc;
  let exit: ViteExit | null = null;

  const mirror = (stream: NodeJS.ReadableStream | null, target: NodeJS.WriteStream) => {
    if (!stream) return;
    stream.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      try {
        target.write(text);
      } catch {
        // No console attached (GUI launch) — the file mirror still works.
      }
      appendViteLog(logPath, text);
    });
  };
  mirror(proc.stdout, process.stdout);
  mirror(proc.stderr, process.stderr);

  proc.on("exit", (code, signal) => {
    exit = { code, signal };
    if (child === proc) child = null;
    const detail = `[dev] vite exited code=${code ?? "null"} signal=${signal ?? "null"}`;
    desktopLog().info(detail);
    appendViteLog(logPath, `${detail}\n`);
  });

  try {
    await waitForDevServer(dashboardDevOrigin(options.port), READY_TIMEOUT_MS, () => exit);
    const elapsed = Date.now() - startedAt;
    const detail = `[dev] vite ready in ${elapsed}ms`;
    desktopLog().info(detail);
    appendViteLog(logPath, `${detail}\n`);
  } catch (err) {
    const elapsed = Date.now() - startedAt;
    const detail = err instanceof Error ? err.message : String(err);
    desktopLog().error(`[dev] vite failed after ${elapsed}ms: ${detail}`);
    appendViteLog(logPath, `[dev] vite failed after ${elapsed}ms: ${detail}\n`);
    await stopDashboardDevServer();
    throw err;
  }
}

export function stopDashboardDevServer(): Promise<void> {
  const proc = child;
  child = null;
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolveStop) => {
    const finish = () => {
      clearTimeout(forceTimer);
      resolveStop();
    };
    proc.once("exit", finish);
    const forceTimer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }, 5_000);
    proc.kill("SIGTERM");
    if (proc.exitCode !== null) finish();
  });
}
