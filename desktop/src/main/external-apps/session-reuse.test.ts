import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ExternalAppManager, type ExternalAppManagerOptions } from "./manager";
import { ExternalAppStore } from "./store";

/**
 * A minimal MCP server over stdio.
 *
 * It answers `initialize`, `tools/list` and `tools/call`, and records every
 * start in a counter file so a test can tell how often the server was
 * launched. It is a Node script because `process.execPath` is the Node
 * binary — no extra runtime is needed on the test machine.
 */
const SERVER = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

try {
  appendFileSync(process.argv[2], "start\\n");
} catch {
  // The counter is a test aid, not a requirement.
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  const id = msg.id;
  const method = msg.method;
  let result;
  if (method === "initialize") {
    result = {
      protocolVersion: "2025-06-18",
      capabilities: {},
      serverInfo: { name: "fixture", version: "1" },
    };
  } else if (method === "tools/list") {
    result = { tools: [{ name: "ping", inputSchema: {} }] };
  } else if (method === "tools/call") {
    result = {
      isError: false,
      content: [{ type: "text", text: "pong" }],
      structuredContent: { ok: true, op: "ping", data: { pong: true } },
    };
  } else {
    return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`;

/** A manager wired to the fixture server, plus its counter file. */
async function makeManager(options: Pick<ExternalAppManagerOptions, "envForEntry"> = {}): Promise<{
  manager: ExternalAppManager;
  dir: string;
  counter: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), "octop-mcp-session-"));
  const serverPath = join(dir, "server.mjs");
  await writeFile(serverPath, SERVER, "utf8");
  const counter = join(dir, "starts.txt");
  const manager = new ExternalAppManager({
    store: new ExternalAppStore(join(dir, "external-apps.json")),
    ...options,
  });
  await manager.save({
    id: "ext_mcp",
    name: "Fixture MCP",
    kind: "mcp",
    path: dir,
    command: process.execPath,
    args: [serverPath, counter],
    cwd: dir,
    description: null,
    enabled: true,
  });
  return { manager, dir, counter };
}

/** How often the fixture server was started. */
async function startCount(counter: string): Promise<number> {
  try {
    const raw = await readFile(counter, "utf8");
    return raw.split("\n").filter((line) => line.trim() === "start").length;
  } catch {
    return 0;
  }
}

/**
 * Remove the fixture directory.
 *
 * `dispose()` kills the server process, but the kill is asynchronous: on
 * Windows the child keeps the fixture directory as its working directory for
 * a moment after the signal, and removing the directory then fails with
 * EBUSY. Retry until the child has actually let go.
 */
async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "ENOTEMPTY") throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  await rm(dir, { recursive: true, force: true });
}

test("an MCP session is reused across calls instead of restarting the server", async () => {
  const { manager, dir, counter } = await makeManager();
  try {
    const first = await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(first.ok, true);
    assert.equal(await startCount(counter), 1);

    // A second call must reuse the running server, not spawn a new one.
    const second = await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(second.ok, true);
    assert.equal(await startCount(counter), 1);

    // And a third one, to be sure the session really survives.
    const third = await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(third.ok, true);
    assert.equal(await startCount(counter), 1);
  } finally {
    manager.dispose();
    await removeDir(dir);
  }
});

test("listing the tools reuses the same session", async () => {
  const { manager, dir, counter } = await makeManager();
  try {
    await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(await startCount(counter), 1);

    const tools = await manager.listTools("ext_mcp");
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, "ping");
    // The session must survive the tool listing.
    assert.equal(await startCount(counter), 1);
  } finally {
    manager.dispose();
    await removeDir(dir);
  }
});

test("dispose closes the session so no server process outlives the shell", async () => {
  const { manager, dir, counter } = await makeManager();
  try {
    await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(await startCount(counter), 1);

    manager.dispose();

    // A call after dispose starts a fresh server rather than using the
    // closed one.
    const after = await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(after.ok, true);
    assert.equal(await startCount(counter), 2);
  } finally {
    manager.dispose();
    await removeDir(dir);
  }
});

test("closing one entry's session makes the next call start the server again", async () => {
  const { manager, dir, counter } = await makeManager();
  try {
    await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(await startCount(counter), 1);

    // An upgrade replaces the code on disk, but the cached server keeps
    // answering from the build its process loaded. Dropping the session is
    // what makes the next call read the new component.
    assert.equal(manager.closeSession("ext_mcp"), true);
    const after = await manager.invoke("ext_mcp", { tool: "ping", payload: {} });
    assert.equal(after.ok, true);
    assert.equal(await startCount(counter), 2);

    // Closing an entry that has no session is a no-op, not an error.
    manager.closeSession("ext_mcp");
    assert.equal(manager.closeSession("ext_unknown"), false);
  } finally {
    manager.dispose();
    await removeDir(dir);
  }
});

test("a no-budget call cannot reuse a session opened with a paid task budget", async () => {
  const seenBudgets: Array<unknown> = [];
  const { manager, dir, counter } = await makeManager({
    envForEntry: async (_entry, _token, taskBudget) => {
      seenBudgets.push(taskBudget ?? null);
      return taskBudget ? { OCTOP_LLM_RELAY_TOKEN: "task-scoped" } : undefined;
    },
  });
  try {
    const first = await manager.invoke("ext_mcp", {
      token: "jwt-a",
      taskBudget: { taskId: "task-a", maxCredits: "5", confirmed: true },
      tool: "ping",
      payload: {},
    });
    assert.equal(first.ok, true);
    assert.equal(await startCount(counter), 1);

    const free = await manager.invoke("ext_mcp", { token: "jwt-a", tool: "ping", payload: {} });
    assert.equal(free.ok, true);
    assert.equal(await startCount(counter), 2);
    assert.equal(seenBudgets.length, 2);
    assert.equal((seenBudgets[0] as { taskId: string }).taskId, "task-a");
    assert.equal(seenBudgets[1], null);
  } finally {
    manager.dispose();
    await removeDir(dir);
  }
});

test("the same user and task budget can reuse its session", async () => {
  const { manager, dir, counter } = await makeManager();
  const budget = { taskId: "task-same", maxCredits: "5", confirmed: true as const };
  try {
    const first = await manager.invoke("ext_mcp", { token: "jwt-a", taskBudget: budget, tool: "ping", payload: {} });
    const second = await manager.invoke("ext_mcp", { token: "jwt-a", taskBudget: budget, tool: "ping", payload: {} });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(await startCount(counter), 1);
  } finally {
    manager.dispose();
    await removeDir(dir);
  }
});
