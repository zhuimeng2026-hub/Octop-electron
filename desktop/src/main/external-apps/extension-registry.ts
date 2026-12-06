import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { ExternalAppConfig, ExternalAppValidation } from "../../shared/ipc-contract";
import {
  type ExtensionManifest,
  isAllowedTransportUrl,
  parseExtensionManifest,
} from "./extension-manifest";
import { findOnPath, validateEntry } from "./validate";

/**
 * Generic extension registry.
 *
 * The registry only knows the manifest protocol: it is given a list of
 * manifests and resolves each one into a launchable config. There is no
 * application name, id, or command hard-coded here — registering a new
 * extension is a data change, not a code change to the shell.
 */

export type ExtensionRegistrationState = "ready" | "missing" | "invalid";

export interface ExtensionRegistration {
  /** Manifest id (also the public identity of the extension). */
  id: string;
  state: ExtensionRegistrationState;
  message: string;
  /** Launchable config generated from the manifest, kept even when missing. */
  entry: ExternalAppConfig | null;
  /** Validation of the generated entry, when files actually exist. */
  validation: ExternalAppValidation | null;
  /** Paths that were expected but not found on disk. */
  missingPaths: string[];
}

export interface ExtensionRegistryOptions {
  /** Application data directory, root of the `components/` and `runtime/` trees. */
  appDataDirectory: string;
  /** Directory that holds the manifest (its application root). */
  componentDirectory: string;
}

/** Convenience: derive the component directory from the managed layout. */
export function managedComponentDirectory(appDataDirectory: string, id: string): string {
  return join(appDataDirectory, "components", id);
}

/**
 * Resolve a manifest's transport into a launchable external-app config.
 *
 * - stdio: absolute command as-is; relative command against the app dir;
 *   bare name looked up in the app dir first, then on `PATH`.
 * - streamable_http: no local process, so a placeholder command keeps the
 *   existing config validator happy while the http client owns the transport.
 */
export function entryFromManifest(
  manifest: ExtensionManifest,
  options: ExtensionRegistryOptions,
): ExternalAppConfig {
  const cwd = resolve(options.componentDirectory, manifest.workingDirectory);
  if (manifest.transport.type === "stdio") {
    const command = resolveCommandFromManifest(
      manifest.transport.command,
      options.componentDirectory,
    );
    return {
      id: manifest.id,
      name: manifest.name.zh ?? manifest.name.en ?? manifest.id,
      kind: "mcp",
      path: options.componentDirectory,
      command,
      args: manifest.transport.args,
      cwd,
      description: manifest.description?.zh ?? manifest.description?.en ?? null,
      enabled: true,
    };
  }
  // The remote transport is driven by mcp-http-client; the config shape still
  // needs a path/command for the existing list/validate plumbing. No path is
  // checked for an http entry, so a stable placeholder is enough.
  return {
    id: manifest.id,
    name: manifest.name.zh ?? manifest.name.en ?? manifest.id,
    kind: "mcp",
    path: options.componentDirectory,
    command: "streamable_http",
    args: [],
    cwd,
    description: manifest.description?.zh ?? manifest.description?.en ?? null,
    enabled: true,
    transport: "streamable_http",
    remoteUrl: manifest.transport.url,
    remoteHeaders: manifest.transport.headers,
  };
}

/** Apply the documented stdio command resolution rules. */
function resolveCommandFromManifest(command: string, appDir: string): string {
  const trimmed = command.trim();
  if (isAbsolute(trimmed)) return trimmed;
  const local = join(appDir, trimmed);
  if (existsSync(local)) return local;
  return findOnPath(trimmed) ?? local;
}

/** Absolute paths the shell expects to exist for a registered extension. */
function requiredPaths(
  manifest: ExtensionManifest,
  options: ExtensionRegistryOptions,
): string[] {
  const paths = [options.componentDirectory];
  if (manifest.transport.type === "stdio") {
    const command = entryFromManifest(manifest, options).command;
    if (isAbsolute(command) && !command.includes("\0")) {
      paths.push(command);
      // A relative/bare command without a local file is resolved on PATH;
      // PATH executables are outside the component and not "missing" here.
    }
  }
  return [...new Set(paths)];
}

/** Register a batch of parsed manifests. Invalid input is reported, never thrown. */
export function registerManifests(
  inputs: readonly ExtensionManifest[],
  options: ExtensionRegistryOptions,
): ExtensionRegistration[] {
  return inputs.map((manifest) => registerManifest(manifest, options));
}

/**
 * Register one manifest by parsing it first.
 *
 * This overload lets callers feed raw JSON straight from a discovered file;
 * a bad schemaVersion or transport yields an `invalid` registration rather
 * than an exception that would abort discovery of every other extension.
 */
export function registerManifest(
  input: unknown,
  options: ExtensionRegistryOptions,
): ExtensionRegistration {
  const parsed = parseExtensionManifest(input);
  if (!parsed.ok) {
    return {
      id: "",
      state: "invalid",
      message: parsed.message,
      entry: null,
      validation: null,
      missingPaths: [],
    };
  }
  const manifest = parsed.manifest;
  const entry = entryFromManifest(manifest, options);

  if (manifest.transport.type === "streamable_http" && !isAllowedTransportUrl(manifest.transport.url)) {
    return {
      id: manifest.id,
      state: "invalid",
      message: "不安全的 MCP 地址（只允许 https 或本机 http）",
      entry,
      validation: null,
      missingPaths: [],
    };
  }

  const missing = requiredPaths(manifest, options).filter((p) => !existsSync(p));
  if (missing.length > 0) {
    return {
      id: manifest.id,
      state: "missing",
      message: `扩展尚未完整安装，缺少：${missing.join(", ")}`,
      entry,
      validation: null,
      missingPaths: missing,
    };
  }

  // Remote entries have no local command to validate; skip the stdio validator.
  const validation = manifest.transport.type === "streamable_http"
    ? { id: entry.id, ok: true, code: "" as const, message: "远程 MCP 配置有效", resolvedPath: entry.path, ready: true }
    : validateEntry(entry);
  if (!validation.ok) {
    return {
      id: manifest.id,
      state: "invalid",
      message: validation.message,
      entry,
      validation,
      missingPaths: [],
    };
  }

  return {
    id: manifest.id,
    state: "ready",
    message: "扩展已就绪",
    entry,
    validation,
    missingPaths: [],
  };
}

/** A ready made stdio manifest, for provider tests without disk I/O. */
export function stdioManifest(
  id: string,
  command: string,
  args: string[] = [],
): ExtensionManifest {
  return {
    schemaVersion: 1,
    id,
    name: { en: id },
    kind: "mcp",
    transport: { type: "stdio", command, args },
    workingDirectory: ".",
    capabilities: { tools: true, resources: false, prompts: false },
  };
}

