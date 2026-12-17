/** Contracts for the Electron-side Python runtime shard installer. */

import type { ComponentManifest, ComponentPart, VideoLogger } from "../video/types";

export type RuntimeErrorCode =
  | "RUNTIME_UNAVAILABLE"
  | "NOT_FOUND"
  | "DOWNLOAD_FAILED"
  | "PACKAGE_INVALID"
  | "BUSY";

export class RuntimeInstallError extends Error {
  readonly code: RuntimeErrorCode;

  constructor(code: RuntimeErrorCode, message?: string) {
    super(message);
    this.name = "RuntimeInstallError";
    this.code = code;
  }
}

export function runtimeErrorCode(error: unknown): RuntimeErrorCode {
  if (error instanceof RuntimeInstallError) return error.code;
  const message = error instanceof Error ? error.message : String(error);
  switch (message) {
    case "RUNTIME_UNAVAILABLE":
    case "NOT_FOUND":
    case "DOWNLOAD_FAILED":
    case "PACKAGE_INVALID":
    case "BUSY":
      return message;
    default:
      return "DOWNLOAD_FAILED";
  }
}

export type RuntimeManifest = ComponentManifest & {
  python?: string;
  pbsTag?: string;
};

export type { ComponentPart, VideoLogger };

/** One shard's state as reported to the dashboard progress banner. */
export interface RuntimePartStatus {
  id: string;
  required: boolean;
  state: "pending" | "active" | "done" | "failed";
  received: number;
  total: number;
  errorCode?: RuntimeErrorCode;
}

export interface RuntimePartsSnapshot {
  version: number;
  ready: boolean;
  parts: RuntimePartStatus[];
}

export interface RuntimeInstallOptions {
  root: string;
  cacheDir: string;
  manifest: RuntimeManifest;
  network: import("../video/network").ComponentNetwork;
  logger: VideoLogger;
  /** Only install these part ids. Omit to install all required parts. */
  partIDs?: string[];
  onProgress?: (progress: { partId: string; received: number; total: number }) => void;
  defaultConnections?: number;
}
