/**
 * Managed component installer: downloads the video components the desktop
 * shell drives, using the same chunked, resumable path as the video runtime.
 *
 * The components are large (the two Python trees together are around 1.7GB),
 * so they are not shipped inside the package. They are fetched on demand from
 * a distribution repository, exactly like the Remotion runtime, and land in
 * the layout the managed registry already resolves:
 *
 *   <appData>/components/<id>/<version>/          component code
 *   <appData>/components/<id>/<version>/python/   its own interpreter
 *
 * Each component carries its own interpreter. They are not interchangeable:
 * rea-video's wheels are cp313 and the studio's are cp312, and their MCP
 * majors differ as well (2.x versus 1.x), so a shared site-packages would
 * break one of them.
 */

import { promises as fs, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  ComponentDownloadError,
  fetchManifestText,
  manifestURLs,
  runComponentInstall,
} from "../video/download";
import { ComponentNetwork } from "../video/network";
import type { ComponentManifest, VideoLogger } from "../video/types";

/** The schema the component distribution manifest must declare. */
export const COMPONENT_MANIFEST_SCHEMA = "octop-video-components/1";

/** How many parallel range requests a single part may use. */
const COMPONENT_CONNECTIONS = 4;

/**
 * One component inside the distribution manifest.
 *
 * The manifest is a superset of the runtime manifest: the runtime installs
 * into a single root, while the components install side by side under
 * `components/<id>/<version>`.
 */
export interface ManagedComponentRelease {
  /** Component id; must match the managed registry's manifest id. */
  id: string;
  /** Immutable version directory; must match the registry's manifest version. */
  version: string;
  /** The parts that make up this component. */
  parts: ComponentManifest["parts"];
}
/** The distribution manifest: a catalog of the components on offer. */
export interface ComponentCatalog {
  schema?: string;
  components: ManagedComponentRelease[];
}

/** One component's installation state, as the UI sees it. */
export interface ComponentInstallState {
  id: string;
  /** `ready` | `missing` | `installing` | `failed`. */
  state: "ready" | "missing" | "installing" | "failed";
  /** 0..1 across the whole component, or null when nothing is known yet. */
  progress: number | null;
  /** The part currently being fetched, for a readable progress line. */
  partId: string | null;
  /** Machine-readable failure reason. */
  errorCode: string | null;
  /** Human-readable detail; safe to show. */
  message: string;
}

/**
 * Read the CNB access token from the user's home directory.
 *
 * The file holds either a bare token or `username:token`; the CNB format is
 * the latter, where the password part is what the API wants as a bearer
 * token. A missing or malformed file yields an empty string — the caller
 * then works with a public distribution repository.
 */
export function readCnbToken(home = homedir()): string {
  try {
    const raw = readFileSync(join(home, ".cnb_token"), "utf8").trim();
    if (!raw) return "";
    const separator = raw.indexOf(":");
    return separator >= 0 ? raw.slice(separator + 1).trim() : raw;
  } catch {
    return "";
  }
}

export interface ComponentInstallerOptions {
  appDataDirectory: string;
  /** Comma-separated manifest URLs; the first reachable one wins. */
  manifestURL: string;
  /** Whether every download URL must be HTTPS. */
  requireHttps?: boolean;
  /** Where the downloaded archives are cached between runs. */
  cacheDirectory: string;
  /**
   * Bearer token for a private distribution repository.
   *
   * A public repository serves its archives anonymously; a private one
   * rejects the anonymous request before it looks at the path, so the
   * authorization header has to travel with every request. The header is
   * attached here rather than read from the manifest, so a manifest fetched
   * from one place cannot make the client send its token somewhere else.
   */
  token?: string;
  logger: VideoLogger;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Resolve a part's download URLs.
 *
 * The distribution manifest may name its archives either absolutely (a full
 * CDN URL) or relatively to the manifest itself — the archives live next to
 * the catalog in the distribution repository, so a relative name keeps the
 * manifest portable between mirrors.
 */
export function resolvePartURLs(raw: string[], manifestURLsList: string[]): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const value = entry.trim();
    if (!value) continue;
    if (/^https?:\/\//i.test(value)) {
      if (!seen.has(value)) {
        seen.add(value);
        resolved.push(value);
      }
      continue;
    }
    // Relative: resolve against every mirror's directory, so a mirror that
    // fails can be replaced by the next one.
    for (const manifestURL of manifestURLsList) {
      try {
        const base = new URL(manifestURL);
        const candidate = new URL(value, base).toString();
        if (!seen.has(candidate)) {
          seen.add(candidate);
          resolved.push(candidate);
        }
      } catch {
        // A bad manifest URL must not throw away the other mirrors.
      }
    }
  }
  return resolved;
}

