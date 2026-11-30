/** IPC wiring for the desktop video bridge. */

import { IPC_CHANNELS } from "../../shared/ipc-contract";
import { bridgeErrorCode } from "./types";
import { VideoJobError } from "./job-types";
import type { VideoBridgeAction, VideoBridgeInfo, VideoEnvironmentStatus } from "../../shared/ipc-contract";

/**
 * The slice of Electron's `ipcMain` this module needs.
 *
 * Declared structurally so the wiring can be unit tested without booting
 * Electron — see `bridge-ipc.test.ts`.
 */
export interface BridgeIpcMain {
  on(channel: string, listener: (event: { returnValue?: unknown }) => void): void;
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

/** The manager surface the bridge talks to. */
export interface BridgeManager {
  bridgeInfo(): VideoBridgeInfo;
  request(action: VideoBridgeAction, payload?: Record<string, unknown>): Promise<unknown>;
}

/**
 * Register the video bridge channels.
 *
 * The info channel is read **synchronously** by the preloads
 * (`ipcRenderer.sendSync`), so it needs a synchronous listener.
 * `ipcMain.handle` alone only answers `invoke` — a `sendSync` on a channel that
 * has no `on` listener blocks the renderer forever, which freezes the whole
 * window on a blank background. Both registrations are therefore required:
 * `on` for `sendSync`, `handle` for `invoke`.
 */
export function registerVideoBridgeIpc(ipc: BridgeIpcMain, manager: BridgeManager): void {
  ipc.on(IPC_CHANNELS.videoBridgeInfo, (event) => {
    event.returnValue = manager.bridgeInfo();
  });
  ipc.handle(IPC_CHANNELS.videoBridgeInfo, () => manager.bridgeInfo());
  ipc.handle(IPC_CHANNELS.videoRequest, async (_event: unknown, action: unknown, payload: unknown) => {
    try {
      if (typeof action !== "string") throw new Error("RUNTIME_UNAVAILABLE");
      return await manager.request(action as VideoBridgeAction, {
        ...(payload && typeof payload === "object" ? payload as Record<string, unknown> : {}),
      });
    } catch (error) {
      // The dashboard bridge maps Error.message to a localized error code.
      // Job actions carry their own code set, so they are resolved first and
      // only then fall back to the environment codes.
      if (error instanceof VideoJobError) throw new Error(error.code);
      throw new Error(bridgeErrorCode(error));
    }
  });
}
