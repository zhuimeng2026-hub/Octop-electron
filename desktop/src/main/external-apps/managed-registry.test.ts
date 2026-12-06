import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 as win32Path } from "node:path";
import { test } from "node:test";

import { ExternalAppManager } from "./manager";
import {
  CAPSULE_CINEMA_COMPONENT_MANIFEST,
  isFullyQualifiedAbsolutePath,
  ManagedComponentRegistry,
  readManagedComponentDeveloperOverrides,
  REA_VIDEO_COMPONENT_MANIFEST,
} from "./managed-registry";
import { ExternalAppStore } from "./store";

async function makeManager(appDataDirectory: string, version: string) {
  const registry = new ManagedComponentRegistry(appDataDirectory, [
    { ...REA_VIDEO_COMPONENT_MANIFEST, version },
  ]);
  return new ExternalAppManager({
    store: new ExternalAppStore(join(appDataDirectory, "external-apps.json")),
    managedComponentRegistry: registry,
  });
}

test("manager returns a manifest-derived rea-video MCP entry and explicit missing state", async () => {
  const appDataDirectory = await mkdtemp(join(tmpdir(), "octop-managed-rea-"));
  const manager = await makeManager(appDataDirectory, "test-version");
  try {
    manager.save({
      id: "user-configured-app",
      name: "User configured app",
      kind: "cli",
      path: appDataDirectory,
      command: "manual-tool",
      args: [],
      enabled: true,
    });
    const result = manager.listManagedComponents();
    assert.equal(result.length, 1);
    assert.equal(result[0]?.id, "rea-video");
    assert.equal(result[0]?.state, "missing");
    assert.match(result[0]?.message ?? "", /尚未完整安装/);
    assert.deepEqual(result[0]?.missingPaths, [
      join(appDataDirectory, "components", "rea-video", "test-version"),
      join(appDataDirectory, "components", "rea-video", "test-version", "scripts", "rea_video_mcp.py"),
      join(appDataDirectory, "runtime", "python", "python.exe"),
    ]);
    assert.equal(result[0]?.entry?.kind, "mcp");
    assert.equal(result[0]?.entry?.command, join(appDataDirectory, "runtime", "python", "python.exe"));
    assert.equal(
      result[0]?.entry?.args[0],
      join(appDataDirectory, "components", "rea-video", "test-version", "scripts", "rea_video_mcp.py"),
    );
    assert.equal(result[0]?.entry?.path, join(appDataDirectory, "components", "rea-video", "test-version"));
    assert.ok(!result[0]?.entry?.path.match(/^[CD]:\\rea-video(?:\\|$)/i), "managed paths must not fall back to legacy drive roots");
    assert.deepEqual(
      manager.list().map(({ id }) => id),
      ["user-configured-app"],
      "managed entries do not replace or add to the user external-app store",
    );
  } finally {
    manager.dispose();
    await rm(appDataDirectory, { recursive: true, force: true });
  }
});

test("manager marks a manifest-derived rea-video MCP entry ready when files validate", async () => {
  const appDataDirectory = await mkdtemp(join(tmpdir(), "octop-managed-rea-ready-"));
  const manager = await makeManager(appDataDirectory, "test-version");
  try {
    const componentDirectory = join(appDataDirectory, "components", "rea-video", "test-version");
    const entryPath = join(componentDirectory, "scripts", "rea_video_mcp.py");
    const runtimePath = join(appDataDirectory, "runtime", "python", "python.exe");
    await mkdir(join(componentDirectory, "scripts"), { recursive: true });
    await mkdir(join(appDataDirectory, "runtime", "python"), { recursive: true });
    await writeFile(entryPath, "# MCP entry fixture\n", "utf8");
    await writeFile(runtimePath, "runtime fixture\n", "utf8");
    if (process.platform !== "win32") await chmod(runtimePath, 0o755);

    const result = manager.listManagedComponents()[0];
    assert.equal(result?.state, "ready");
    assert.equal(result?.validation?.ok, true);
    assert.equal(result?.entry?.kind, "mcp");
    assert.equal(result?.entry?.args[0], entryPath);
  } finally {
    manager.dispose();
    await rm(appDataDirectory, { recursive: true, force: true });
  }
});

test("registry reports an unregistered id without inventing a fallback path", () => {
  const registry = new ManagedComponentRegistry("C:\\Octop\\data");
  const result = registry.resolve("capsule-cinema");
  assert.equal(result.state, "unregistered");
  assert.match(result.message, /未注册/);
  assert.equal(result.entry, null);
  assert.equal(result.paths, null);

  const missingReaVideo = registry.resolve("rea-video");
  assert.equal(missingReaVideo.state, "unregistered");
  assert.match(missingReaVideo.message, /rea-video/);
  assert.equal(missingReaVideo.entry, null);
});

