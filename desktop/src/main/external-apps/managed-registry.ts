import { existsSync } from "node:fs";
import type {
  ExternalAppConfig,
  ExternalAppValidation,
  ManagedComponentManifest,
  ResolvedManagedComponent,
} from "../../shared/ipc-contract";
import { resolveManagedComponentPaths } from "./managed-components";
import { validateEntry } from "./validate";

export const REA_VIDEO_COMPONENT_MANIFEST: ManagedComponentManifest = {
  id: "rea-video",
  version: "7a623e92cae35b21879423d14092c95eba006317",
  repository: "zhuimeng2026-hub/rea-video",
  source: "https://github.com/zhuimeng2026-hub/rea-video/commit/7a623e92cae35b21879423d14092c95eba006317",
  entry: "scripts/rea_video_mcp.py",
  runtime: {
    kind: "python",
    executable: "runtime/python/python.exe",
  },
  workingDirectory: ".",
  dataDirectory: "components-data/rea-video",
  cacheDirectory: "cache/rea-video",
};


export const CAPSULE_CINEMA_COMPONENT_MANIFEST: ManagedComponentManifest = {
  id: "capsule-cinema",
  version: "5cae00e854a6b7940a6f0a172c7e5232dc9285ae",
  repository: "zhuimeng2026-hub/capsule-cinema",
  source: "https://github.com/JuneYaooo/capsule-cinema/commit/5cae00e854a6b7940a6f0a172c7e5232dc9285ae",
  entry: "scripts/run_concat.py",
  runtime: {
    kind: "python",
    executable: "runtime/python/python.exe",
  },
  workingDirectory: ".",
  dataDirectory: "components-data/capsule-cinema",
  cacheDirectory: "cache/capsule-cinema",
};

export type ManagedComponentState =
  | "ready"
  | "missing"
  | "invalid"
  | "unregistered";

export interface ManagedComponentRegistration {
  id: string;
  state: ManagedComponentState;
  message: string;
  /** Generated from the manifest even while files are missing, for diagnostics/UI. */
  entry: ExternalAppConfig | null;
  paths: ResolvedManagedComponent | null;
  validation: ExternalAppValidation | null;
  missingPaths: string[];
}

/**
 * Minimal manifest registry. It resolves paths under the supplied application
 * data directory and generates an MCP entry without writing to the manual
 * external-app store or starting a session.
 */
export class ManagedComponentRegistry {
  private readonly manifests = new Map<string, ManagedComponentManifest>();
  private readonly appDataDirectory: string;

  constructor(
    appDataDirectory: string,
    manifests: readonly ManagedComponentManifest[] = [],
  ) {
    this.appDataDirectory = appDataDirectory;
    for (const manifest of manifests) this.register(manifest);
  }

  register(manifest: ManagedComponentManifest): void {
    if (this.manifests.has(manifest.id)) {
      throw new Error(`managed component already registered: ${manifest.id}`);
    }
    this.manifests.set(manifest.id, manifest);
  }

  list(): ManagedComponentRegistration[] {
    return [...this.manifests.keys()].map((id) => this.resolve(id));
  }

  resolve(id: string): ManagedComponentRegistration {
    const manifest = this.manifests.get(id);
    if (!manifest) {
      return {
        id,
        state: "unregistered",
        message: `未注册受管组件：${id}`,
        entry: null,
        paths: null,
        validation: null,
        missingPaths: [],
      };
    }

    const isReaVideo =
      manifest.id === "rea-video" &&
      manifest.entry === "scripts/rea_video_mcp.py" &&
      manifest.runtime?.kind === "python";
    const isCapsuleCinema =
      manifest.id === "capsule-cinema" &&
      manifest.entry === "scripts/run_concat.py" &&
      manifest.runtime?.kind === "python";
    if (!isReaVideo && !isCapsuleCinema) {
      return {
        id,
        state: "invalid",
        message: "当前受管注册器仅支持已核验的 rea-video MCP 和 capsule-cinema CLI 入口",
        entry: null,
        paths: null,
        validation: null,
        missingPaths: [],
      };
    }

    let paths: ResolvedManagedComponent | null;
    try {
      paths = resolveManagedComponentPaths(manifest, this.appDataDirectory);
    } catch (error) {
      return {
        id,
        state: "invalid",
        message: error instanceof Error ? error.message : "受管组件清单无效",
        entry: null,
        paths: null,
        validation: null,
        missingPaths: [],
      };
    }

    if (!paths) {
      return {
        id,
        state: "missing",
        message: "受管组件清单未提供",
        entry: null,
        paths: null,
        validation: null,
        missingPaths: [],
      };
    }

    const entry: ExternalAppConfig = {
      id: isReaVideo ? "managed-rea-video" : "managed-capsule-cinema",
      name: isReaVideo ? "rea-video（受管组件）" : "capsule-cinema（受管组件）",
      kind: isReaVideo ? "mcp" : "cli",
      path: paths.componentDirectory,
      command: paths.runtimePath,
      args: [paths.entryPath],
      cwd: paths.workingDirectoryPath,
      description: isReaVideo
        ? `受管 rea-video MCP（${manifest.version}）`
        : `受管 capsule-cinema CLI（${manifest.version}）`,
      enabled: true,
    };

    const requiredPaths = [
      paths.componentDirectory,
      paths.entryPath,
      paths.runtimePath,
      paths.workingDirectoryPath,
    ];
    const missingPaths = [...new Set(requiredPaths.filter((path) => !existsSync(path)))];
    if (missingPaths.length > 0) {
      return {
        id,
        state: "missing",
        message: `受管组件尚未完整安装，缺少：${missingPaths.join(", ")}`,
        entry,
        paths,
        validation: null,
        missingPaths,
      };
    }

    const validation = validateEntry(entry);
    if (!validation.ok) {
      return {
        id,
        state: "invalid",
        message: validation.message,
        entry,
        paths,
        validation,
        missingPaths: [],
      };
    }

    return {
      id,
      state: "ready",
      message: isReaVideo
        ? "受管 rea-video MCP 已就绪"
        : "受管 capsule-cinema CLI 已就绪",
      entry,
      paths,
      validation,
      missingPaths: [],
    };
  }
}
