import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ExternalAppManager } from "./manager";
import { ManagedComponentRegistry, REA_VIDEO_COMPONENT_MANIFEST } from "./managed-registry";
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
