import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { IPC_CHANNELS } from "../../shared/ipc-contract";
import { registerLibraryBridgeIpc, type LibraryIpcMain } from "./bridge-ipc";
import { LibraryError } from "./library-types";
import type { LibraryBridgeDeps } from "./bridge";

interface Recorder extends LibraryIpcMain {
  handleListeners: Map<string, (...args: unknown[]) => unknown>;
}

function recorder(): Recorder {
  const handleListeners = new Map<string, (...args: unknown[]) => unknown>();
  return {
    handleListeners,
    handle(channel, listener) {
      handleListeners.set(channel, listener);
    },
  };
}

/** A bridge whose owner resolves to a fixed id and whose store lives in a temp dir. */
async function makeDeps(
  overrides: Partial<LibraryBridgeDeps> = {},
): Promise<{ deps: LibraryBridgeDeps; root: string }> {
  const root = await mkdtemp(join(tmpdir(), "octop-library-bridge-"));
  const deps: LibraryBridgeDeps = {
    owner: async () => "owner-1",
    apiBaseURL: () => "http://127.0.0.1:8088/api",
    octopHome: root,
    runtimeDir: join(root, "runtime"),
    pickFiles: async () => null,
    pickDirectory: async () => null,
    save: async () => true,
    render: {
      renderLocal: async () => ({ jobId: "job-1", state: "rendering" }),
      saveLocal: async () => ({ saved: true }),
      jobStatus: async () => ({ id: "job-1", state: "completed" }),
    },
    logger: () => undefined,
    ...overrides,
  };
  return { deps, root };
}

test("the request channel dispatches an action and returns its result", async () => {
  const ipc = recorder();
  const { deps, root } = await makeDeps();
  try {
    registerLibraryBridgeIpc(ipc, deps);
    const request = ipc.handleListeners.get(IPC_CHANNELS.libraryRequest);
    assert.ok(request, "libraryRequest must have a handler");

    const result = await request({}, "list", "token-1", {});
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a missing token is rejected before any action runs", async () => {
  const ipc = recorder();
  let ownerCalled = false;
  const { deps, root } = await makeDeps({
    owner: async () => {
      ownerCalled = true;
      return "owner-1";
    },
  });
  try {
    registerLibraryBridgeIpc(ipc, deps);
    const request = ipc.handleListeners.get(IPC_CHANNELS.libraryRequest);
    assert.ok(request);
    await assert.rejects(
      () => Promise.resolve(request({}, "list", "", {})),
      /AUTH_REQUIRED/,
    );
    assert.equal(ownerCalled, false, "the owner must not be resolved without a token");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unknown action maps to LIBRARY_INVALID", async () => {
  const ipc = recorder();
  const { deps, root } = await makeDeps();
  try {
    registerLibraryBridgeIpc(ipc, deps);
    const request = ipc.handleListeners.get(IPC_CHANNELS.libraryRequest);
    assert.ok(request);
    await assert.rejects(
      () => Promise.resolve(request({}, "nope", "token-1", {})),
      /LIBRARY_INVALID/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a library error keeps its code so the page can render it", async () => {
  const ipc = recorder();
  const { deps, root } = await makeDeps({
    owner: async () => {
      throw new LibraryError("AUTH_REQUIRED");
    },
  });
  try {
    registerLibraryBridgeIpc(ipc, deps);
    const request = ipc.handleListeners.get(IPC_CHANNELS.libraryRequest);
    assert.ok(request);
    await assert.rejects(
      () => Promise.resolve(request({}, "list", "token-1", {})),
      /AUTH_REQUIRED/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the render actions reach the render bridge with the owner's store", async () => {
  const ipc = recorder();
  const seen: string[] = [];
  const { deps, root } = await makeDeps({
    render: {
      renderLocal: async (store) => {
        seen.push(`render:${store.root}`);
        return { jobId: "job-1", state: "rendering" };
      },
      saveLocal: async (_store, id, batch) => {
        seen.push(`save:${id}:${batch}`);
        return { saved: true };
      },
      jobStatus: async (_store, id) => {
        seen.push(`status:${id}`);
        return { id, state: "completed" };
      },
    },
  });
  try {
    registerLibraryBridgeIpc(ipc, deps);
    const request = ipc.handleListeners.get(IPC_CHANNELS.libraryRequest);
    assert.ok(request);

    await request({}, "renderLocal", "token-1", { body: { projectId: "p" } });
    await request({}, "saveLocal", "token-1", { id: "job-1" });
    await request({}, "saveLocalBatch", "token-1", { id: "job-1" });
    await request({}, "jobStatus", "token-1", { id: "job-1" });

    assert.equal(seen.length, 4);
    assert.ok(seen[0]?.startsWith("render:"), "renderLocal must receive the store");
    assert.equal(seen[1], "save:job-1:false");
    assert.equal(seen[2], "save:job-1:true");
    assert.equal(seen[3], "status:job-1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a cancelled picker maps to CANCELLED", async () => {
  const ipc = recorder();
  const { deps, root } = await makeDeps();
  try {
    registerLibraryBridgeIpc(ipc, deps);
    const request = ipc.handleListeners.get(IPC_CHANNELS.libraryRequest);
    assert.ok(request);
    await assert.rejects(
      () => Promise.resolve(request({}, "pickFiles", "token-1", {})),
      /CANCELLED/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
