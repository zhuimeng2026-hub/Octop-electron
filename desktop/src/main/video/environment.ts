/** Video environment status/install bridge for the Electron shell. */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { VideoBridgeAction, VideoBridgeInfo, VideoEnvironmentStatus } from "../../shared/ipc-contract";
import { signalTree } from "../supervisor/process-tree";
import {
  ComponentDownloadError,
  componentPlatform,
  fetchManifestText,
  loadComponentManifest,
  manifestURLs,
  runComponentInstall,
} from "./download";
import { VideoJobManager, readTargets } from "./job-manager";
import { VideoJobError, type VideoTargetRequest } from "./job-types";
import { ComponentNetwork } from "./network";
import { firstNonEmpty } from "./urls";
import { videoWorkerEnv } from "./worker-env";
import { fetchComponentDownloadConfig } from "../external-apps/component-download";
export { videoWorkerEnv } from "./worker-env";
import { verifiedLibraryOwner } from "../library/owner-cache";
import { LibraryError } from "../library/library-types";
import {
  VideoBridgeError,
  bridgeErrorCode,
  environmentErrorCode,
  type VideoLogger,
} from "./types";

const CHECK_TIMEOUT_MS = 90_000;
const VERIFY_TIMEOUT_MS = 20 * 60_000;
const COMPONENT_CONNECTIONS = 4;

interface RuntimeManifest {
  schema?: string;
  templateVersion?: number;
  outputBatchVersion?: number;
}

export interface WorkerMessage {
  type?: string;
  state?: string;
  stage?: string | null;
  progress?: number | null;
  errorCode?: string;
  checkedAt?: number;
  requiresInstall?: boolean;
}

export interface VideoBridgeOptions {
  /** Build-time baked URL plus a runtime override resolved by the caller. */
  manifestURL: string;
  /**
   * Bearer token for a private manifest repository. Attached to the catalog
   * request and to every part download; empty for a public repository.
   */
  manifestToken?: string;
  octopHome: string;
  runtimeDir: string;
  greenTemp?: string;
  /** Base URL used only to validate the page token via /api/auth/me. */
  authBaseURL: () => string | null;
  requireHttps?: boolean;
  minimalMode?: boolean;
  logger: VideoLogger;
  /**
   * The render job manager. Optional so the environment-only tests can build
   * a bridge without a server to talk to.
   */
  jobs?: VideoJobManager;
}

function readRuntimeManifest(runtimeDir: string): RuntimeManifest | null {
  try {
    return JSON.parse(readFileSync(join(runtimeDir, "runtime.json"), "utf8")) as RuntimeManifest;
  } catch {
    return null;
  }
}

