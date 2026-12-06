/** Data contracts for the self-service video component installer. */

import type { VideoEnvironmentStatus } from "../../shared/ipc-contract";

export type { VideoEnvironmentStatus };

export type VideoErrorCode =
  | "AUTH_REQUIRED"
  | "BUSY"
  | "DOWNLOAD_FAILED"
  | "PACKAGE_INVALID"
  | "NO_INSTALLER"
  | "RUNTIME_UNAVAILABLE"
  | "RUNTIME_MISSING"
  | "BROWSER_MISSING"
  | "ENV_NOT_VERIFIED"
  | "ENV_DISK_FULL"
  | "ENV_BROWSER_FAILED"
  | "ENV_RENDER_FAILED"
  | "ENV_CHECK_FAILED"
  | "INTERNAL";

export class VideoBridgeError extends Error {
  readonly code: VideoErrorCode;

  constructor(code: VideoErrorCode) {
    super(code);
    this.name = "VideoBridgeError";
    this.code = code;
  }
}

export function bridgeErrorCode(error: unknown): VideoErrorCode {
  if (error instanceof VideoBridgeError) return error.code;
  const code = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "AUTH_REQUIRED":
    case "BUSY":
    case "DOWNLOAD_FAILED":
    case "PACKAGE_INVALID":
    case "NO_INSTALLER":
    case "RUNTIME_UNAVAILABLE":
    case "RUNTIME_MISSING":
    case "BROWSER_MISSING":
    case "ENV_NOT_VERIFIED":
    case "ENV_DISK_FULL":
    case "ENV_BROWSER_FAILED":
    case "ENV_RENDER_FAILED":
    case "ENV_CHECK_FAILED":
    case "INTERNAL":
      return code;
    default:
      return "INTERNAL";
  }
}

export interface ComponentPart {
  id: string;
  urls: string[];
  size?: number;
  sha256: string;
  format?: string;
  target?: string;
  stripRoot?: boolean;
  append?: boolean;
  required?: boolean;
  connections?: number;
  /**
   * Extra request headers for this part.
   *
   * A distribution repository that is not public needs an authorization
   * header on every request — the archive URLs alone are not enough, because
   * the server rejects the anonymous request before it looks at the path.
   * The header is set by the installer, not by the manifest, so a manifest
   * fetched from one place cannot make the client send credentials
   * somewhere else.
   */
  headers?: Record<string, string>;
}

export interface ComponentManifest {
  schema?: string;
  version: string;
  platform?: string;
  nodeVersion?: string;
  browserMode?: string;
  parts: ComponentPart[];
}

export interface PartProgress {
  partId: string;
  received: number;
  total: number;
}

export type VideoLogger = (line: string) => void;

export const ENVIRONMENT_ERROR_CODES: readonly VideoErrorCode[] = [
  "RUNTIME_MISSING",
  "BROWSER_MISSING",
  "ENV_NOT_VERIFIED",
  "ENV_DISK_FULL",
  "ENV_BROWSER_FAILED",
  "ENV_RENDER_FAILED",
  "ENV_CHECK_FAILED",
  "DOWNLOAD_FAILED",
  "PACKAGE_INVALID",
  "NO_INSTALLER",
  "AUTH_REQUIRED",
  "BUSY",
  "INTERNAL",
];

export function environmentErrorCode(code: string): VideoErrorCode {
  return ENVIRONMENT_ERROR_CODES.includes(code as VideoErrorCode)
    ? (code as VideoErrorCode)
    : "ENV_CHECK_FAILED";
}
