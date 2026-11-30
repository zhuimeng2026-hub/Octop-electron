/**
 * IPC wiring for the local-first product library bridge.
 *
 * Mirrors `video/bridge-ipc.ts`: the channel is declared structurally so the
 * wiring can be unit tested without booting Electron, and every failure is
 * re-thrown with the library error code so the dashboard renders it verbatim.
 */

import { IPC_CHANNELS } from "../../shared/ipc-contract";
import { libraryErrorCode, LibraryError } from "./library-types";
import { libraryAction, type LibraryBridgeDeps } from "./bridge";

/** The slice of Electron's `ipcMain` this module needs. */
export interface LibraryIpcMain {
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

/** Register the library bridge channel. */
export function registerLibraryBridgeIpc(ipc: LibraryIpcMain, deps: LibraryBridgeDeps): void {
  ipc.handle(
    IPC_CHANNELS.libraryRequest,
    async (_event: unknown, action: unknown, token: unknown, payload: unknown) => {
      try {
        if (typeof action !== "string") throw new LibraryError("LIBRARY_INVALID");
        return await libraryAction(
          deps,
          action,
          typeof token === "string" ? token : "",
          payload && typeof payload === "object"
            ? (payload as Record<string, unknown>)
            : {},
        );
      } catch (error) {
        // The dashboard maps the error message to a localized code; only
        // whitelisted codes are forwarded.
        throw new Error(libraryErrorCode(error));
      }
    },
  );
}
