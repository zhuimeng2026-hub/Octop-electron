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

/**
 * Why the WebView2 host could not be used.
 *
 * The fallback notice used to say the same thing for every cause, so a
 * checkout that simply never built the host binary read as "this machine
 * cannot do quick login" — the user chased their WeChat installation instead
 * of the missing build. Each cause now names itself.
 */
export type HostUnavailableReason =
  | "unsupported-platform"
  | "host-missing"
  | "host-spawn-failed"
  | "runtime-missing";

class HostUnavailable extends SsoError {
  readonly reason: HostUnavailableReason;

  constructor(reason: HostUnavailableReason) {
    super("start");
    this.reason = reason;
  }
}

class PreloadUnavailable extends Error {}

export function isHostUnavailable(err: unknown): boolean {
  return err instanceof HostUnavailable;
}

/** The reason behind a host failure, or null when the error is not one. */
export function hostUnavailableReason(err: unknown): HostUnavailableReason | null {
  return err instanceof HostUnavailable ? err.reason : null;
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
    if (error === "start" && runtimeMissing) throw new HostUnavailable("runtime-missing");
    throw new SsoError(error);
  }
  throw new SsoError("start");
}

function spawnHost(executable: string, args: string[], preload: boolean): ChildProcess & { stdout: Readable; stderr: Readable } {
  // Two calls instead of one conditional stdio tuple: the `spawn` overloads
  // are keyed on the literal tuple shape, so a `preload ? "pipe" : "ignore"`
  // first element widens the tuple to the generic overload and loses the
  // non-null stdout/stderr types.
  if (preload) {
    return spawn(executable, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  }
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

function startWebView2Host(
  backendBase: string,
  kind: string,
  { launch = spawnHost, terminate = killTree, ...location }: Omit<RunOptions, "signal">,
  preload: boolean,
) {
  if (!backendBase || kind !== DESKTOP_SSO_KIND) throw new SsoError("start");
  const executable = resolveWebView2Host(location);
  if (!executable) throw new HostUnavailable("unsupported-platform");
  if (!existsSync(executable)) throw new HostUnavailable("host-missing");

  let child: ReturnType<typeof spawnHost>;
  try {
    const args = [
      "--backend-base", backendBase.replace(/\/+$/, ""),
      "--kind", kind,
      "--timeout-seconds", String(SSO_TIMEOUT_SECONDS),
    ];
    if (preload) args.push("--preload");
    child = launch(executable, args, preload);
  } catch {
    throw new HostUnavailable("host-spawn-failed");
  }

  let settled = false;
  let requested = false;
  let signal: AbortSignal | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop!: (reason: "cancelled" | "timeout") => void;
  const result = new Promise<SsoResult>((resolve, reject) => {
    let started = false;
    let runtimeMissing = false;
    let activated = false;
    let bytes = 0;
    const stdout: Buffer[] = [];
    const diagnostics = createInterface({ input: child.stderr, crlfDelay: Infinity });
    diagnostics.on("line", (line) => {
      if (line === "WebView2 version unavailable") runtimeMissing = true;
      if (line === "authorization activated") activated = true;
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
    stop = (reason) => {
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
    child.once("spawn", () => {
      started = true;
      desktopLog().info(preload ? "[sso] WebView2 host preload spawn" : "[sso] WebView2 host spawn");
    });
    // A preloaded host can exit while Electron is sending the signal. Its
    // close event decides whether it reached authorization or needs a cold retry.
    child.stdin?.on("error", () => {});
    child.on("error", () => {
      if (!release()) return;
      if (preload && !activated) reject(new PreloadUnavailable());
      else reject(started ? new SsoError("start") : new HostUnavailable("host-spawn-failed"));
    });
    child.once("close", (exitCode) => {
      if (!release()) return;
      desktopLog().info(`[sso] WebView2 host exit: ${exitCode ?? "signal"}`);
      if (bytes > 0) desktopLog().info("[sso] WebView2 host stdout received");
      try {
        if (bytes > MAX_STDOUT_BYTES) throw new SsoError("start");
        const outcome = parseWebView2Result(Buffer.concat(stdout).toString("utf8"), exitCode, runtimeMissing);
        if (preload && !activated) throw new SsoError("start");
        resolve(outcome);
      } catch (err) {
        reject(preload && !activated && !isHostUnavailable(err) ? new PreloadUnavailable() : err);
      }
    });
  });
  const cancel = () => stop("cancelled");
  return {
    result,
    authorize(requestSignal?: AbortSignal) {
      if (settled || requested) return result;
      requested = true;
      signal = requestSignal;
      if (signal?.aborted) {
        cancel();
        return result;
      }
      signal?.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => stop("timeout"), SSO_TIMEOUT_SECONDS * 1_000);
      if (preload) {
        desktopLog().info("[sso] WebView2 host preload claimed");
        child.stdin?.end(Buffer.from([1]));
      }
      return result;
    },
    dispose() {
      if (preload && !settled && !requested) child.stdin?.end();
    },
  };
}

export async function runWebView2Sso(
  backendBase: string,
  kind: string,
  { signal, ...options }: RunOptions = {},
): Promise<SsoResult> {
  if (signal?.aborted) throw new SsoError("cancelled");
  return startWebView2Host(backendBase, kind, options, false).authorize(signal);
}

export function preloadWebView2Sso(backendBase: string, options: Omit<RunOptions, "signal"> = {}) {
  try {
    const host = startWebView2Host(backendBase, DESKTOP_SSO_KIND, options, true);
    void host.result.catch(() => {});
    return {
      dispose: host.dispose,
      async authorize(signal?: AbortSignal): Promise<SsoResult> {
        if (signal?.aborted) {
          host.dispose();
          throw new SsoError("cancelled");
        }
        try {
          return await host.authorize(signal);
        } catch (err) {
          if (!(err instanceof PreloadUnavailable)) throw err;
          desktopLog().info("[sso] WebView2 preload unavailable; starting on demand");
          return runWebView2Sso(backendBase, DESKTOP_SSO_KIND, { ...options, signal });
        }
      },
    };
  } catch {
    // Missing binaries and failed spawns are handled by the normal login path.
    return undefined;
  }
}
