import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PendingCallStore } from "./pending-store";

function tuple(callId: string, userId: string | null, extra: Record<string, unknown> = {}) {
  return {
    userId,
    appId: "octop_electron",
    taskId: "task-1",
    callId,
    startedAt: 1_000,
    lastStatus: "submitted",
    ...extra,
  };
}

test("pending tuples are filtered by verified owner and unknown owners stay hidden", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-pending-owner-"));
  try {
    const store = new PendingCallStore({ filePath: join(dir, "pending.json"), clock: () => 2_000 });
    await store.record(tuple("call-a", "user-a"));
    await store.record(tuple("call-b", "user-b"));
    await store.record(tuple("call-unknown", null));

    assert.deepEqual(store.listFor("user-a").map((item) => item.callId), ["call-a"]);
    assert.deepEqual(store.listFor("user-b").map((item) => item.callId), ["call-b"]);
    assert.deepEqual(store.listFor(null), []);
    assert.equal(store.getFor("call-a", "user-b"), null);
    assert.equal(store.getFor("call-unknown", null), null);

    // Foreign owner filters cannot update or delete another account's tuple.
    await store.updateStatus("call-a", "settled", { userId: "user-b" });
    await store.remove("call-a", { userId: "user-b" });
    assert.equal(store.get("call-a")?.lastStatus, "submitted");

    const raw = await readFile(join(dir, "pending.json"), "utf8");
    assert.equal(raw.includes("prompt"), false);
    assert.equal(raw.includes("jwt"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a recorded tuple survives a reload and round-trips without secrets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-pending-reload-"));
  try {
    const path = join(dir, "pending.json");
    const first = new PendingCallStore({ filePath: path, clock: () => 2_000 });
    await first.record(tuple("call-a", "user-a", { lastStatus: "pending" }));
    const second = new PendingCallStore({ filePath: path, clock: () => 2_000 });
    await second.load();
    const items = second.listFor("user-a");
    assert.equal(items.length, 1);
    assert.deepEqual(items[0], {
      userId: "user-a",
      appId: "octop_electron",
      taskId: "task-1",
      callId: "call-a",
      startedAt: 1_000,
      lastStatus: "pending",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed durable write rejects and leaves memory and disk unchanged (V-R3)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-pending-fail-"));
  try {
    const path = join(dir, "pending.json");
    const store = new PendingCallStore({ filePath: path, clock: () => 2_000 });
    await store.load();
    // Make the final rename fail: the registry path is now a directory.
    await mkdir(path, { recursive: true });
    await assert.rejects(() => store.record(tuple("call-a", "user-a")));
    assert.deepEqual(store.listFor("user-a"), []);
    const leftovers = (await readdir(dir)).filter((name) => name.includes(".tmp-"));
    assert.deepEqual(leftovers, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a corrupt registry is quarantined instead of silently overwritten", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-pending-corrupt-"));
  try {
    const path = join(dir, "pending.json");
    await writeFile(path, "{not json", "utf8");
    const messages: string[] = [];
    const store = new PendingCallStore({
      filePath: path,
      clock: () => 5_000,
      onError: (message) => messages.push(message),
    });
    await store.load();
    assert.deepEqual(store.list(), []);
    assert.ok(messages.some((message) => message.includes("corrupt")));
    const files = await readdir(dir);
    assert.ok(files.some((name) => name.startsWith("pending.json.corrupt-")));
    await store.record(tuple("call-a", "user-a"));
    assert.deepEqual(store.listFor("user-a").map((item) => item.callId), ["call-a"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
