/**
 * IPC wiring for the `dramaV1` desktop bridge.
 *
 * Mirrors `video/bridge-ipc.ts` and `library/bridge-ipc.ts`: the `ipcMain`
 * slice is declared structurally so the wiring is unit-testable without
 * booting Electron, and failures are re-thrown with the stable contract code.
 */

import { IPC_CHANNELS } from "../../shared/ipc-contract";
import { DramaError } from "./contract";
import { DramaBridge } from "./bridge";

/** The slice of Electron's `ipcMain` this module needs. */
export interface DramaIpcMain {
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

/** Register the dramaV1 request channel. */
export function registerDramaBridgeIpc(ipc: DramaIpcMain, bridge: DramaBridge): void {
  ipc.handle(
    IPC_CHANNELS.dramaV1Request,
    async (_event: unknown, action: unknown, token: unknown, payload: unknown) => {
      try {
        if (typeof action !== "string") {
          throw new DramaError("INVALID_CONTRACT", "action must be a string", false);
        }
        return await bridge.request(
          action,
          typeof token === "string" ? token : "",
          payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {},
        );
      } catch (error) {
        if (error instanceof DramaError) throw new Error(error.code);
        throw new Error("RENDER_FAILED");
      }
    },
  );
}
