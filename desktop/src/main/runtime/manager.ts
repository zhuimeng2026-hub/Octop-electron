/**
 * Python runtime shard manager — the main-process owner of optional parts.
 *
 * S7 keeps the shell a pure client (no local Python backend). The shards here
 * are the *render worker's* dependencies and optional SDKs the server asks for
 * via `FEATURE_DEPS_MISSING`; they are installed on demand through the
 * `octopDesktopRuntime` bridge. Nothing in this module starts a backend.
 *
 * The actual byte-level work is delegated to the proven component installer
 * (`video/download.ts`): manifest fetch, per-IP probing, parallel Range,
 * sha256 verification and safe archive extraction are shared, not duplicated.
 */

import { promises as fs } from "node:fs";
import { join } from "node:path";
import {
  ComponentNetwork,
} from "../video/network";
import {
  fetchManifestText,
  loadComponentManifest,
  manifestURLs,
  runComponentInstall,
} from "../video/download";
import type { ComponentManifest, ComponentPart } from "../video/types";
import { firstNonEmpty } from "../video/urls";
import { readCnbToken } from "../external-apps/component-installer";
import { RuntimeInstallError, type RuntimeManifest, type RuntimePlatform, type RuntimeSnapshot } from "./types";
import { runtimeCacheDir, runtimeInstallRoot } from "./download";

/** Baked by electron.vite.config.ts; guards against undefined in unit tests. */
declare const RUNTIME_MANIFEST_URL: string;

/** Build the platform token used in shard URLs (e.g. `windows-amd64`). */
export function runtimePlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): RuntimePlatform {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : "linux";
  const cpu = arch === "arm64" ? "arm64" : "amd64";
  return `${os}-${cpu}` as RuntimePlatform;
}

export interface RuntimeManagerOptions {
  /** Root the shards are extracted into (the runtime dir). */
  root: string;
  /** Cache dir for shard archives + install state. */
  cacheDir: string;
  /** Manifest URL, or a base URL to which `<platform>/manifest.json` is appended. */
  manifestURL: string;
  /**
   * Bearer token for a private distribution repository.
   *
   * The shards live in the same CNB repository as the video components, so
   * the server hands the same token down. A public repository needs none.
   */
  token?: string;
  /** Optional logger; defaults to a no-op. */
  logger?: (line: string) => void;
}

/** Shape written to `<cacheDir>/state.json` by the component installer. */
interface InstallState {
  version: string;
  parts: Record<string, { expected: string; sha256: string; size: number; at: string }>;
}

/**
 * One manager is shared by first-boot preparation and the renderer bridge.
 * It owns manifest + install state; a fresh manifest replaces the old state.
 */
export class RuntimeManager {
  private readonly root: string;
  private readonly cacheDir: string;
  private manifestURL: string;
  private token: string;
  private readonly logger: (line: string) => void;
  private manifest: RuntimeManifest | null = null;
  private network: ComponentNetwork | null = null;
  private installing = new Set<string>();

  constructor(options: RuntimeManagerOptions) {
    this.root = options.root;
    this.cacheDir = options.cacheDir;
    this.manifestURL = options.manifestURL;
    this.token = options.token?.trim() ?? "";
    this.logger = options.logger ?? (() => undefined);
  }

  /**
   * The headers every request to the distribution repository carries.
   *
   * A private repository rejects anonymous requests before it looks at the
   * path, so the token has to travel with the manifest fetch and with every
   * shard range request.
   */
  private authHeaders(): Record<string, string> | undefined {
    return this.token ? { Authorization: `Bearer ${this.token}` } : undefined;
  }

  /**
   * Replace the distribution coordinates at runtime.
   *
   * The server owns the live catalog URL and repository token. The shell
   * reads them right before an install so an operator can repoint or rotate
   * without a rebuild.
   */
  configure(coordinates: { manifestURL?: string; token?: string }): void {
    if (coordinates.manifestURL?.trim()) {
      this.manifestURL = coordinates.manifestURL.trim();
      // A new catalog invalidates the cached manifest and the network probe.
      this.manifest = null;
      this.network = null;
    }
    if (coordinates.token !== undefined) {
      this.token = coordinates.token.trim();
    }
  }

  /** Resolve the manifest URL (base URL gets `<platform>/manifest.json`). */
  private manifestURLs(): string[] {
    const raw = this.manifestURL.trim();
    if (!raw) return [];
    if (/\/manifest\.json$/i.test(raw)) return manifestURLs(raw);
    const platform = runtimePlatform();
    const base = raw.replace(/\/+$/, "");
    return manifestURLs(`${base}/${platform}/manifest.json,${base.replace(/^https:/, "http:")}/${platform}/manifest.json`);
  }

  private async ensureManifest(): Promise<RuntimeManifest> {
    if (this.manifest) return this.manifest;
    const urls = this.manifestURLs();
    if (urls.length === 0) throw new RuntimeInstallError("RUNTIME_UNAVAILABLE", "no runtime manifest URL configured");

    const network = this.network ?? new ComponentNetwork(urls, this.logger);
    this.network = network;
    await network.initialize();

    const manifest = await loadComponentManifest(
      urls,
      (url) => fetchManifestText(url, network, this.authHeaders()),
      this.logger,
    ) as unknown as RuntimeManifest;

    if (manifest.platform && manifest.platform !== runtimePlatform()) {
      throw new RuntimeInstallError("PLATFORM_MISMATCH", `manifest platform ${manifest.platform} != ${runtimePlatform()}`);
    }
    this.manifest = manifest;
    return manifest;
  }

