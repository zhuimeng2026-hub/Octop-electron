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
import componentLocks from "../../../../component-locks.json" with { type: "json" };

/**
 * Two components cannot share one site-packages: capsule-cinema needs mcp 1.x
 * (`mcp.server.fastmcp.FastMCP`) and rea-video needs mcp 2.x
 * (`mcp.server.MCPServer`), and mcp 2.x removed the fastmcp module. Mixing
 * the majors in one environment fails at import time, so each component points
 * at the runtime that carries the dependency set it needs.
 *
 * The two runtime layouts differ, and the difference is not cosmetic:
 *
 * - `runtime/python/` is a standalone portable interpreter, so `python.exe`
 *   sits at its root. capsule-cinema uses it directly; its site-packages
 *   already carry the mcp 1.x the studio was verified against.
 * - `runtime/python-rea-video/` is a virtual environment, so its interpreter
 *   lives under `Scripts/` (`bin/` on POSIX). rea-video needs the mcp 2.x that
 *   only this environment provides; `scripts/fix-green-capsule-cinema.ps1`
 *   builds it.
 */
interface ComponentLock {
  version: string;
  repository: string;
}

/**
 * Managed-component commit locks live in the repo-root `component-locks.json`
 * (schema `octop-component-locks/1`). It is the single source of truth: the
 * shell, packaging scripts and release-manifest checks all read that file, so a
 * lock bump edits one file instead of several hard-coded copies.
 */
function componentLock(id: "rea-video" | "capsule-cinema"): ComponentLock {
  const entry = (
    componentLocks.components as Record<string, Partial<ComponentLock> | undefined>
  )[id];
  if (
    !entry ||
    typeof entry.version !== "string" ||
    !/^[0-9a-f]{40}$/.test(entry.version) ||
    typeof entry.repository !== "string" ||
    entry.repository.length === 0
  ) {
    throw new Error(`component-locks.json is missing a valid lock for ${id}`);
  }
  return { version: entry.version, repository: entry.repository };
}

function componentSource(lock: ComponentLock): string {
  return `https://github.com/${lock.repository}/commit/${lock.version}`;
}

const REA_VIDEO_LOCK = componentLock("rea-video");
const CAPSULE_CINEMA_LOCK = componentLock("capsule-cinema");

export const REA_VIDEO_COMPONENT_MANIFEST: ManagedComponentManifest = {
  id: "rea-video",
  version: REA_VIDEO_LOCK.version,
  repository: REA_VIDEO_LOCK.repository,
  source: componentSource(REA_VIDEO_LOCK),
  entry: "scripts/rea_video_mcp.py",
  runtime: {
    kind: "python",
    // A virtual environment, so the interpreter lives under Scripts/bin.
    executable:
      process.platform === "win32"
        ? "runtime/python-rea-video/Scripts/python.exe"
        : "runtime/python-rea-video/bin/python",
  },
  workingDirectory: ".",
  dataDirectory: "components-data/rea-video",
  cacheDirectory: "cache/rea-video",
};


/**
 * Capsule Cinema is registered as an **MCP** component.
 *
 * The re-render and edit surfaces drive it through MCP tool calls
 * (`reassemble_workspace`, `read_editable_project`, …), and the MCP server
 * was not part of the studio at the earlier pinned revision — a `run_concat.py`
 * CLI entry could not answer a tool call at all, so the whole re-render flow
 * failed with "外部应用执行超时" even for a healthy install.
 */
export const CAPSULE_CINEMA_COMPONENT_MANIFEST: ManagedComponentManifest = {
  id: "capsule-cinema",
  version: CAPSULE_CINEMA_LOCK.version,
  repository: CAPSULE_CINEMA_LOCK.repository,
  source: componentSource(CAPSULE_CINEMA_LOCK),
  entry: "scripts/mcp_server.py",
  runtime: {
    kind: "python",
    // The standalone portable interpreter: python.exe sits at the directory
    // root, not under Scripts/ (that layout belongs to a virtual environment).
    executable:
      process.platform === "win32"
        ? "runtime/python/python.exe"
        : "runtime/python/bin/python3",
  },
  workingDirectory: ".",
  dataDirectory: "components-data/capsule-cinema",
  cacheDirectory: "cache/capsule-cinema",
};

