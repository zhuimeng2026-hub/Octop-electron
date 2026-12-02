import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ExternalAppManager } from "./manager";
import { ExternalAppStore } from "./store";

/**
 * Write a runnable script that prints one environment variable.
 *
 * Windows only executes known extensions, so the fixture differs per
 * platform: a `.cmd` there, a POSIX shell script elsewhere.
 */
async function writeEchoScript(
  dir: string,
  variable: string,
): Promise<{ path: string; command: string }> {
  if (process.platform === "win32") {
    const script = join(dir, "echo.cmd");
    await writeFile(script, `@echo off\r\necho %${variable}%\r\n`, "utf8");
    return { path: script, command: script };
  }
  const script = join(dir, "echo.sh");
  await writeFile(script, `#!/bin/sh\necho "$!{variable}"\n`, "utf8");
  await chmod(script, 0o755);
  return { path: script, command: script };
}

test("the caller's token reaches the environment resolver", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-env-"));
  const seen: Array<{ id: string; token: string }> = [];
  const manager = new ExternalAppManager({
    store: new ExternalAppStore(join(dir, "external-apps.json")),
    envForEntry: async (entry, token) => {
      seen.push({ id: entry.id, token });
      return { CREW_MODEL_NAME: "gpt-4o" };
    },
  });
  try {
    const script = await writeEchoScript(dir, "CREW_MODEL_NAME");
    manager.save({
      id: "studio",
      name: "Capsule Cinema",
      kind: "cli",
      path: dir,
      command: script.command,
      args: [],
      enabled: true,
    });

    const result = await manager.invoke("studio", { token: "tok-abc" });
    assert.equal(result.ok, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.id, "studio");
    assert.equal(seen[0]?.token, "tok-abc");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing resolver does not stop the tool from running", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-env-"));
  const manager = new ExternalAppManager({
    store: new ExternalAppStore(join(dir, "external-apps.json")),
    envForEntry: async () => {
      throw new Error("server unreachable");
    },
  });
  try {
    const script = await writeEchoScript(dir, "PATH");
    manager.save({
      id: "studio",
      name: "Capsule Cinema",
      kind: "cli",
      path: dir,
      command: script.command,
      args: [],
      enabled: true,
    });

    // The tool still runs; it just has no injected configuration.
    const result = await manager.invoke("studio", { token: "tok-abc" });
    assert.equal(result.ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
