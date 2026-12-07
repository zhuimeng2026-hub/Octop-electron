import assert from "node:assert/strict";
import * as nodePath from "node:path";
import { test } from "node:test";

import type { ManagedComponentManifest } from "../../shared/ipc-contract";
import { resolveManagedComponentPaths } from "./managed-components";

const win = nodePath.win32;
const dataRoot = "C:\\Octop\\data";

function manifest(
  overrides: Partial<ManagedComponentManifest> = {},
): ManagedComponentManifest {
  return {
    id: "rea-video",
    version: "1.2.3",
    repository: "zhuimeng2026-hub/rea-video",
    source: "7a623e92cae35b21879423d14092c95eba006317",
    entry: "scripts/rea_video_mcp.py",
    runtime: { kind: "python", executable: "runtime/python/python.exe" },
    workingDirectory: ".",
    dataDirectory: "components-data/rea-video",
    cacheDirectory: "cache/rea-video",
    ...overrides,
  };
}

function withoutField(field: keyof ManagedComponentManifest): ManagedComponentManifest {
  const value: Record<string, unknown> = { ...manifest() };
  delete value[field];
  return value as unknown as ManagedComponentManifest;
}

test("resolves a pinned version and all paths below the Windows app data root", () => {
  const resolved = resolveManagedComponentPaths(manifest(), dataRoot, win);
  assert.ok(resolved);
  assert.equal(
    resolved.componentDirectory,
    "C:\\Octop\\data\\components\\rea-video\\1.2.3",
  );
  assert.equal(
    resolved.entryPath,
    "C:\\Octop\\data\\components\\rea-video\\1.2.3\\scripts\\rea_video_mcp.py",
  );
  assert.equal(
    resolved.runtimePath,
    "C:\\Octop\\data\\runtime\\python\\python.exe",
  );
  assert.equal(
    resolved.workingDirectoryPath,
    "C:\\Octop\\data\\components\\rea-video\\1.2.3",
  );
  assert.equal(
    resolved.dataDirectoryPath,
    "C:\\Octop\\data\\components-data\\rea-video",
  );
  assert.equal(
    resolved.cacheDirectoryPath,
    "C:\\Octop\\data\\cache\\rea-video",
  );
});

test("returns null when the component is missing from the injected manifest", () => {
  assert.equal(resolveManagedComponentPaths(null, dataRoot, win), null);
  assert.equal(resolveManagedComponentPaths(undefined, dataRoot, win), null);
});

test("rejects an empty root and missing or empty manifest fields", () => {
  for (const field of [
    "id",
    "version",
    "repository",
    "source",
    "entry",
    "runtime",
    "workingDirectory",
    "dataDirectory",
    "cacheDirectory",
  ] as const) {
    assert.throws(
      () => resolveManagedComponentPaths(withoutField(field), dataRoot, win),
      /empty|unsupported|required/,
      `missing ${field} is rejected`,
    );
  }
  assert.throws(
    () => resolveManagedComponentPaths(
      manifest({ runtime: { kind: "python" } as ManagedComponentManifest["runtime"] }),
      dataRoot,
      win,
    ),
    /runtime executable is empty/,
  );
  assert.throws(() => resolveManagedComponentPaths(manifest(), "  ", win), /empty/);
  assert.throws(() => resolveManagedComponentPaths(manifest(), "relative\\data", win), /absolute/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ id: "" }), dataRoot, win), /component id is empty/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ version: "" }), dataRoot, win), /component version is empty/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ repository: "" }), dataRoot, win), /repository is empty/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ source: "" }), dataRoot, win), /source is empty/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ entry: "" }), dataRoot, win), /entry is empty/);
  assert.throws(
    () => resolveManagedComponentPaths(manifest({ runtime: { kind: "python", executable: "" } }), dataRoot, win),
    /runtime executable is empty/,
  );
  assert.throws(() => resolveManagedComponentPaths(manifest({ workingDirectory: "" }), dataRoot, win), /working directory is empty/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ dataDirectory: "" }), dataRoot, win), /data directory is empty/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ cacheDirectory: "" }), dataRoot, win), /cache directory is empty/);
});

test("rejects traversal in component, runtime, data, and cache paths", () => {
  assert.throws(() => resolveManagedComponentPaths(manifest({ entry: "..\\..\\outside.py" }), dataRoot, win), /escapes/);
  assert.throws(
    () => resolveManagedComponentPaths(manifest({ runtime: { kind: "python", executable: "..\\..\\outside.exe" } }), dataRoot, win),
    /escapes/,
  );
  assert.throws(() => resolveManagedComponentPaths(manifest({ dataDirectory: "..\\outside" }), dataRoot, win), /escapes/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ cacheDirectory: "..\\outside" }), dataRoot, win), /escapes/);
  assert.throws(() => resolveManagedComponentPaths(manifest({ workingDirectory: "..\\outside" }), dataRoot, win), /escapes/);
});

test("rejects an absolute entry path", () => {
  assert.throws(
    () => resolveManagedComponentPaths(manifest({ entry: "C:\\external\\server.py" }), dataRoot, win),
    /must be relative/,
  );
});

test("accepts only the declared runtime kinds", () => {
  for (const kind of ["python", "node", "executable"] as const) {
    assert.ok(resolveManagedComponentPaths(
      manifest({ runtime: { kind, executable: "runtime/bin/runner.exe" } }),
      dataRoot,
      win,
    ));
  }
  const invalidRuntime = { kind: "shell", executable: "runtime/shell.exe" };
  assert.throws(
    () => resolveManagedComponentPaths(
      manifest({ runtime: invalidRuntime as unknown as ManagedComponentManifest["runtime"] }),
      dataRoot,
      win,
    ),
    /runtime kind is unsupported/,
  );
  assert.throws(
    () => resolveManagedComponentPaths(
      manifest({ runtime: { executable: "runtime/bin/runner.exe" } as ManagedComponentManifest["runtime"] }),
      dataRoot,
      win,
    ),
    /runtime kind is unsupported/,
  );
  assert.throws(
    () => resolveManagedComponentPaths(
      manifest({ runtime: undefined } as unknown as ManagedComponentManifest),
      dataRoot,
      win,
    ),
    /runtime is required/,
  );
});