/**
 * Parse the distribution manifest.
 *
 * The catalog is fetched from a raw file in the distribution repository, so
 * the shape is validated here rather than trusted: a manifest that names a
 * component the shell does not know about, or that points at a different
 * version than the registry locks, would install something the shell refuses
 * to use.
 */
export function parseComponentCatalog(
  raw: string,
  expected: Readonly<Record<string, string>>,
): ComponentCatalog {
  // PowerShell 5.1 的 `Set-Content -Encoding utf8` writes a BOM; a manifest
  // produced on Windows arrives with U+FEFF and JSON.parse would reject it.
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Partial<ComponentCatalog>;
  if (!parsed || !Array.isArray(parsed.components)) {
    throw new ComponentDownloadError("PACKAGE_INVALID", "组件清单缺少 components");
  }
  for (const component of parsed.components) {
    if (!component?.id || typeof component.id !== "string") {
      throw new ComponentDownloadError("PACKAGE_INVALID", "组件清单条目缺少 id");
    }
    if (!Array.isArray(component.parts) || component.parts.length === 0) {
      throw new ComponentDownloadError("PACKAGE_INVALID", `组件 ${component.id} 没有可下载的分片`);
    }
    for (const part of component.parts) {
      if (!/^[a-f0-9]{64}$/i.test(part.sha256 ?? "")) {
        throw new ComponentDownloadError("PACKAGE_INVALID", `组件 ${component.id} 的分片 ${part.id || "?"} 缺少 SHA256`);
      }
    }    const locked = expected[component.id];
    if (!locked) {
      throw new ComponentDownloadError("PACKAGE_INVALID", `组件清单包含未知组件：${component.id}`);
    }
    if (component.version !== locked) {
      throw new ComponentDownloadError(
        "PACKAGE_INVALID",
        `组件 ${component.id} 的版本 ${component.version} 与清单锁定的 ${locked} 不一致`,
      );
    }
  }
  return parsed as ComponentCatalog;
}

/**
 * Install the managed video components.
 *
 * The download machinery is the one the video runtime uses: a manifest drives
 * the parts, each part is fetched with parallel range requests, verified by
 * SHA-256, cached between runs, and unpacked into its target directory. The
 * only difference is the destination — the components install side by side
 * under `components/<id>/<version>` instead of into one runtime root.
 */
export class ComponentInstaller {
  private readonly options: ComponentInstallerOptions;
  private readonly states = new Map<string, ComponentInstallState>();
  private installing = false;

  constructor(options: ComponentInstallerOptions) {
    this.options = options;
  }

  /**
   * Replace the distribution coordinates at runtime.
   *
   * The catalog URL and the repository token are baked into the client at
   * build time, but an operator may point a deployed fleet at a different
   * repository (or rotate its token) without rebuilding. The server exposes
   * the current values through /api/providers/component-download; the shell
   * calls this right before an install so the download uses live settings.
   */
  configure(coordinates: { manifestURL?: string; token?: string }): void {
    if (coordinates.manifestURL?.trim()) {
      this.options.manifestURL = coordinates.manifestURL.trim();
    }
    if (coordinates.token !== undefined) {
      this.options.token = coordinates.token.trim();
    }
  }

  /** The state of every known component, for the UI. */
  snapshot(): ComponentInstallState[] {
    return [...this.states.values()];
  }

