/**
 * `state.json` for the Dashboard hot-update path (§4).
 *
 * The whole point of this file is to be boring: a tiny JSON document that
 * records which downloaded front-end is active, which one it replaced, and how
 * many updates failed in a row. It never throws — a corrupt or unreadable file
 * reads as "no state", which the resolver treats as "use the bundled copy".
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Bumped only when the on-disk shape changes; unknown schemas are ignored. */
export const DASHBOARD_STATE_SCHEMA = 1;

/** How many consecutive failures stop the automatic check (§4, §8). */
export const MAX_CONSECUTIVE_FAILURES = 2;

export interface DashboardVersionRecord {
  version: string;
  contractVersion: number;
  /** ISO-8601 timestamp of the activation. */
  activatedAt: string;
  /** Where the zip came from. Absent for a version placed by hand. */
  source?: string;
}

export interface DashboardState {
  schema: number;
  channel: string;
  active: DashboardVersionRecord | null;
  previous: DashboardVersionRecord | null;
  consecutiveFailures: number;
  lastCheckAt: string | null;
}

export const DEFAULT_CHANNEL = "stable";

export function emptyState(channel: string = DEFAULT_CHANNEL): DashboardState {
  return {
    schema: DASHBOARD_STATE_SCHEMA,
    channel,
    active: null,
    previous: null,
    consecutiveFailures: 0,
    lastCheckAt: null,
  };
}

export function statePath(root: string): string {
  return join(root, "state.json");
}

/** Version directories live at `<root>/<channel>/<version>/` (§4). */
export function versionDir(root: string, channel: string, version: string): string {
  return join(root, channel, version);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseRecord(value: unknown): DashboardVersionRecord | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (!version) return null;
  const contractVersion =
    typeof raw.contractVersion === "number" && Number.isFinite(raw.contractVersion)
      ? Math.trunc(raw.contractVersion)
      : 0;
  const activatedAt = typeof raw.activatedAt === "string" ? raw.activatedAt : "";
  const source = typeof raw.source === "string" ? raw.source : undefined;
  return source === undefined
    ? { version, contractVersion, activatedAt }
    : { version, contractVersion, activatedAt, source };
}

/**
 * Coerce whatever is on disk into a state.
 *
 * Returns `null` for a schema this build does not understand: the caller then
 * behaves as if nothing was ever activated instead of guessing at future fields.
 */
export function parseState(raw: unknown): DashboardState | null {
  const record = asRecord(raw);
  if (!record) return null;
  if (record.schema !== DASHBOARD_STATE_SCHEMA) return null;
  const channel = typeof record.channel === "string" && record.channel.trim() ? record.channel.trim() : DEFAULT_CHANNEL;
  const failures =
    typeof record.consecutiveFailures === "number" && Number.isFinite(record.consecutiveFailures)
      ? Math.max(0, Math.trunc(record.consecutiveFailures))
      : 0;
  return {
    schema: DASHBOARD_STATE_SCHEMA,
    channel,
    active: parseRecord(record.active),
    previous: parseRecord(record.previous),
    consecutiveFailures: failures,
    lastCheckAt: typeof record.lastCheckAt === "string" ? record.lastCheckAt : null,
  };
}

/** Read the state; a missing or corrupt file reads as `null`, never as an error. */
export function readState(root: string): DashboardState | null {
  try {
    const path = statePath(root);
    if (!existsSync(path)) return null;
    return parseState(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

/**
 * Write the state through a temp file + rename.
 *
 * A half-written `state.json` would make the next boot fall back to the bundled
 * copy, so the file is never truncated in place.
 */
export function writeState(root: string, state: DashboardState): void {
  const path = statePath(root);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  try {
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** True once enough failures piled up to stop the automatic check. */
export function autoCheckSuspended(state: DashboardState): boolean {
  return state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
}

/** `now` is injectable so the tests do not depend on the wall clock. */
export function recordFailure(
  previous: DashboardState | null,
  channel: string,
  now: Date = new Date(),
): DashboardState {
  const base = previous ?? emptyState(channel);
  return { ...base, consecutiveFailures: base.consecutiveFailures + 1, lastCheckAt: now.toISOString() };
}

/**
 * Promote `next` to `active`; the outgoing active version becomes `previous`.
 *
 * Activating the version that is already active is a no-op for `active` (the
 * idempotency requirement in the issue) but still records the check time.
 */
export function activate(
  previous: DashboardState | null,
  channel: string,
  next: DashboardVersionRecord,
  now: Date = new Date(),
): DashboardState {
  const base = previous ?? emptyState(channel);
  const current = base.active;
  if (current && current.version === next.version && current.contractVersion === next.contractVersion) {
    return { ...base, channel, lastCheckAt: now.toISOString() };
  }
  return {
    ...base,
    schema: DASHBOARD_STATE_SCHEMA,
    channel,
    active: next,
    previous: current ?? base.previous,
    consecutiveFailures: 0,
    lastCheckAt: now.toISOString(),
  };
}

/** Mark the active version unusable so the next boot uses `previous` or the bundled copy. */
export function invalidateActive(previous: DashboardState | null, channel: string): DashboardState {
  const base = previous ?? emptyState(channel);
  return { ...base, active: null, consecutiveFailures: base.consecutiveFailures + 1 };
}
