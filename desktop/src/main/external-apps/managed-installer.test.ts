import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ManagedComponentManifest } from "../../shared/ipc-contract";
import { ManagedComponentInstaller } from "./managed-installer";

function manifest(version: string): ManagedComponentManifest {
  return {
    id: "rea-video",
    version,
    repository: "zhuimeng2026-hub/rea-video",
    source: "https://github.com/zhuimeng2026-hub/rea-video",
    entry: "scripts/rea_video_mcp.py",
    runtime: { kind: "python", executable: "runtime/python/python.exe" },
    workingDirectory: ".",
    dataDirectory: "components-data/rea-video",
    cacheDirectory: "cache/rea-video",
  };
}

async function writeRuntime(root: string): Promise<void> {
  const runtime = join(root, "runtime", "python");
  await mkdir(runtime, { recursive: true });
  const runtimePath = join(runtime, "python.exe");
  await writeFile(runtimePath, "runtime\n", "utf8");
  if (process.platform !== "win32") await chmod(runtimePath, 0o755);
}

async function writeSource(root: string, valid: boolean): Promise<string> {
  const source = join(root, valid ? "source-valid" : "source-invalid");
  await mkdir(join(source, "scripts"), { recursive: true });
  if (valid) await writeFile(join(source, "scripts", "rea_video_mcp.py"), "# entry\n", "utf8");
  return source;
}

test("first inspection reports missing without an active version", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-installer-missing-"));
  try {
    const result = await new ManagedComponentInstaller(root).inspect(manifest("v1"));
    assert.equal(result.state, "missing");
    assert.equal(result.activeVersion, null);
    assert.ok(result.registration.missingPaths.length > 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("valid local files are staged, health-checked, and activated", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-installer-activate-"));
  try {
    await writeRuntime(root);
    const source = await writeSource(root, true);
    const installer = new ManagedComponentInstaller(root);
    const result = await installer.installFromDirectory(manifest("v1"), source);
    assert.equal(result.state, "active");
    assert.equal(result.activeVersion, "v1");
    assert.equal((await installer.inspect(manifest("v1"))).state, "active");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("failed upgrade leaves the previous active version intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-installer-preserve-"));
  try {
    await writeRuntime(root);
    const installer = new ManagedComponentInstaller(root);
    await installer.installFromDirectory(manifest("v1"), await writeSource(root, true));

    const failed = await installer.installFromDirectory(
      manifest("v2"),
      await writeSource(root, false),
    );
    assert.equal(failed.state, "missing");
    assert.equal(failed.activeVersion, "v1");
    assert.equal((await installer.inspect(manifest("v1"))).state, "active");
    assert.equal((await installer.inspect(manifest("v2"))).state, "missing");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rollback activates an existing healthy version", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-installer-rollback-"));
  try {
    await writeRuntime(root);
    const installer = new ManagedComponentInstaller(root);
    await installer.installFromDirectory(manifest("v1"), await writeSource(root, true));
    await installer.installFromDirectory(manifest("v2"), await writeSource(root, true));

    const result = await installer.rollback(manifest("v2"), "v1");
    assert.equal(result.state, "active");
    assert.equal(result.activeVersion, "v1");
    assert.equal((await installer.inspect(manifest("v1"))).state, "active");
    assert.equal((await installer.inspect(manifest("v2"))).state, "ready");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