test("registry returns an invalid state for an unsafe manifest path", () => {
  const registry = new ManagedComponentRegistry(join(tmpdir(), "octop-managed-path-check"), [
    {
      ...REA_VIDEO_COMPONENT_MANIFEST,
      runtime: { kind: "python", executable: "../../outside/python.exe" },
    },
  ]);

  const result = registry.resolve("rea-video");
  assert.equal(result.state, "invalid");
  assert.match(result.message, /escapes its managed root/);
  assert.equal(result.entry, null);
  assert.equal(result.paths, null);
});

test("reports MCP startup failure for an installed but dead managed server", async () => {
  const appDataDirectory = await mkdtemp(join(tmpdir(), "octop-managed-rea-dead-"));
  const manager = await makeManager(appDataDirectory, "dead-version");
  try {
    const componentDirectory = join(appDataDirectory, "components", "rea-video", "dead-version");
    const entryPath = join(componentDirectory, "scripts", "rea_video_mcp.py");
    const runtimePath = join(appDataDirectory, "runtime", "python", "python.exe");
    await mkdir(join(componentDirectory, "scripts"), { recursive: true });
    await mkdir(join(appDataDirectory, "runtime", "python"), { recursive: true });
    await writeFile(entryPath, "process.exit(1);\\n", "utf8");
    await copyFile(process.execPath, runtimePath);
    if (process.platform !== "win32") await chmod(runtimePath, 0o755);

    await assert.rejects(
      () => manager.listTools("rea-video"),
      (error: unknown) => error instanceof Error && error.message.includes("MCP 服务启动失败"),
    );
  } finally {
    manager.dispose();
    await rm(appDataDirectory, { recursive: true, force: true });
  }
});

