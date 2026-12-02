import * as nodePath from "node:path";
import type {
  ManagedComponentManifest,
  ResolvedManagedComponent,
} from "../../shared/ipc-contract";

type PathApi = Pick<typeof nodePath, "sep" | "resolve" | "join" | "relative" | "isAbsolute">;

const COMPONENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Resolve a manifest entry without touching the filesystem.
 *
 * Every generated path stays below the supplied Octop application data root.
 * Component code is versioned under components/<id>/<version>; shared
 * runtimes, writable data and caches are also expressed relative to that root.
 */
export function resolveManagedComponentPaths(
  manifest: ManagedComponentManifest | null | undefined,
  appDataDirectory: string,
  pathApi: PathApi = nodePath,
): ResolvedManagedComponent | null {
  if (manifest == null) return null;
  const rootInput = appDataDirectory.trim();
  if (!rootInput) throw new Error("Octop application data directory is empty");
  if (!pathApi.isAbsolute(rootInput)) {
    throw new Error("Octop application data directory must be absolute");
  }

  const root = pathApi.resolve(rootInput);
  const runtime = manifest.runtime;
  if (!runtime || typeof runtime !== "object") {
    throw new Error("runtime is required");
  }
  if (!["python", "node", "executable"].includes(runtime.kind)) {
    throw new Error("runtime kind is unsupported");
  }
  const runtimeExecutable = requireText(runtime.executable, "runtime executable");
  const id = requireSegment(manifest.id, "component id");
  const version = requireSegment(manifest.version, "component version");
  requireText(manifest.repository, "repository");
  requireText(manifest.source, "source");

  const componentDirectory = resolveWithin(
    pathApi,
    root,
    pathApi.join("components", id, version),
    "component directory",
  );
  const entryPath = resolveWithin(
    pathApi,
    componentDirectory,
    manifest.entry,
    "entry",
  );
  const runtimePath = resolveWithin(
    pathApi,
    root,
    runtimeExecutable,
    "runtime executable",
  );
  const workingDirectoryPath = resolveWithin(
    pathApi,
    componentDirectory,
    manifest.workingDirectory,
    "working directory",
    true,
  );
  const dataDirectoryPath = resolveWithin(
    pathApi,
    root,
    manifest.dataDirectory,
    "data directory",
  );
  const cacheDirectoryPath = resolveWithin(
    pathApi,
    root,
    manifest.cacheDirectory,
    "cache directory",
  );

  return {
    manifest,
    componentDirectory,
    entryPath,
    runtimePath,
    workingDirectoryPath,
    dataDirectoryPath,
    cacheDirectoryPath,
  };
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} is empty`);
  }
  return value.trim();
}

function requireSegment(value: unknown, label: string): string {
  const segment = requireText(value, label);
  if (!COMPONENT_ID.test(segment) || segment === "." || segment === "..") {
    throw new Error(`${label} must be a single safe path segment`);
  }
  return segment;
}

function resolveWithin(
  pathApi: PathApi,
  base: string,
  relativeInput: string,
  label: string,
  allowCurrentDirectory = false,
): string {
  const relative = requireText(relativeInput, label);
  if (pathApi.isAbsolute(relative)) {
    throw new Error(`${label} must be relative to the application data directory`);
  }
  if (!allowCurrentDirectory && (relative === "." || relative === "..")) {
    throw new Error(`${label} must name a path below its root`);
  }

  const resolved = pathApi.resolve(base, relative);
  const fromBase = pathApi.relative(base, resolved);
  if (
    fromBase === ".." ||
    fromBase.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(fromBase)
  ) {
    throw new Error(`${label} escapes its managed root`);
  }
  return resolved;
}
