import { contextBridge, ipcRenderer } from "electron";
import { EARLY_IPC, DROP_REPORT_CHANNEL } from "../shared/early-ipc";

/**
 * Bridge for the shell's own pages (splash, fatal error result).
 *
 * The Dashboard gets ``preload/index.ts``; these two static documents get this
 * one instead. A failed launch has exactly one thing it can usefully ask for —
 * "start over" — so that is the entire surface. Nothing here reads files, opens
 * windows, or reaches the network.
 */
export interface EarlyShellBridge {
  /** Quit and relaunch the app, i.e. run boot again from the top. */
  restart(): void;
  /**
   * A real, orderly exit.
   *
   * The crash page needs it: after a renderer crash the shell deliberately
   * stays alive, so closing the window alone would leave the process running
   * with nothing on screen.
   */
  quit(): void;
  /**
   * Report the absolute paths of a drop on this window. Called by the shell's
   * own dom-ready script (``DROP_REPORT_SCRIPT``): the Dashboard window keeps
   * this preload after the splash, and a sandboxed page cannot read a path out
   * of a drop by itself.
   */
  reportDroppedPaths(paths: string[]): void;
}

const bridge: EarlyShellBridge = {
  restart(): void {
    ipcRenderer.send(EARLY_IPC.restart);
  },
  quit(): void {
    ipcRenderer.send(EARLY_IPC.quit);
  },
  reportDroppedPaths(paths: string[]): void {
    ipcRenderer.send(DROP_REPORT_CHANNEL, { paths, origin: window.location.origin });
  },
};

contextBridge.exposeInMainWorld("octopShell", bridge);