test("developer overrides resolve both checkouts independently, including Chinese and spaced paths", async () => {
  const appData = await mkdtemp(join(tmpdir(), "octop-managed-开发 数据-"));
  const reaRoot = join(appData, "rea 源码 中文");
  const capsuleRoot = join(appData, "capsule 源码 中文");
  const python = join(appData, "Python Runtime", process.platform === "win32" ? "python.exe" : "python");
  try {
    const componentFixtures: Array<[string, string]> = [
      [reaRoot, "scripts/rea_video_mcp.py"],
      [capsuleRoot, "scripts/mcp_server.py"],
    ];
    for (const [root, entry] of componentFixtures) {
      await mkdir(join(root, "scripts"), { recursive: true });
      await writeFile(join(root, entry), "# local entry\n", "utf8");
      const venvPython = join(root, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
      await mkdir(join(venvPython, ".."), { recursive: true });
      await writeFile(venvPython, "python fixture\n", "utf8");
      if (process.platform !== "win32") await chmod(venvPython, 0o755);
    }
    await mkdir(join(python, ".."), { recursive: true });
    await writeFile(python, "python fixture\n", "utf8");
    if (process.platform !== "win32") await chmod(python, 0o755);

    const overrides = readManagedComponentDeveloperOverrides({
      OCTOP_DEV_REA_VIDEO_DIR: reaRoot,
      OCTOP_DEV_CAPSULE_CINEMA_DIR: capsuleRoot,
      OCTOP_DEV_REA_VIDEO_PYTHON: python,
    }, false);
    const registry = new ManagedComponentRegistry(appData, [
      REA_VIDEO_COMPONENT_MANIFEST,
      CAPSULE_CINEMA_COMPONENT_MANIFEST,
    ], overrides);
    const rea = registry.resolve("rea-video");
    const capsule = registry.resolve("capsule-cinema");
    assert.equal(rea.state, "ready");
    assert.equal(capsule.state, "ready");
    assert.equal(rea.entry?.kind, "mcp");
    assert.equal(capsule.entry?.kind, "mcp");
    assert.equal(rea.entry?.path, reaRoot);
    assert.equal(rea.entry?.args[0], join(reaRoot, "scripts", "rea_video_mcp.py"));
    assert.equal(rea.entry?.command, python, "explicit interpreter override is used");
    assert.equal(capsule.entry?.path, capsuleRoot);
    assert.equal(capsule.entry?.command, join(capsuleRoot, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"));
    assert.equal(rea.paths?.dataDirectoryPath, join(appData, "components-data", "rea-video"));
    assert.equal(capsule.paths?.cacheDirectoryPath, join(appData, "cache", "capsule-cinema"));
    assert.equal(rea.developerOverride, true);
    assert.equal(registry.resolve("rea-video").paths?.manifest.version, REA_VIDEO_COMPONENT_MANIFEST.version);
    assert.match(rea.message, /本地版本未报告/);
    const statusManager = new ExternalAppManager({
      store: new ExternalAppStore(join(appData, "status-only-store.json")),
      managedComponentRegistry: registry,
    });
    assert.equal(statusManager.listManagedComponentInfo()[0]?.version, "local checkout");
    statusManager.dispose();
  } finally {
    await rm(appData, { recursive: true, force: true });
  }
});

test("packaged app ignores developer variables and optional interpreter requires a source root", () => {
  assert.deepEqual(readManagedComponentDeveloperOverrides({
    OCTOP_DEV_REA_VIDEO_DIR: "relative checkout",
    OCTOP_DEV_REA_VIDEO_PYTHON: "relative python",
  }, true), {});
  const appData = join(tmpdir(), "octop-dev-override-invalid");
  const registry = new ManagedComponentRegistry(appData, [REA_VIDEO_COMPONENT_MANIFEST], {
    "rea-video": { python: "/absolute/python" },
  });
  const result = registry.resolve("rea-video");
  assert.equal(result.state, "invalid");
  assert.match(result.message, /源码目录变量必须与 Python 变量一起配置/);
  assert.equal(result.entry, null);
});

test("Windows developer paths require a drive or UNC share root", () => {
  for (const path of ["\\foo", "/foo", "C:relative\\foo"]) {
    assert.equal(isFullyQualifiedAbsolutePath(path, win32Path), false, `${path} must be rejected`);
  }
  for (const path of [
    "C:\\work\\rea-video",
    "D:/work/capsule cinema",
    "\\\\server\\share\\rea-video",
    "\\\\?\\C:\\work\\python.exe",
    "\\\\?\\UNC\\server\\share\\python.exe",
  ]) {
    assert.equal(isFullyQualifiedAbsolutePath(path, win32Path), true, `${path} must be accepted`);
  }
});

test("missing developer source, fixed entry, and interpreter are reported without fallback", async () => {
  const appData = await mkdtemp(join(tmpdir(), "octop-managed-override-missing-"));
  const root = join(appData, "checkout with spaces");
  try {
    await mkdir(join(root, "scripts"), { recursive: true });
    const missingRoot = new ManagedComponentRegistry(appData, [REA_VIDEO_COMPONENT_MANIFEST], {
      "rea-video": { root: join(appData, "does not exist") },
    }).resolve("rea-video");
    assert.equal(missingRoot.state, "missing");
    assert.match(missingRoot.message, /开发源码配置不完整/);

    const missingEntry = new ManagedComponentRegistry(appData, [REA_VIDEO_COMPONENT_MANIFEST], {
      "rea-video": { root, python: process.execPath },
    }).resolve("rea-video");
    assert.equal(missingEntry.state, "missing");
    assert.ok(missingEntry.missingPaths.includes(join(root, "scripts", "rea_video_mcp.py")));

    await writeFile(join(root, "scripts", "rea_video_mcp.py"), "# entry\n", "utf8");
    const missingPython = new ManagedComponentRegistry(appData, [REA_VIDEO_COMPONENT_MANIFEST], {
      "rea-video": { root, python: join(appData, "missing python") },
    }).resolve("rea-video");
    assert.equal(missingPython.state, "missing");
    assert.ok(missingPython.missingPaths.includes(join(appData, "missing python")));
  } finally {
    await rm(appData, { recursive: true, force: true });
  }
});

test("invalid developer paths report diagnostics and manager never spawns them", async () => {
  const appData = await mkdtemp(join(tmpdir(), "octop-managed-override-invalid-"));
  const manager = new ExternalAppManager({
    store: new ExternalAppStore(join(appData, "external-apps.json")),
    managedComponentRegistry: new ManagedComponentRegistry(appData, [
      REA_VIDEO_COMPONENT_MANIFEST,
      CAPSULE_CINEMA_COMPONENT_MANIFEST,
    ], {
      "rea-video": { root: "relative checkout" },
      "capsule-cinema": { python: "/absolute/python" },
    }),
  });
  try {
    const result = await manager.invoke("managed-rea-video", { tool: "tools/list" });
    assert.equal(result.code, "INVALID_CONFIG");
    assert.match(result.message, /源码目录必须是完整的绝对路径/);
    const capsuleResult = await manager.invoke("managed-capsule-cinema");
    assert.equal(capsuleResult.code, "INVALID_CONFIG");
    assert.match(capsuleResult.message, /源码目录变量必须与 Python 变量一起配置/);
    await assert.rejects(
      () => manager.listTools("managed-rea-video"),
      (error: unknown) => error instanceof Error && /源码目录必须是完整的绝对路径/.test(error.message),
    );
  } finally {
    manager.dispose();
    await rm(appData, { recursive: true, force: true });
  }
});
