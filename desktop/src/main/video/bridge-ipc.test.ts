import assert from "node:assert/strict";
import test from "node:test";

import { IPC_CHANNELS } from "../../shared/ipc-contract";
import { registerVideoBridgeIpc, type BridgeIpcMain } from "./bridge-ipc";
import { VideoJobError } from "./job-types";

interface Recorder extends BridgeIpcMain {
  syncListeners: Map<string, (event: { returnValue?: unknown }) => void>;
  handleListeners: Map<string, (...args: unknown[]) => unknown>;
}

function recorder(): Recorder {
  const syncListeners = new Map<string, (event: { returnValue?: unknown }) => void>();
  const handleListeners = new Map<string, (...args: unknown[]) => unknown>();
  return {
    syncListeners,
    handleListeners,
    on(channel, listener) {
      syncListeners.set(channel, listener);
    },
    handle(channel, listener) {
      handleListeners.set(channel, listener);
    },
  };
}

const info = {
  version: 1 as const,
  environmentVersion: 1 as const,
  outputBatchVersion: 1 as const,
  minimalMode: true,
  environmentInstallerURL: "https://example/manifest.json",
};

test("the info channel answers sendSync as well as invoke", async () => {
  // The preload reads the bridge info with `ipcRenderer.sendSync`. Without a
  // synchronous listener on the same channel that call blocks the renderer
  // forever — the window then stays on a blank background forever.
  const ipc = recorder();
  registerVideoBridgeIpc(ipc, {
    bridgeInfo: () => info,
    request: async () => ({ state: "unknown", stage: null, progress: null }),
  });

  const sync = ipc.syncListeners.get(IPC_CHANNELS.videoBridgeInfo);
  assert.ok(sync, "videoBridgeInfo must have a synchronous listener");

  const event: { returnValue?: unknown } = {};
  sync(event);
  assert.deepEqual(event.returnValue, info);

  const invoke = ipc.handleListeners.get(IPC_CHANNELS.videoBridgeInfo);
  assert.ok(invoke, "videoBridgeInfo must also answer invoke");
  assert.deepEqual(await invoke(), info);
});

test("the request channel maps failures to the bridge error code", async () => {
  const ipc = recorder();
  registerVideoBridgeIpc(ipc, {
    bridgeInfo: () => info,
    request: async () => {
      throw new Error("BROWSER_MISSING");
    },
  });

  const request = ipc.handleListeners.get(IPC_CHANNELS.videoRequest);
  assert.ok(request);
  await assert.rejects(() => Promise.resolve(request({}, "environment_check", {})), /BROWSER_MISSING/);
});

test("job actions keep their own error codes, not flattened to INTERNAL", async () => {
  // The dashboard maps Error.message to a localized label. A job code such as
  // PLAN_CHANGED must reach the page verbatim; bridgeErrorCode would otherwise
  // collapse an unknown code to INTERNAL.
  const ipc = recorder();
  registerVideoBridgeIpc(ipc, {
    bridgeInfo: () => info,
    request: async () => {
      throw new VideoJobError("PLAN_CHANGED");
    },
  });
  const request = ipc.handleListeners.get(IPC_CHANNELS.videoRequest);
  assert.ok(request);
  await assert.rejects(
    () => Promise.resolve(request({}, "start", { projectId: "p" })),
    (error: unknown) => error instanceof Error && error.message === "PLAN_CHANGED",
  );
});

test("the request channel forwards the job result unchanged", async () => {
  const ipc = recorder();
  const job = { id: "j1", state: "completed" };
  registerVideoBridgeIpc(ipc, {
    bridgeInfo: () => info,
    request: async (action, payload) => {
      assert.equal(action, "get");
      assert.equal(payload?.jobId, "j1");
      return job;
    },
  });
  const request = ipc.handleListeners.get(IPC_CHANNELS.videoRequest);
  assert.ok(request);
  assert.deepEqual(await request({}, "get", { jobId: "j1" }), job);
});
