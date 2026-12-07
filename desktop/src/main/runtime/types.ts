/**
 * Types for the Python runtime shard installer (S7 / G3 boundary).
 *
 * The Dashboard only ever sees `{ version, ready, parts }` through the
 * `octopDesktopRuntime` bridge. It never sees a manifest URL, a checksum, or
 * a filesystem path — the shell owns all of that. These types describe the
 * main-process side of that contract.
 */

/** Error codes the renderer can use to explain a failed optional-part install. */
export type RuntimeErrorCode =
  | "RUNTIME_UNAVAILABLE"
  | "NOT_FOUND"
  | "DOWNLOAD_FAILED"
  | "PACKAGE_INVALID"
  | "CHECKSUM_MISMATCH"
  | "PLATFORM_MISMATCH";

/** Thrown by the manager for a known, renderer-facing failure. */
export class RuntimeInstallError extends Error {
  readonly code: RuntimeErrorCode;

  constructor(code: RuntimeErrorCode, message?: string) {
    super(message ?? code);
    this.name = "RuntimeInstallError";
    this.code = code;
  }
}

/** One shard in a runtime manifest. Mirrors the component manifest shape. */
export interface RuntimePart {
  id: string;
  urls: string[];
  size?: number;
  sha256?: string;
  format?: string;
  target?: string;
  stripRoot?: boolean;
  required?: boolean;
  connections?: number;
  /** Extra request headers for this shard (the bearer token lives here). */
  headers?: Record<string, string>;
  /** Optional feature key matching the server's `details.part` hint. */
  feature?: string;
  /** i18n key for the shell UI. */
  label?: string;
  /** Prefetch after a successful root install. */
  background?: boolean;
}

export interface RuntimeManifest {
  schema?: string;
  version: string;
  platform?: string;
  parts: RuntimePart[];
}

/** Status of one installed part. */
export interface RuntimePartState {
  id: string;
  installed: boolean;
  version: string;
  size?: number;
  installedAt?: string;
}

/** The snapshot returned to the renderer for `parts` / `status` actions. */
export interface RuntimeSnapshot {
  version: number;
  ready: boolean;
  parts: RuntimePartState[];
}

/** Platform token used in shard URLs (e.g. `windows-amd64`). */
export type RuntimePlatform = "windows-amd64" | "windows-arm64" | "darwin-amd64" | "darwin-arm64" | "linux-amd64" | "linux-arm64";
