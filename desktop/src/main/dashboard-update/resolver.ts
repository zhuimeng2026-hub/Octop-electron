/**
 * Startup root selection for the Dashboard protocol handler (§6.1).
 *
 * This runs *before* `registerProtocol()`, i.e. it blocks the first paint, so
 * it is synchronous and completely local: no network, no promises, no throw.
 * Every check that fails is a silent downgrade to the bundled copy plus one log
 * line — a partially activated directory must never reach the window.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  DEFAULT_CHANNEL,
  autoCheckSuspended,
  invalidateActive,
  readState,
  versionDir,
  writeState,
  type DashboardState,
  type DashboardVersionRecord,
} from "./state";

/** What the build writes next to `index.html` (§7, `build-info.json`). */
export interface DashboardBuildInfo {
  version: string;
  contractVersion: number;
  builtAt?: string;
}

export interface ActiveDashboardOptions {
  /** The copy that shipped inside the package; always usable. */
  bundled: string;
  /** `<OCTOP_HOME>/dashboard`. */
  root: string;
  /** `SHELL_CONTRACT_VERSION` of the running shell. */
  contractVersion: number;
  /** Write `state.json` when a version has to be invalidated. Defaults to true. */
  persist?: boolean;
}

export type DashboardRootSource = "bundled" | "hot";

export interface ActiveDashboard {
  dir: string;
  source: DashboardRootSource;
  /** Version string of the hot copy; `null` for the bundled one. */
  version: string | null;
  /** Which check sent us back to the bundled copy, when applicable. */
  reason: string | null;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Read `build-info.json` from a front-end directory; `null` when missing or malformed. */
export function readBuildInfo(dir: string): DashboardBuildInfo | null {
  const path = join(dir, "build-info.json");
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const version = typeof raw.version === "string" ? raw.version.trim() : "";
    const contractVersion = raw.contractVersion;
    if (!version) return null;
    if (typeof contractVersion !== "number" || !Number.isFinite(contractVersion)) return null;
    return {
      version,
      contractVersion: Math.trunc(contractVersion),
      builtAt: typeof raw.builtAt === "string" ? raw.builtAt : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * A front-end directory is usable when it looks like one and its build info
 * matches what the shell expects. `expected` is what `state.json` promised.
 */
export function versionDirUsable(
  dir: string,
  shellContract: number,
  expected?: DashboardVersionRecord | null,
): { ok: true; info: DashboardBuildInfo | null } | { ok: false; reason: string } {
  if (!isDirectory(dir)) return { ok: false, reason: "missing" };
  if (!isFile(join(dir, "index.html"))) return { ok: false, reason: "no index.html" };
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (entries.length === 0) return { ok: false, reason: "empty" };

  const info = readBuildInfo(dir);
  if (info) {
    if (expected && info.version !== expected.version) {
      return { ok: false, reason: `build-info version ${info.version} != state ${expected.version}` };
    }
    if (!contractCompatible(info.contractVersion, shellContract)) {
      return { ok: false, reason: `contract ${info.contractVersion} != shell ${shellContract}` };
    }
  }
  return { ok: true, info };
}

/** The manifest range check, shared by the resolver and the manifest validator (§7). */
export function contractCompatible(
  frontendContract: number,
  shellContract: number,
  range?: { min: number; max: number },
): boolean {
  const min = range ? range.min : frontendContract;
  const max = range ? range.max : frontendContract;
  return shellContract >= min && shellContract <= max;
}

export function bundledActive(bundled: string, reason: string | null = null): ActiveDashboard {
  return { dir: bundled, source: "bundled", version: null, reason };
}

/**
 * Pick the directory the `octop://app` handler serves.
 *
 * Order (§6.1): readable state → active dir exists → `index.html` → build-info
 * contract match → non-empty. The first failure returns the bundled copy and
 * bumps `consecutiveFailures`, except when the failure is a corrupt state file —
 * that one is treated as "never activated" and leaves the state alone.
 */
export function resolveActiveDashboard(options: ActiveDashboardOptions): ActiveDashboard {
  const { bundled, root, contractVersion } = options;
  const persist = options.persist ?? true;

  let state: DashboardState | null = null;
  try {
    state = readState(root);
  } catch {
    state = null;
  }
  if (!state || !state.active) return bundledActive(bundled);

  const channel = state.channel || DEFAULT_CHANNEL;
  const record = state.active;
  const dir = versionDir(root, channel, record.version);

  const check = versionDirUsable(dir, contractVersion, record);
  if (check.ok) {
    return { dir, source: "hot", version: record.version, reason: null };
  }

  if (persist) {
    try {
      writeState(root, invalidateActive(state, channel));
    } catch {
      // Losing the invalidation only costs a repeated check on the next boot.
    }
  }
  return bundledActive(bundled, check.reason);
}

/** True when the automatic check should run at all (failures, 24h window, kill switch). */
export function shouldAutoCheck(
  state: DashboardState | null,
  now: Date,
  intervalMs: number,
): boolean {
  if (state && autoCheckSuspended(state)) return false;
  if (!state?.lastCheckAt) return true;
  const last = Date.parse(state.lastCheckAt);
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= intervalMs;
}
