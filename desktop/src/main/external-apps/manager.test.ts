import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ExternalAppManager } from "./manager";
import { ExternalAppStore } from "./store";

/** A manager backed by a throwaway store. */
async function makeManager(): Promise<{
  manager: ExternalAppManager;
  dir: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-manager-"));
  const manager = new ExternalAppManager({
    store: new ExternalAppStore(join(dir, "external-apps.json")),
  });
  return { manager, dir };
}

/**
 * Write a runnable script and return its path.
 *
 * Windows only executes known extensions, so the fixture differs per
 * platform: a `.cmd` there, a POSIX shell script elsewhere.
 */
async function writeScript(
  dir: string,
  body: string,
): Promise<{ path: string; command: string }> {
  if (process.platform === "win32") {
    const script = join(dir, "run.cmd");
    await writeFile(script, `@echo off\r\n${body}\r\n`, "utf8");
    return { path: script, command: script };
  }
  const script = join(dir, "run.sh");
  await writeFile(script, `#!/bin/sh\n${body}\n`, "utf8");
  await chmod(script, 0o755);
  return { path: script, command: script };
}

test("list returns entries with their validation state", async () => {
  const { manager, dir } = await makeManager();
  try {
    await manager.save({
      id: "ext_1",
      name: "Broken",
      kind: "cli",
      path: "/definitely/not/here",
      command: "run.sh",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });

    const entries = manager.list();
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.validation.ok, false);
    assert.equal(entries[0]?.validation.code, "NOT_FOUND");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("invoking an unknown entry reports UNKNOWN_APP", async () => {
  const { manager, dir } = await makeManager();
  try {
    const result = await manager.invoke("nope");
    assert.equal(result.ok, false);
    assert.equal(result.code, "UNKNOWN_APP");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("invoking an entry with a broken path is refused before spawning", async () => {
  const { manager, dir } = await makeManager();
  try {
    await manager.save({
      id: "ext_1",
      name: "Broken",
      kind: "cli",
      path: "/definitely/not/here",
      command: "run.sh",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });

    const result = await manager.invoke("ext_1");
    assert.equal(result.ok, false);
    assert.equal(result.code, "NOT_FOUND");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a CLI entry runs and its output is captured", async () => {
  const { manager, dir } = await makeManager();
  try {
    const appDir = join(dir, "app");
    await mkdir(appDir);
    const script = await writeScript(appDir, "echo hello-from-cli");

    await manager.save({
      id: "ext_1",
      name: "CLI app",
      kind: "cli",
      path: appDir,
      command: script.command,
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });

    const result = await manager.invoke("ext_1");
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout ?? "", /hello-from-cli/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing CLI entry reports the exit code", async () => {
  const { manager, dir } = await makeManager();
  try {
    const appDir = join(dir, "app");
    await mkdir(appDir);
    const script = await writeScript(appDir, "echo oops 1>&2\nexit 3");

    await manager.save({
      id: "ext_1",
      name: "CLI app",
      kind: "cli",
      path: appDir,
      command: script.command,
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });

    const result = await manager.invoke("ext_1");
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 3);
    assert.match(result.stderr ?? "", /oops/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("listing tools on a CLI entry is refused", async () => {
  const { manager, dir } = await makeManager();
  try {
    await manager.save({
      id: "ext_1",
      name: "CLI app",
      kind: "cli",
      path: dir,
      command: "run.sh",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });

    await assert.rejects(
      () => manager.listTools("ext_1"),
      /不是 MCP 类型|not an MCP/i,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("remove drops the entry from the list", async () => {
  const { manager, dir } = await makeManager();
  try {
    await manager.save({
      id: "ext_1",
      name: "App",
      kind: "cli",
      path: dir,
      command: "run.sh",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });
    const remaining = manager.remove("ext_1");
    assert.equal(remaining.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the manager logs what it does", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-manager-"));
  try {
    const lines: string[] = [];
    const manager = new ExternalAppManager({
      store: new ExternalAppStore(join(dir, "external-apps.json")),
      logger: {
        info: (line) => lines.push(line),
        warn: (line) => lines.push(line),
        error: (line) => lines.push(line),
      },
    });

    await manager.save({
      id: "ext_1",
      name: "App",
      kind: "cli",
      path: dir,
      command: "run.sh",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });
    await manager.invoke("ext_1");

    assert.ok(lines.some((line) => line.includes("[external-apps] saved")));
    assert.ok(lines.some((line) => line.includes("[external-apps] invoke")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
