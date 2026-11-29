import { contextBridge, ipcRenderer } from "electron";

/**
 * Remote thin-shell preload. It exposes only the video environment bridge so
 * the remote dashboard can install local render components without gaining
 * access to the local shell's file, session or update surfaces.
 *
 * Channel strings are intentionally inline: a sandboxed preload must stay a
 * self-contained file and cannot require a Rollup shared chunk.
 */
const VIDEO_BRIDGE_INFO = "octop:video-bridge:info";
const VIDEO_REQUEST = "octop:video-bridge:request";

type VideoBridgeAction =
  | "start"
  | "start_variants"
  | "list"
  | "get"
  | "cancel"
  | "retry"
  | "save"
  | "save_batch"
  | "environment_check"
  | "environment_verify"
  | "environment_install"
  | "environment_status";

interface VideoBridgeInfo {
  version: 1;
  environmentVersion: 1;
  outputBatchVersion: 1;
  minimalMode: boolean;
  environmentInstallerURL: string;
}

const info = ipcRenderer.sendSync(VIDEO_BRIDGE_INFO) as VideoBridgeInfo;

contextBridge.exposeInMainWorld("octopDesktopVideo", {
  version: info.version,
  outputBatchVersion: info.outputBatchVersion,
  minimalMode: info.minimalMode,
  environmentVersion: info.environmentVersion,
  environmentInstallerURL: info.environmentInstallerURL,
  request<T = unknown>(action: VideoBridgeAction, payload: Record<string, unknown> = {}): Promise<T> {
    return ipcRenderer.invoke(VIDEO_REQUEST, action, payload);
  },
});