  private async readState(): Promise<InstallState | null> {
    try {
      const body = await fs.readFile(join(this.cacheDir, "state.json"), "utf8");
      return JSON.parse(body) as InstallState;
    } catch {
      return null;
    }
  }

  /** The renderer-facing snapshot: version, ready flag and per-part status. */
  async snapshot(): Promise<RuntimeSnapshot> {
    let manifest: RuntimeManifest | null = null;
    try {
      manifest = await this.ensureManifest();
    } catch {
      // A missing manifest still yields a well-formed "not ready" snapshot —
      // the bridge never throws for a status read.
    }
    const state = await this.readState();
    const parts = (manifest?.parts ?? []).map((part) => ({
      id: part.id,
      installed: Boolean(state?.parts?.[part.id]),
      version: manifest?.version ?? "",
      size: part.size,
      installedAt: state?.parts?.[part.id]?.at,
    }));
    const required = (manifest?.parts ?? []).filter((p) => p.required);
    const ready = required.length > 0 && required.every((p) => Boolean(state?.parts?.[p.id]));
    return { version: 1, ready, parts };
  }

  /** Synchronous snapshot fallback for callers that cannot await. */
  snapshotSync(): RuntimeSnapshot {
    return { version: 1, ready: false, parts: [] };
  }

  /** Download + verify + extract one named part. Idempotent for cached parts. */
  async installPart(partId: string): Promise<void> {
    const id = partId.trim();
    if (!id) throw new RuntimeInstallError("NOT_FOUND", "empty part id");
    if (this.installing.has(id)) return; // concurrent requests share the in-flight install

    const manifest = await this.ensureManifest();
    const part = manifest.parts.find((p) => p.id === id);
    if (!part) throw new RuntimeInstallError("NOT_FOUND", `unknown runtime part: ${id}`);

    this.installing.add(id);
    try {
      // The component installer expects its own manifest shape; runtime parts
      // use the same fields (urls / sha256 / size / format / target).
      // The bearer token travels with every range request, so a private
      // distribution repository accepts the shard download.
      const authHeaders = this.authHeaders();
      const component: ComponentManifest = {
        schema: manifest.schema,
        version: manifest.version,
        platform: manifest.platform ?? runtimePlatform(),
        parts: [
          {
            ...(part as unknown as ComponentPart),
            headers: { ...(part.headers ?? {}), ...(authHeaders ?? {}) },
          },
        ],
      };
      const network = this.network ?? new ComponentNetwork(this.manifestURLs(), this.logger);
      await network.initialize();
      await runComponentInstall({
        root: this.root,
        cacheDir: this.cacheDir,
        manifest: component,
        network,
        logger: this.logger,
      });
      this.logger(`runtime install: part ${id} ready`);
    } catch (error) {
      const code = this.classifyError(error);
      throw new RuntimeInstallError(code, `install ${id} failed: ${String(error)}`);
    } finally {
      this.installing.delete(id);
    }
  }

  private classifyError(error: unknown): import("./types").RuntimeErrorCode {
    const message = String(error).toLowerCase();
    if (message.includes("checksum") || message.includes("sha256") || message.includes("digest")) {
      return "CHECKSUM_MISMATCH";
    }
    if (message.includes("package") || message.includes("extract") || message.includes("zip")) {
      return "PACKAGE_INVALID";
    }
    if (message.includes("404") || message.includes("not found")) return "NOT_FOUND";
    return "DOWNLOAD_FAILED";
  }
}

let activeManager: RuntimeManager | null = null;

/**
 * Where the runtime shards are installed.
 *
 * A green build keeps every byte it manages inside the application folder, so
 * the install root follows the application data directory — the same place the
 * logs and the caches live. Falling back to the user's home directory would
 * put the shards outside the application, and a copied folder would stop
 * finding the runtime it already downloaded.
 *
 * `OCTOP_HOME` still wins when it is set: that is the explicit override for
 * development and for deployments that want the data elsewhere.
 */
function defaultOctopHome(applicationDataDirectory = ""): string {
  const configured = (process.env.OCTOP_HOME ?? "").trim();
  if (configured) return configured;
  const dataDirectory = applicationDataDirectory.trim();
  if (dataDirectory) return dataDirectory;
  const home = process.env.USERPROFILE || process.env.HOME || "";
  return home ? join(home, ".octop") : ".octop";
}

function bakedManifestURL(): string {
  try {
    return RUNTIME_MANIFEST_URL;
  } catch {
    return "";
  }
}

/**
 * The process-wide manager, read by the IPC bridge. Lazily creates a default
 * instance from the baked manifest URL so `install_part` works even when
 * bootstrap did not explicitly install one (e.g. remote thin shell).
 *
 * `applicationDataDirectory` is the application data directory of the running
 * build. It is where the shards go in a green build; without it the manager
 * would fall back to the user's home directory, which is outside the
 * application folder.
 */
export function getRuntimeManager(applicationDataDirectory = ""): RuntimeManager | null {
  if (activeManager) return activeManager;
  const manifestURL = bakedManifestURL();
  if (!manifestURL) return null;
  const home = defaultOctopHome(applicationDataDirectory);
  activeManager = new RuntimeManager({
    root: runtimeInstallRoot(home),
    cacheDir: runtimeCacheDir(home),
    manifestURL,
    // The fallback for a shell that has no server answer: the repository
    // token from the environment or from the user's CNB token file.
    token: firstNonEmpty(process.env.OCTOP_DESKTOP_VIDEO_COMPONENTS_TOKEN, readCnbToken()),
  });
  return activeManager;
}

export function setRuntimeManager(manager: RuntimeManager | null): void {
  activeManager = manager;
}
