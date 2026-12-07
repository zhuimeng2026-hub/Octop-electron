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

// ── E7: connection diagnostics ─────────────────────────────────────────────

/** Fixture: answers tools/list, or fails with an actionable stderr tail. */
function serverBody(mode: "ok" | "fail"): string {
  const initialize = mode === "ok"
    ? `const result = { protocolVersion: "2025-06-18", capabilities: {} };`
    : `process.stderr.write("BOOT ERROR: missing config section [renderer]\\n");\n    process.exit(2);`;
  return `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try { msg = JSON.parse(text); } catch { return; }
  if (msg.method === "initialize") {
    ${initialize}
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id,
      result: { tools: [{ name: "ping", inputSchema: {} }, { name: "render", inputSchema: {} }] } }) + "\\n");
  }
});
`;
}

async function makeDiagnosisManager(mode: "ok" | "fail") {
  const dir = await mkdtemp(join(tmpdir(), "octop-diagnose-"));
  const server = join(dir, "server.mjs");
  await writeFile(server, serverBody(mode), "utf8");
  const manager = new ExternalAppManager({
    store: new ExternalAppStore(join(dir, "external-apps.json")),
  });
  await manager.save({
    id: "ext_mcp",
    name: "Fixture",
    kind: "mcp",
    path: dir,
    command: process.execPath,
    args: [server],
    cwd: dir,
    enabled: true,
  });
  return { manager, dir };
}

async function cleanupDiagnosisDir(dir: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

test("diagnose reports tool count and names after a successful handshake", async () => {
  const { manager, dir } = await makeDiagnosisManager("ok");
  try {
    const report = await manager.diagnose("ext_mcp");
    assert.equal(report.ok, true);
    const names = report.checks.map((c) => c.name);
    assert.deepEqual(names, ["条目存在", "路径存在", "命令可执行", "握手", "工具数量", "工具清单", "能力一致"]);
    const count = report.checks.find((c) => c.name === "工具数量");
    assert.match(count?.detail ?? "", /2 个工具/);
    assert.deepEqual(report.tools, ["ping", "render"]);
  } finally {
    manager.dispose();
    await cleanupDiagnosisDir(dir);
  }
});

test("diagnose carries the stderr tail on handshake failure", async () => {
  const { manager, dir } = await makeDiagnosisManager("fail");
  try {
    const report = await manager.diagnose("ext_mcp");
    assert.equal(report.ok, false);
    const handshake = report.checks.find((c) => c.name === "握手");
    assert.equal(handshake?.ok, false);
    assert.match(handshake?.detail ?? "", /BOOT ERROR/);
  } finally {
    manager.dispose();
    await cleanupDiagnosisDir(dir);
  }
});

test("diagnose of an unknown entry is a structured failure", async () => {
  const { manager, dir } = await makeDiagnosisManager("ok");
  try {
    const report = await manager.diagnose("nope");
    assert.equal(report.ok, false);
    assert.equal(report.checks.length, 1);
    assert.equal(report.checks[0]?.ok, false);
  } finally {
    manager.dispose();
    await cleanupDiagnosisDir(dir);
  }
});
