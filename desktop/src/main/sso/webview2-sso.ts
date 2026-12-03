import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

import { desktopLog } from "../log/desktop-log";
import type { SsoResult } from "./desktop-sso";
import { DESKTOP_SSO_KIND, SsoError } from "./sso-url";

const SSO_TIMEOUT_SECONDS = 300;
const HOST_EXE = "octop-sso-host.exe";
const MAX_STDOUT_BYTES = 32 * 1024; // Includes JSON escaping of a 4096-byte code.

class HostUnavailable extends SsoError {
  constructor() {
    super("start");
  }
}

export function isHostUnavailable(err: unknown): boolean {
  return err instanceof HostUnavailable;
}

interface HostLocation {
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  resourcesPath?: string;
  appPath?: string;
  hostOverride?: string;
}

export function resolveWebView2Host({
  platform = process.platform,
  isPackaged = Boolean(process.resourcesPath && !process.defaultApp),
  resourcesPath = process.resourcesPath,
  appPath,
  hostOverride = process.env.OCTOP_SSO_HOST,
}: HostLocation = {}): string | undefined {
  if (platform !== "win32") return undefined;
  if (isPackaged) return join(resourcesPath, "sso-host", HOST_EXE);
  if (hostOverride && isAbsolute(hostOverride)) return hostOverride;
  const root = appPath ?? (typeof __dirname === "string" ? resolve(__dirname, "../..") : process.cwd());
  return resolve(root, "../sso-host/build", HOST_EXE);
}

export function parseWebView2Result(stdout: string, exitCode: number | null, runtimeMissing = false): SsoResult {
  if (!stdout.endsWith("\n") || /[\r\n]/.test(stdout.slice(0, -1))) {
    throw new SsoError("start");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new SsoError("start");
  }
  if (!parsed || typeof parsed !== "object" || Object.keys(parsed).length !== 2) {
    throw new SsoError("start");
  }
  const { type, code, error } = parsed as Record<string, unknown>;
  if (exitCode === 0 && type === "code" && typeof code === "string" &&
      code.trim() && Buffer.byteLength(code, "utf8") <= 4096) {
    return { code };
  }
  if (exitCode === 2 && type === "error" &&
      (error === "start" || error === "cancelled" || error === "timeout" || error === "exchange")) {
    // An OAuth start failure has the same code. The host emits the exact
    // runtime-missing diagnostic only before creating the window.
    if (error === "start" && runtimeMissing) throw new HostUnavailable();
    throw new SsoError(error);
  }
  throw new SsoError("start");
}

function spawnHost(executable: string, args: string[]): ChildProcess & { stdout: Readable; stderr: Readable } {
  return spawn(executable, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
}

function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    // No shell or extra console window. The supervisor is the root PID.
    execFile("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true, timeout: 5_000 }, (err) => {
      if (err) desktopLog().warn("[sso] WebView2 process-tree termination reported an error");
      resolve();
    });
  });
}

interface RunOptions extends HostLocation {
  signal?: AbortSignal;
  launch?: typeof spawnHost;
  terminate?: typeof killTree;
}

export async function runWebView2Sso(
  backendBase: string,
  kind: string,
  { signal, launch = spawnHost, terminate = killTree, ...location }: RunOptions = {},
): Promise<SsoResult> {
  if (!backendBase || kind !== DESKTOP_SSO_KIND) throw new SsoError("start");
  if (signal?.aborted) throw new SsoError("cancelled");
  const executable = resolveWebView2Host(location);
  if (!executable || !existsSync(executable)) throw new HostUnavailable();

  let child: ReturnType<typeof spawnHost>;
  try {
    child = launch(executable, [
      "--backend-base", backendBase.replace(/\/+$/, ""),
      "--kind", kind,
      "--timeout-seconds", String(SSO_TIMEOUT_SECONDS),
    ]);
  } catch {
    throw new HostUnavailable();
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let started = false;
    let runtimeMissing = false;
    let bytes = 0;
    const stdout: Buffer[] = [];
    const diagnostics = createInterface({ input: child.stderr, crlfDelay: Infinity });
    diagnostics.on("line", (line) => {
      if (line === "WebView2 version unavailable") runtimeMissing = true;
      if (line) desktopLog().info(`[sso] WebView2 host: ${line}`);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= MAX_STDOUT_BYTES) stdout.push(chunk);
    });

    const release = (): boolean => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      return true;
    };
    const stop = (reason: "cancelled" | "timeout") => {
      if (!release()) return;
      desktopLog().info(`[sso] WebView2 request ${reason}`);
      const cleanup = child.pid === undefined || child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve()
        : terminate(child.pid);
      void cleanup.then(
        () => reject(new SsoError(reason)),
        () => reject(new SsoError(reason)),
      );
    };
    const cancel = () => stop("cancelled");
    const timer = setTimeout(() => stop("timeout"), SSO_TIMEOUT_SECONDS * 1_000);
    signal?.addEventListener("abort", cancel, { once: true });

    child.once("spawn", () => {
      started = true;
      desktopLog().info("[sso] WebView2 host spawn");
    });
    child.on("error", () => {
      if (release()) reject(started ? new SsoError("start") : new HostUnavailable());
    });
    child.once("close", (exitCode) => {
      if (!release()) return;
      desktopLog().info(`[sso] WebView2 host exit: ${exitCode ?? "signal"}`);
      if (bytes > 0) desktopLog().info("[sso] WebView2 host stdout received");
      try {
        if (bytes > MAX_STDOUT_BYTES) throw new SsoError("start");
        resolve(parseWebView2Result(Buffer.concat(stdout).toString("utf8"), exitCode, runtimeMissing));
      } catch (err) {
        reject(err);
      }
    });
    if (signal?.aborted) cancel();
  });
}