  /** Mark a component as installing and start the work. */
  async install(
    id: string,
    expected: Readonly<Record<string, string>>,
    onProgress?: (state: ComponentInstallState) => void,
  ): Promise<ComponentInstallState> {
    if (this.installing) {
      return this.setState(id, { state: "busy" as never, progress: null, partId: null, errorCode: "BUSY", message: "另一个组件正在安装" });
    }
    const urls = manifestURLs(this.options.manifestURL, this.options.requireHttps);
    if (urls.length === 0) {
      return this.setState(id, {
        state: "failed",
        progress: null,
        partId: null,
        errorCode: "NO_INSTALLER",
        message: "没有配置组件下载地址",
      });
    }

    this.installing = true;
    this.setState(id, { state: "installing", progress: 0, partId: null, errorCode: null, message: "正在获取组件清单" }, onProgress);

    try {
      const network = new ComponentNetwork(urls, (line) => this.options.logger(line));
      await network.initialize();
      const catalogText = await this.fetchCatalog(urls, network);
      const catalog = parseComponentCatalog(catalogText, expected);
      const release = catalog.components.find((item) => item.id === id);
      if (!release) {
        throw new ComponentDownloadError("PACKAGE_INVALID", `分发清单中没有组件 ${id}`);
      }

      // Each part names its own target below the component directory, so the
      // code and the interpreter land side by side under one version folder.
      const root = this.options.appDataDirectory;
      const authHeaders = this.options.token
        ? { Authorization: `Bearer ${this.options.token}` }
        : undefined;
      const manifest: ComponentManifest = {
        version: release.version,
        parts: release.parts.map((part) => ({
          ...part,
          // A relative URL is resolved against the manifest's own directory,
          // which is where the distribution repository keeps its archives.
          urls: resolvePartURLs(part.urls, urls),
          headers: { ...(part.headers ?? {}), ...(authHeaders ?? {}) },
          target: part.target ?? `components/${release.id}/${release.version}`,
        })),
      };

      const partURLs = manifest.parts.flatMap((part) => part.urls);
      const installNetwork = new ComponentNetwork(
        [...urls, ...partURLs],
        (line) => this.options.logger(line),
      );
      await installNetwork.initialize();

      const total = manifest.parts
        .filter((part) => part.required !== false)
        .reduce((sum, part) => sum + (part.size ?? 0), 0);

      await runComponentInstall({
        root,
        cacheDir: join(this.options.cacheDirectory, id),
        manifest,
        network: installNetwork,
        logger: (line) => this.options.logger(line),
        defaultConnections: COMPONENT_CONNECTIONS,
        onProgress: (progress) => {
          const fraction = total > 0 ? Math.min(1, progress.received / total) : 0;
          this.setState(
            id,
            { state: "installing", progress: fraction, partId: progress.partId, errorCode: null, message: `正在下载 ${progress.partId}` },
            onProgress,
          );
        },
      });

      return this.setState(id, {
        state: "ready",
        progress: 1,
        partId: null,
        errorCode: null,
        message: "组件已安装",
      }, onProgress);
    } catch (error) {
      const code = error instanceof ComponentDownloadError ? error.code : "DOWNLOAD_FAILED";
      this.options.logger(`component install: ${id} failed with ${code}: ${errorMessage(error)}`);
      return this.setState(id, {
        state: "failed",
        progress: null,
        partId: null,
        errorCode: code,
        message: errorMessage(error),
      }, onProgress);
    } finally {
      this.installing = false;
    }
  }

  /** Fetch the catalog text from the first mirror that answers. */
  private async fetchCatalog(urls: string[], network: ComponentNetwork): Promise<string> {
    let lastError: unknown;
    const headers = this.options.token
      ? { Authorization: `Bearer ${this.options.token}` }
      : undefined;
    for (const url of urls) {
      try {
        const { status, body } = await fetchManifestText(url, network, headers);
        if (status !== 200) throw new Error(`HTTP ${status}`);
        return body;
      } catch (error) {
        lastError = error;
        this.options.logger(`component install: catalog fetch failed for ${url}: ${errorMessage(error)}`);
      }
    }
    throw new ComponentDownloadError("DOWNLOAD_FAILED", `组件清单不可用：${errorMessage(lastError)}`);
  }

  /** Record and report a component's state. */
  private setState(
    id: string,
    state: Omit<ComponentInstallState, "id">,
    onProgress?: (state: ComponentInstallState) => void,
  ): ComponentInstallState {
    const next: ComponentInstallState = { id, ...state };
    this.states.set(id, next);
    onProgress?.(next);
    return next;
  }

  /** Whether the component is already installed under the app data root. */
  async isInstalled(id: string, version: string): Promise<boolean> {
    const directory = join(this.options.appDataDirectory, "components", id, version);
    try {
      const stat = await fs.stat(directory);
      return stat.isDirectory();
    } catch {
      return false;
    }
  }
}
