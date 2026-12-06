import * as nodePath from "node:path";
import { existsSync, statSync } from "node:fs";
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
  version: "6a907059fc69bf3f7c2e8c9394ed876d203510aa",
  repository: "zhuimeng2026-hub/rea-video",
  source: "https://github.com/zhuimeng2026-hub/rea-video/commit/6a907059fc69bf3f7c2e8c9394ed876d203510aa",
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
  version: "ffbd2788ca629b2525d5fec4f4ce6278be22e226",
  repository: "zhuimeng2026-hub/capsule-cinema",
  source: "https://github.com/zhuimeng2026-hub/capsule-cinema/commit/ffbd2788ca629b2525d5fec4f4ce6278be22e226",
  entry: "scripts/mcp_server.py",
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
  /** True when paths come from a developer-only source checkout. */
  developerOverride: boolean;
}

export interface ManagedComponentDeveloperOverride {
  root?: string;
  python?: string;
}

export type ManagedComponentDeveloperOverrides = Partial<
  Record<"rea-video" | "capsule-cinema", ManagedComponentDeveloperOverride>
>;

type AbsolutePathApi = Pick<typeof nodePath, "isAbsolute" | "parse" | "sep">;

/** Windows accepts rooted paths without a volume/share; these depend on cwd's drive. */
export function isFullyQualifiedAbsolutePath(
  value: string,
  pathApi: AbsolutePathApi = nodePath,
): boolean {
  if (!pathApi.isAbsolute(value)) return false;
  if (pathApi.sep !== "\\") return true;
  return /^[A-Za-z]:[\\/]/.test(value)
    || /^\\\\[^\\]+\\[^\\]+/.test(value)
    || /^\\\\\?\\(?:[A-Za-z]:\\|UNC\\[^\\]+\\[^\\]+)/i.test(value);
}

/** Read developer-only overrides. Packaged applications always ignore them. */
export function readManagedComponentDeveloperOverrides(
  env: NodeJS.ProcessEnv,
  isPackaged: boolean,
): ManagedComponentDeveloperOverrides {
  if (isPackaged) return {};
  const result: ManagedComponentDeveloperOverrides = {};
  for (const [id, prefix] of [
    ["rea-video", "OCTOP_DEV_REA_VIDEO"],
    ["capsule-cinema", "OCTOP_DEV_CAPSULE_CINEMA"],
  ] as const) {
    const root = env[`${prefix}_DIR`]?.trim();
    const python = env[`${prefix}_PYTHON`]?.trim();
    if (root || python) result[id] = { root, python };
  }
  return result;
}

/**
 * Minimal manifest registry. It resolves paths under the supplied application
 * data directory and generates an MCP entry without writing to the manual
 * external-app store or starting a session.
 */
export class ManagedComponentRegistry {
  private readonly manifests = new Map<string, ManagedComponentManifest>();
  private readonly appDataDirectory: string;
  private readonly developerOverrides: ManagedComponentDeveloperOverrides;