/**
 * Built-in manifest provider.
 *
 * The registry below is generic: it resolves whatever manifests it is given
 * without branching on application names. This table only supplies display
 * metadata for the two manifests the shell ships, so adding a third external
 * application never requires touching the registry's TypeScript — it simply
 * provides its own `octop-extension.json`.
 */
interface BuiltinManifestLabels {
  entryId: string;
  displayName: string;
  developerDisplayName: string;
  description: (version: string) => string;
  readyMessage: string;
  developerReadyMessage: string;
}

const BUILTIN_MANIFEST_LABELS: Readonly<Record<string, BuiltinManifestLabels>> = {
  "rea-video": {
    entryId: "managed-rea-video",
    displayName: "rea-video（受管组件）",
    developerDisplayName: "rea-video（开发源码）",
    description: (version) => `受管 rea-video MCP（${version}）`,
    readyMessage: "受管 rea-video MCP 已就绪",
    developerReadyMessage: "rea-video 开发源码已就绪（本地版本未报告）",
  },
  "capsule-cinema": {
    entryId: "managed-capsule-cinema",
    displayName: "capsule-cinema（受管组件）",
    developerDisplayName: "capsule-cinema（开发源码）",
    description: (version) => `受管 capsule-cinema MCP（${version}）`,
    readyMessage: "受管 capsule-cinema CLI 已就绪",
    developerReadyMessage: "capsule-cinema 开发源码已就绪（本地版本未报告）",
  },
};

/** Generic label lookup; a manifest without built-in data falls back to its id. */
function labelsFor(manifest: ManagedComponentManifest): BuiltinManifestLabels {
  return BUILTIN_MANIFEST_LABELS[manifest.id] ?? {
    entryId: `managed-${manifest.id}`,
    displayName: `${manifest.id}（受管组件）`,
    developerDisplayName: `${manifest.id}（开发源码）`,
    description: (version) => `受管 ${manifest.id}（${version}）`,
    readyMessage: `受管 ${manifest.id} 已就绪`,
    developerReadyMessage: `${manifest.id} 开发源码已就绪（本地版本未报告）`,
  };
}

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

    // Generic validation: any manifest with a known runtime kind resolves.
    // The shell no longer decides which application names are allowed — that
    // decision moved to the manifest data itself (AC-9 / AC-13).
    if (!manifest.runtime || !["python", "node", "executable"].includes(manifest.runtime.kind)) {
      return {
        id,
        state: "invalid",
        message: "受管组件清单的 runtime.kind 不受支持",
        entry: null,
        paths: null,
        validation: null,
        missingPaths: [],
        developerOverride: false,
      };
    }
    const labels = labelsFor(manifest);

    const override = this.developerOverrides[manifest.id as "rea-video" | "capsule-cinema"];
    if (override) {
      try {
        const paths = resolveDeveloperOverride(manifest, override, this.appDataDirectory);
        const entry: ExternalAppConfig = {
          id: labels.entryId,
          name: labels.developerDisplayName,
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
          id, state: "ready", message: labels.developerReadyMessage,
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
      id: labels.entryId,
      name: labels.displayName,
      // Both components are MCP servers. The studio's re-render is driven by
      // the `reassemble_workspace` tool, and the manager drops the tool name
      // for a CLI entry — registering the studio as a CLI made the managed
      // component unusable for the very feature it exists to serve.
      kind: "mcp",
      path: paths.componentDirectory,
      command,
      args: [paths.entryPath],
      cwd: paths.workingDirectoryPath,
      description: labels.description(manifest.version),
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
      message: labels.readyMessage,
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
