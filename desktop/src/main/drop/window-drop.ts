/**
 * Wire the Dashboard window's drop events to the main process.
 *
 * The page cannot read a path out of a drop, and the Dashboard's own drop
 * handler only understands file *contents*. So the shell reports the dropped
 * paths, gets back one URL per file, and dispatches the event the Dashboard
 * already listens for (``octop:desktop-file-drop``) — the contract the Wails
 * shell used to provide.
 */

import { randomBytes } from "node:crypto";

import { DROP_REPORT_CHANNEL } from "../../shared/early-ipc";
import { DROP_URL_PREFIX, expandDroppedPaths, publishDrop } from "./files";

/** CustomEvent name the Dashboard listens on. */
export const DROP_EVENT = "octop:desktop-file-drop";

/** The slice of ``ipcMain`` the drop pipe needs. */
export interface DropIpcMain {
  on(channel: string, listener: (...args: unknown[]) => void): void;
  removeListener(channel: string, listener: (...args: unknown[]) => void): void;
}

/** The slice of ``WebContents`` the drop pipe needs. */
export interface DropTarget {
  isDestroyed(): boolean;
  executeJavaScript(code: string): Promise<unknown>;
}

export interface DropReport {
  paths: string[];
  /** ``octop://app`` for the embedded page, the remote URL for a frozen shell. */
  origin: string;
}

/**
 * Runs on every dom-ready, before page code. It stops Chromium from navigating
 * to the dropped file and reports the paths the page itself can never see.
 */
export const DROP_REPORT_SCRIPT = `(function () {
  if (window.__octopDropReport) return;
  window.__octopDropReport = true;
  var send = window.__octopReportDrop;
  if (typeof send !== "function") return;
  function report(event) {
    var data = event.dataTransfer;
    if (!data) return;
    event.preventDefault();
    var paths = [];
    for (var i = 0; i < data.files.length; i += 1) {
      var file = data.files[i];
      var path = file && typeof file.path === "string" ? file.path : "";
      if (path) paths.push(path);
    }
    if (paths.length > 0) send(paths);
  }
  window.addEventListener("dragover", function (event) {
    if (event.dataTransfer) event.preventDefault();
  }, true);
  window.addEventListener("drop", report, true);
})();`;

/**
 * Announce a finished drop to the page. The payload matches
 * ``DesktopFileDropDetail`` in `dashboard/src/utils/desktopFileDrop.ts`.
 */
export function dispatchDrop(
  contents: DropTarget | null,
  detail: {
    files: { name: string; url: string; type: string; size: number }[];
    truncated: boolean;
  },
): void {
  if (!contents || contents.isDestroyed()) return;
  // The payload is shell-owned JSON, never page input, so it cannot break out
  // of the literal. JSON.stringify supplies the quotes for the event name.
  const code =
    `window.dispatchEvent(new CustomEvent(${JSON.stringify(DROP_EVENT)},{detail:` +
    `${JSON.stringify({ files: detail.files, truncated: detail.truncated, max: 500 })}));`;
  void contents.executeJavaScript(code).catch(() => {});
}

/**
 * Install the drop pipe for one window. Returns a disposer for the IPC
 * listener; minted tokens are process-wide and expire on their own.
 */
export function attachWindowDrop(
  ipc: DropIpcMain,
  contents: () => DropTarget | null,
): () => void {
  const listener = (...args: unknown[]) => {
    const report = args[1] as DropReport | undefined;
    if (!report || !Array.isArray(report.paths)) return;
    const origin = typeof report.origin === "string" ? report.origin.replace(/\/+$/, "") : "";
    if (!origin) return;
    const { files, truncated } = expandDroppedPaths(report.paths);
    if (files.length === 0) return;
    const { urls } = publishDrop(
      files,
      (key) => `${origin}${DROP_URL_PREFIX}${key}`,
      () => randomBytes(16).toString("hex"),
    );
    dispatchDrop(contents(), {
      truncated,
      files: files.map((file, index) => ({
        name: file.name,
        url: urls[index] ?? `${origin}${DROP_URL_PREFIX}`,
        type: file.type,
        size: file.size,
      })),
    });
  };
  ipc.on(DROP_REPORT_CHANNEL, listener);
  return () => {
    ipc.removeListener(DROP_REPORT_CHANNEL, listener);
  };
}