  constructor(
    appDataDirectory: string,
    manifests: readonly ManagedComponentManifest[] = [],
    developerOverrides: ManagedComponentDeveloperOverrides = {},
  ) {
    this.appDataDirectory = appDataDirectory;
    this.developerOverrides = developerOverrides;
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
        developerOverride: false,
      };
    }

    const isReaVideo =
      manifest.id === "rea-video" &&
      manifest.entry === "scripts/rea_video_mcp.py" &&
      manifest.runtime?.kind === "python";
    const isCapsuleCinema =
      manifest.id === "capsule-cinema" &&
      manifest.entry === "scripts/mcp_server.py" &&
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
        developerOverride: false,
      };
    }

    const override = this.developerOverrides[manifest.id as "rea-video" | "capsule-cinema"];
    if (override) {
      try {
        const paths = resolveDeveloperOverride(manifest, override, this.appDataDirectory);
        const entry: ExternalAppConfig = {
          id: isReaVideo ? "managed-rea-video" : "managed-capsule-cinema",
          name: isReaVideo ? "rea-video（开发源码）" : "capsule-cinema（开发源码）",
          kind: "mcp",
          path: paths.componentDirectory,
          command: paths.runtimePath,
          args: [paths.entryPath],
          cwd: paths.workingDirectoryPath,
          description: `${manifest.id} developer source checkout (version not reported)`,
          enabled: true,
        };
        const missingPaths = [
          paths.componentDirectory,
          paths.entryPath,
          paths.runtimePath,
        ].filter((path) => !existsSync(path));
        if (existsSync(paths.entryPath) && !statSync(paths.entryPath).isFile()) {
          missingPaths.push(paths.entryPath);
        }
        if (missingPaths.length) {
          return {
            id, state: "missing",
            message: `开发源码配置不完整，${manifest.id} 缺少：${missingPaths.join(", ")}`,
            entry, paths, validation: null, missingPaths, developerOverride: true,
          };
        }
        const validation = validateEntry(entry);
        if (!validation.ok) {
          return {
            id, state: "invalid", message: `开发源码配置无效：${validation.message}`,
            entry, paths, validation, missingPaths: [], developerOverride: true,
          };
        }
        return {
          id, state: "ready", message: `${manifest.id} 开发源码已就绪（本地版本未报告）`,
          entry, paths, validation, missingPaths: [], developerOverride: true,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "开发源码配置无效";
        return {
          id, state: "invalid", message: `开发源码配置无效：${message}`,
          entry: null, paths: null, validation: null, missingPaths: [], developerOverride: true,
        };
      }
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
        developerOverride: false,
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
        developerOverride: false,
      };
    }

    // A component that ships its own interpreter uses it. The two video
    // components cannot share one runtime: rea-video needs Python 3.13 (its
    // wheels are cp313) and the studio needs 3.12, and their MCP majors
    // differ as well (2.x vs 1.x). The bundled interpreter sits inside the
    // component directory, so it travels with the component and stays
    // self-contained on another machine.
    const bundledPython = nodePath.join(paths.componentDirectory, "python", "python.exe");
    const command = existsSync(bundledPython) ? bundledPython : paths.runtimePath;

    const entry: ExternalAppConfig = {
      id: isReaVideo ? "managed-rea-video" : "managed-capsule-cinema",
      name: isReaVideo ? "rea-video（受管组件）" : "capsule-cinema（受管组件）",
      // Both components are MCP servers. The studio's re-render is driven by
      // the `reassemble_workspace` tool, and the manager drops the tool name
      // for a CLI entry — registering the studio as a CLI made the managed
      // component unusable for the very feature it exists to serve.
      kind: "mcp",
      path: paths.componentDirectory,
      command,
      args: [paths.entryPath],
      cwd: paths.workingDirectoryPath,
      description: isReaVideo
        ? `受管 rea-video MCP（${manifest.version}）`
        : `受管 capsule-cinema MCP（${manifest.version}）`,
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
        developerOverride: false,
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
        developerOverride: false,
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
      developerOverride: false,
    };
  }
}

function resolveDeveloperOverride(
  manifest: ManagedComponentManifest,
  override: ManagedComponentDeveloperOverride,
  appDataDirectory: string,
): ResolvedManagedComponent {
  const root = override.root?.trim() ?? "";
  const python = override.python?.trim() ?? "";
  if (!root) throw new Error("源码目录变量必须与 Python 变量一起配置");
  if (!isFullyQualifiedAbsolutePath(root)) throw new Error("源码目录必须是完整的绝对路径");
  if (python && !isFullyQualifiedAbsolutePath(python)) {
    throw new Error("Python 解释器必须是完整的绝对路径");
  }
  const componentDirectory = nodePath.resolve(root);
  const entryPath = nodePath.resolve(componentDirectory, manifest.entry);
  const runtimePath = python || nodePath.join(
    componentDirectory,
    ".venv",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );
  return {
    manifest,
    componentDirectory,
    entryPath,
    runtimePath,
    workingDirectoryPath: componentDirectory,
    dataDirectoryPath: nodePath.resolve(appDataDirectory, manifest.dataDirectory),
    cacheDirectoryPath: nodePath.resolve(appDataDirectory, manifest.cacheDirectory),
  };
}
