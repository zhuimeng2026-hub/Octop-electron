/**
 * Dashboard update manifest (§5) — validation only, no I/O.
 *
 * The manifest is the only thing that tells the shell which bytes to download,
 * so everything here is a refusal path: a missing `sha256`, a plain-`http` URL,
 * a contract range this shell does not satisfy or a version that is not newer
 * than what is already running means "do nothing", never "try anyway".
 */

import { compareVersions, parseVersion } from "../supervisor/version";

/** Query fields the shell sends when asking for a manifest (§5). */
export interface ManifestRequest {
  channel: string;
  platform: string;
  contract: number;
  current: string | null;
}

export interface ManifestZip {
  url: string;
  sha256: string;
  bytes: number;
}

export interface DashboardManifest {
  channel: string;
  version: string;
  minContract: number;
  maxContract: number;
  publishedAt: string | null;
  notes: string | null;
  zip: ManifestZip;
}

export type ManifestRejection =
  | "invalid-shape"
  | "bad-version"
  | "missing-sha256"
  | "unsafe-url"
  | "bad-contract"
  | "contract-mismatch"
  | "not-newer";

export type ManifestResult =
  | { ok: true; manifest: DashboardManifest; outdated: boolean }
  | { ok: false; reason: ManifestRejection; detail: string };

/** Only `https:` — the loopback exceptions exist for local test servers (§9). */
export function isAllowedZipUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol !== "http:") return false;
  return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
}

/** Loosest first: a malformed version never orders, so it never downloads. */
export function isComparableVersion(raw: string): boolean {
  return parseVersion(raw) !== null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

/**
 * Unwrap `GET /api/desktop/dashboard-manifest`.
 *
 * `shellContract` is the running `SHELL_CONTRACT_VERSION`; `current` is the
 * version already on disk (null on a fresh install). A response whose contract
 * range excludes the shell is reported as `contract-mismatch` so the settings
 * page can say "update the client first" instead of silently ignoring it (§7).
 */
export function parseManifest(
  body: unknown,
  options: { shellContract: number; current: string | null; channel: string },
): ManifestResult {
  const root = asRecord(body);
  if (!root) return { ok: false, reason: "invalid-shape", detail: "response is not an object" };
  // Some backends wrap the payload the same way `/api/*` does elsewhere.
  const payload = asRecord(root.data) ?? root;

  const version = typeof payload.version === "string" ? payload.version.trim() : "";
  if (!version || !isComparableVersion(version)) {
    return { ok: false, reason: "bad-version", detail: `unusable version ${JSON.stringify(payload.version)}` };
  }

  const zip = asRecord(payload.zip);
  if (!zip) return { ok: false, reason: "invalid-shape", detail: "missing zip block" };

  const url = typeof zip.url === "string" ? zip.url.trim() : "";
  if (!url || !isAllowedZipUrl(url)) {
    return { ok: false, reason: "unsafe-url", detail: `refused zip url ${JSON.stringify(zip.url)}` };
  }

  const sha256 = typeof zip.sha256 === "string" ? zip.sha256.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    return { ok: false, reason: "missing-sha256", detail: "manifest carries no usable sha256" };
  }

  const minContract = asInt(payload.minContract);
  const maxContract = asInt(payload.maxContract);
  if (minContract === null || maxContract === null || minContract < 0 || maxContract < minContract) {
    return { ok: false, reason: "bad-contract", detail: "minContract/maxContract missing or inverted" };
  }
  if (options.shellContract < minContract || options.shellContract > maxContract) {
    return {
      ok: false,
      reason: "contract-mismatch",
      detail: `contract mismatch: need ${minContract}..${maxContract}, shell ${options.shellContract}`,
    };
  }

  const bytes = asInt(zip.bytes);
  const manifest: DashboardManifest = {
    channel: typeof payload.channel === "string" && payload.channel.trim() ? payload.channel.trim() : options.channel,
    version,
    minContract,
    maxContract,
    publishedAt: typeof payload.publishedAt === "string" ? payload.publishedAt : null,
    notes: typeof payload.notes === "string" ? payload.notes : null,
    zip: { url, sha256, bytes: bytes !== null && bytes > 0 ? bytes : 0 },
  };

  // Same or older: nothing to do. Compared only after the rest validated, so a
  // broken manifest is still reported as broken rather than as "up to date".
  const outdated = options.current !== null && isComparableVersion(options.current)
    ? compareVersions(version, options.current) <= 0
    : false;

  return { ok: true, manifest, outdated };
}

/** Query string for the manifest request (§5). */
export function manifestQuery(request: ManifestRequest): string {
  const params = new URLSearchParams({
    channel: request.channel,
    platform: request.platform,
    contract: String(request.contract),
  });
  if (request.current) params.set("current", request.current);
  return params.toString();
}

/** Absolute manifest URL under the backend the shell already talks to (Q1). */
export function manifestUrl(backendBase: string, request: ManifestRequest): string {
  return `${backendBase.replace(/\/+$/, "")}/api/desktop/dashboard-manifest?${manifestQuery(request)}`;
}

/** `win32` + `x64` → `win32-x64`, the token the manifest is keyed by. */
export function manifestPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  return `${platform}-${arch}`;
}