function runtimeReady(runtimeDir: string): boolean {
  const manifest = readRuntimeManifest(runtimeDir);
  if (!manifest || manifest.schema !== "octop-desktop-video-runtime/1" || manifest.templateVersion !== 1) return false;
  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  for (const name of [nodeName, "desktop-worker.mjs"]) {
    try {
      if (!statSync(join(runtimeDir, name)).isFile()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function outputBatchSupported(runtimeDir: string): boolean {
  const manifest = readRuntimeManifest(runtimeDir);
  return Boolean(
    manifest &&
      manifest.schema === "octop-desktop-video-runtime/1" &&
      manifest.templateVersion === 1 &&
      manifest.outputBatchVersion === 1,
  );
}

export function sanitizeStatus(value: WorkerMessage): VideoEnvironmentStatus | null {
  const states = new Set(["unknown", "checking", "installing", "needs_setup", "verifying", "ready", "failed"]);
  const stages = new Set(["components", "browser", "render_test"]);
  if (!value.state || !states.has(value.state)) return null;
  // The worker emits explicit nulls for "no stage" / "no progress" on
  // terminal states; treating null as an invalid stage discarded `ready`
  // and surfaced a generic ENV_CHECK_FAILED after a successful render.
  if (value.stage != null && !stages.has(value.stage)) return null;
  if (value.progress != null && (value.progress < 0 || value.progress > 1)) return null;
  return {
    state: value.state as VideoEnvironmentStatus["state"],
    stage: (value.stage as VideoEnvironmentStatus["stage"]) ?? null,
    progress: value.progress ?? null,
    errorCode: value.errorCode ? environmentErrorCode(value.errorCode) : undefined,
    checkedAt: value.checkedAt && value.checkedAt > 0 ? value.checkedAt : undefined,
    requiresInstall: value.requiresInstall === true,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class VideoEnvironmentManager {
  private manifestURL: string;
  private manifestToken: string;
  private readonly octopHome: string;
  private readonly runtimeDir: string;
  private readonly greenTemp?: string;
  private readonly authBaseURL: () => string | null;
  private readonly requireHttps: boolean;
  private readonly minimalMode: boolean;
  private readonly logger: VideoLogger;
  private readonly jobs: VideoJobManager | null;
  private status: VideoEnvironmentStatus = { state: "unknown", stage: null, progress: null };
  private running = false;
  private mode: "check" | "verify" | null = null;
  private installRunning = false;
  private worker: ChildProcess | null = null;

  constructor(options: VideoBridgeOptions) {
    this.manifestURL = options.manifestURL;
    this.manifestToken = options.manifestToken ?? "";
    this.octopHome = options.octopHome;
    this.runtimeDir = options.runtimeDir;
    this.greenTemp = options.greenTemp;
    this.authBaseURL = options.authBaseURL;
    this.requireHttps = options.requireHttps ?? false;
    this.minimalMode = options.minimalMode ?? process.env.OCTOP_DESKTOP_MINIMAL !== "0";
    this.logger = options.logger;
    this.jobs = options.jobs ?? null;
  }

  /**
   * Replace the renderer catalog coordinates at runtime.
   *
   * The shell reads these from the server after login so an operator can move
   * the private repository or rotate its token without rebuilding clients.
   */
  configureManifest(coordinates: { manifestURL?: string; token?: string }): void {
    if (coordinates.manifestURL?.trim()) {
      this.manifestURL = coordinates.manifestURL.trim();
    }
    if (coordinates.token !== undefined) {
      this.manifestToken = coordinates.token.trim();
    }
  }

  bridgeInfo(): VideoBridgeInfo {
    return {
      version: 1,
      environmentVersion: 1,
      outputBatchVersion: 1,
      minimalMode: this.minimalMode,
      environmentInstallerURL: manifestURLs(this.manifestURL, this.requireHttps)[0] ?? "",
    };
  }

  snapshot(): VideoEnvironmentStatus {
    return { ...this.status, outputBatchSupported: outputBatchSupported(this.runtimeDir) };
  }

  private environmentCache(): string {
    return join(this.octopHome, "desktop-video-environment");
  }

  private async validateToken(token: unknown): Promise<void> {
    if (typeof token !== "string" || !token) throw new VideoBridgeError("AUTH_REQUIRED");
    const base = this.authBaseURL();
    if (!base) throw new VideoBridgeError("RUNTIME_UNAVAILABLE");
    try {
      await verifiedLibraryOwner(token, base);
    } catch (error) {
      if (error instanceof LibraryError && error.code === "AUTH_REQUIRED") throw new VideoBridgeError("AUTH_REQUIRED");
      throw error instanceof VideoBridgeError ? error : new VideoBridgeError("INTERNAL");
    }
  }

  /**
   * Read the renderer catalog coordinates from the server before an install.
   *
   * A private manifest needs a bearer token; the same setting that hands the
   * MCP components their coordinates also carries the Remotion catalog. A
   * missing answer keeps the build-time URL and token, so this stays optional.
   */
  private async applyServerCoordinates(token: unknown): Promise<void> {
    if (typeof token !== "string" || !token) return;
    const coords = await fetchComponentDownloadConfig(this.authBaseURL(), token);
    if (!coords?.remotionManifestURL) return;
    this.configureManifest({
      manifestURL: coords.remotionManifestURL,
      token: coords.token,
    });
    this.logger("video install: using server-provided renderer catalog");
  }

  /**
   * Dispatch a bridge action.
   *
   * The environment actions answer with a status; the job actions answer with
   * the job, a job list, or the result of an export. Both share the same
   * token check, so a page that lost its session gets AUTH_REQUIRED either
   * way.
   */
  async request(action: VideoBridgeAction, payload: Record<string, unknown> = {}): Promise<unknown> {
    if (action.startsWith("environment_")) {
      await this.validateToken(payload.token);
      switch (action) {
        case "environment_status":
          return this.snapshot();
        case "environment_check":
        case "environment_verify":
          return this.startEnvironment(action === "environment_verify" ? "verify" : "check");
        case "environment_install":
          await this.applyServerCoordinates(payload.token);
          return this.startInstall();
        default:
          throw new VideoBridgeError("RUNTIME_UNAVAILABLE");
      }
    }
    return this.requestJob(action, payload);
  }

  /** The job actions, which need the render job manager. */
  private async requestJob(
    action: VideoBridgeAction,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    if (!this.jobs) throw new VideoJobError("RUNTIME_UNAVAILABLE");
    const token = typeof payload.token === "string" ? payload.token : "";
    if (!token) throw new VideoJobError("AUTH_REQUIRED");
    const jobId = typeof payload.jobId === "string" ? payload.jobId : "";
    const projectId = typeof payload.projectId === "string" ? payload.projectId : "";
    switch (action) {
      case "start":
        return this.jobs.start(token, projectId);
      case "start_variants":
        return this.jobs.startVariants(token, projectId, readTargets(payload.targets));
      case "list":
        return this.jobs.list(token);
      case "get":
        return this.jobs.get(token, jobId);
      case "cancel":
        return this.jobs.cancel(token, jobId);
      case "retry":
        return this.jobs.retry(token, jobId);
      case "save":
        return this.jobs.save(token, jobId);
      case "save_batch":
        return this.jobs.saveBatch(token, jobId);
      default:
        throw new VideoJobError("INTERNAL");
    }
  }

  private setStatus(status: VideoEnvironmentStatus): void {
    this.status = { ...status, outputBatchSupported: outputBatchSupported(this.runtimeDir) };
    this.logger(
      `video environment state=${this.status.state} stage=${this.status.stage ?? "none"} code=${
        this.status.errorCode ?? ""
      } requiresInstall=${this.status.requiresInstall === true}`,
    );
  }

  private missingRuntime(): VideoEnvironmentStatus {
    return {
      state: "needs_setup",
      stage: null,
      progress: null,
      errorCode: "RUNTIME_MISSING",
      checkedAt: Date.now(),
      requiresInstall: true,
    };
  }

  private startEnvironment(mode: "check" | "verify"): VideoEnvironmentStatus {
    if (this.running) return this.snapshot();
    if ((this.greenTemp && !greenRuntimeDirectory(this.runtimeDir)) || !runtimeReady(this.runtimeDir)) {
      const status = this.missingRuntime();
      this.setStatus(status);
      return this.snapshot();
    }
    const cache = this.environmentCache();
    try {
      mkdirSync(cache, { recursive: true, mode: 0o700 });
    } catch {
      const status: VideoEnvironmentStatus = {
        state: "failed",
        stage: null,
        progress: null,
        errorCode: "ENV_DISK_FULL",
        checkedAt: Date.now(),
      };
      this.setStatus(status);
      return this.snapshot();
    }
    this.running = true;
    this.mode = mode;
    const status: VideoEnvironmentStatus = {
      state: mode === "verify" ? "verifying" : "checking",
      stage: "components",
      progress: null,
      checkedAt: Date.now(),
    };
    this.setStatus(status);
    void this.runWorker(mode, cache);
    return this.snapshot();
  }

  private async runWorker(mode: "check" | "verify", cache: string): Promise<void> {
    const nodePath = join(this.runtimeDir, process.platform === "win32" ? "node.exe" : "node");
    const worker = join(this.runtimeDir, "desktop-worker.mjs");
    const child = spawn(nodePath, [worker, `--${mode}`, "--cache", cache], {
      cwd: cache,
      env: videoWorkerEnv(this.runtimeDir, cache, this.greenTemp),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.worker = child;
    let final: VideoEnvironmentStatus | null = null;

    void (async () => {
      if (!child.stderr) return;
      for await (const chunk of child.stderr) {
        const line = String(chunk).trim();
        if (line) this.logger(`video env ${mode} stderr: ${line.slice(0, 500)}`);
      }
    })();

    const timer = setTimeout(() => {
      this.logger(`video env ${mode} timed out; killing worker`);
      signalTree(child, "SIGKILL");
    }, mode === "verify" ? VERIFY_TIMEOUT_MS : CHECK_TIMEOUT_MS);

    try {
      if (child.stdout) {
        let buffer = "";
        for await (const chunk of child.stdout) {
          buffer += String(chunk);
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            let message: WorkerMessage;
            try {
              message = JSON.parse(line.trim()) as WorkerMessage;
            } catch {
              continue;
            }
            if (message.type !== "environment") continue;
            const status = sanitizeStatus(message);
            if (!status) continue;
            if (["ready", "needs_setup", "failed"].includes(status.state)) final = status;
            else this.setStatus(status);
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        // The child can close while we are still draining stdout. Attaching a
        // close listener after that event would wait forever.
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        child.once("close", () => resolve());
        child.once("error", reject);
      });
    } catch (error) {
      this.logger(`video env ${mode} failed: ${errorMessage(error)}`);
    } finally {
      clearTimeout(timer);
      this.worker = null;
      this.running = false;
      this.mode = null;
    }

    if (final?.state === "needs_setup") {
      const status: VideoEnvironmentStatus = {
        ...final,
        errorCode: final.errorCode || "ENV_NOT_VERIFIED",
        requiresInstall: final.requiresInstall === true,
        checkedAt: Date.now(),
      };
      this.setStatus(status);
      return;
    }
    if (!final || final.state === "failed") {
      this.setStatus({
        state: "failed",
        stage: null,
        progress: null,
        errorCode: final?.errorCode || "ENV_CHECK_FAILED",
        checkedAt: Date.now(),
      });
      return;
    }
    this.setStatus({ ...final, checkedAt: Date.now() });
  }

  private startInstall(): VideoEnvironmentStatus {
    if (this.installRunning || this.running) throw new VideoBridgeError("BUSY");
    // The server-downloaded URL (set via configureManifest) takes precedence;
    // the environment variable and the build-time value are development
    // fallbacks that must not override a live operator setting.
    const raw = this.manifestURL || firstNonEmpty(process.env.OCTOP_DESKTOP_VIDEO_COMPONENTS_URL, "");
    const urls = manifestURLs(raw, this.requireHttps);
    if (urls.length === 0) throw new VideoBridgeError("NO_INSTALLER");

    this.installRunning = true;
    this.setStatus({
      state: "installing",
      stage: "components",
      progress: 0,
      checkedAt: Date.now(),
      requiresInstall: false,
    });
    void this.runInstall(urls);
    return this.snapshot();
  }

  private async runInstall(urls: string[]): Promise<void> {
    const started = Date.now();
    try {
      const authHeaders = this.manifestToken
        ? { Authorization: `Bearer ${this.manifestToken}` }
        : undefined;
      const manifestNetwork = new ComponentNetwork(urls, (line) => this.logger(line));
      await manifestNetwork.initialize();
      const manifest = await loadComponentManifest(
        urls,
        (url) => fetchManifestText(url, manifestNetwork, authHeaders),
        (line) => this.logger(line),
      );
      // A private repository needs the token on every part request too. Attach
      // it here rather than expecting it in the manifest, so a manifest hosted
      // elsewhere cannot redirect the token to a different host.
      if (authHeaders) {
        for (const part of manifest.parts) {
          part.headers = { ...authHeaders, ...part.headers };
        }
      }
      if (this.requireHttps) {
        for (const part of manifest.parts) {
          part.urls = manifestURLs(part.urls.join(","), true);
          if (part.urls.length === 0) throw new VideoBridgeError("PACKAGE_INVALID");
        }
      }
      const partURLs = manifest.parts.flatMap((part) => part.urls);
      const installNetwork = new ComponentNetwork(
        [...urls, ...partURLs],
        (line) => this.logger(line),
      );
      await installNetwork.initialize();

      const platform = componentPlatform();
      if (!platform || (manifest.platform && manifest.platform !== platform)) {
        this.logger(`video install: platform mismatch host=${platform || "none"} manifest=${manifest.platform ?? "any"}`);
        this.finishInstall("PACKAGE_INVALID");
        return;
      }

      const total = manifest.parts
        .filter((part) => part.required)
        .reduce((sum, part) => sum + (part.size ?? 0), 0);
      await fs.mkdir(this.runtimeDir, { recursive: true });
      if (this.greenTemp && !greenRuntimeDirectory(this.runtimeDir)) {
        this.finishInstall("PACKAGE_INVALID");
        return;
      }
      await runComponentInstall({
        root: this.runtimeDir,
        cacheDir: join(this.environmentCache(), "install"),
        manifest,
        network: installNetwork,
        logger: (line) => this.logger(line),
        defaultConnections: COMPONENT_CONNECTIONS,
        onProgress: (progress) => {
          const fraction = total > 0 ? Math.min(1, progress.received / total) : 0;
          this.setInstallProgress(progress.partId === "browser" ? "browser" : "components", fraction);
        },
      });
      this.logger(`video install: parts installed in ${Date.now() - started}ms`);
      this.installRunning = false;
      this.postInstallVerification();
    } catch (error) {
      const code = error instanceof ComponentDownloadError ? error.code : "DOWNLOAD_FAILED";
      this.logger(`video install: failed with ${code}: ${errorMessage(error)}`);
      this.installRunning = false;
      this.finishInstall(code);
    }
  }

  private postInstallVerification(): void {
    try {
      this.startEnvironment("verify");
      return;
    } catch (error) {
      this.logger(`video install: automatic verification unavailable: ${errorMessage(error)}`);
    }
    try {
      this.startEnvironment("check");
      return;
    } catch (error) {
      this.logger(`video install: post-install check unavailable: ${errorMessage(error)}`);
    }
    this.setStatus({
      state: "needs_setup",
      stage: "components",
      progress: null,
      errorCode: "ENV_NOT_VERIFIED",
      checkedAt: Date.now(),
      requiresInstall: false,
    });
  }

  private setInstallProgress(stage: "components" | "browser", progress: number): void {
    if (!this.installRunning) return;
    this.setStatus({
      state: "installing",
      stage,
      progress,
      checkedAt: Date.now(),
      requiresInstall: false,
    });
  }

  private finishInstall(code: "DOWNLOAD_FAILED" | "PACKAGE_INVALID"): void {
    this.setStatus({
      state: "failed",
      stage: null,
      progress: null,
      errorCode: environmentErrorCode(bridgeErrorCode(new VideoBridgeError(code))),
      checkedAt: Date.now(),
      requiresInstall: true,
    });
  }

  shutdown(): void {
    if (this.worker && !this.worker.killed) signalTree(this.worker, "SIGKILL");
  }
}

function greenRuntimeDirectory(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve the persistent runtime directory used by check and install.
 *
 * The runtime is a downloaded component, so it belongs with the rest of the
 * application's data. When the application folder already carries a runtime
 * (a green build shipped with one), that copy wins — it is the one the
 * release was tested against.
 */
export function resolveVideoRuntimeDir(options: {
  env?: string;
  executableDir: string;
  /** The application data directory, next to the executable. */
  appDataDir?: string;
  userDataDir: string;
  strictGreen?: boolean;
  exists?: (path: string) => boolean;
}): string {
  const exists = options.exists ?? existsSync;
  const override = (options.env ?? "").trim();
  if (override && !options.strictGreen) return override;
  const besideExe = join(options.executableDir, "video-runtime");
  const dataDir = (options.appDataDir ?? "").trim();
  if (options.strictGreen) {
    const dataRuntime = join(options.executableDir, "data", "video-runtime");
    try {
      if (!lstatSync(dataRuntime).isDirectory()) throw new Error("Green video runtime path is not a directory");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (runtimeReady(dataRuntime)) return dataRuntime;
    if (greenRuntimeDirectory(besideExe) && runtimeReady(besideExe) && exists(join(
      besideExe, "node_modules", ".remotion", "chrome-headless-shell",
      "win64", "chrome-headless-shell-win64", "chrome-headless-shell.exe",
    ))) return besideExe;
    return dataRuntime;
  }
  if (exists(besideExe)) return besideExe;
  if (dataDir) return join(dataDir, "video-runtime");
  return join(options.userDataDir, "video-runtime");
}
