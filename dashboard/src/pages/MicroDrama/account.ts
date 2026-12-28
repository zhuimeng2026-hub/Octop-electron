import type { OctopUser } from "../../api/modules/auth";

const LEGACY_STORAGE_KEYS = [
  "octop.microDrama.workspace.v1",
  "octop.microDrama.bridge.v1",
];

export const ANONYMOUS_ACCOUNT_KEY = "anonymous";

export const DRAMA_WORKSPACE_STORAGE_BASE = "octop.microDrama.workspace.v2";
export const DRAMA_BRIDGE_STORAGE_BASE = "octop.microDrama.bridge.v2";
export const DRAMA_BATCH_LEDGER_STORAGE_BASE = "octop.microDrama.batch.v1";

/** Stable, credential-free localStorage namespace for the current account. */
export function dramaAccountKey(
  user: Pick<OctopUser, "id" | "username"> | null | undefined,
): string {
  if (!user) return ANONYMOUS_ACCOUNT_KEY;
  if (user.id !== undefined && user.id !== null && String(user.id).trim()) {
    return `user-${user.id}`;
  }
  const name = user.username?.trim();
  return name ? `user-${name}` : ANONYMOUS_ACCOUNT_KEY;
}

export function dramaStorageKey(base: string, accountKey: string): string {
  return `${base}.${encodeURIComponent(accountKey || ANONYMOUS_ACCOUNT_KEY)}`;
}

/**
 * Remove the legacy unscoped caches written by the first round so one account's
 * workspace or mock store can never leak into another account after switching.
 */
export function cleanupLegacyDramaStorage(
  storage?: Pick<Storage, "removeItem"> | null,
): void {
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return;
  try {
    for (const key of LEGACY_STORAGE_KEYS) target.removeItem(key);
  } catch {
    // Storage can be unavailable (private mode).
  }
}

export interface DramaResponseGuard {
  accountKey: string;
  projectKey: string;
  revision: number;
  jobId?: string | null;
}

/**
 * An async response may only be applied when account, project, revision and
 * (when supplied) job still match the view that issued the request.
 */
export function isStaleDramaResponse(
  expected: DramaResponseGuard,
  current: DramaResponseGuard,
): boolean {
  if (expected.accountKey !== current.accountKey) return true;
  if (expected.projectKey !== current.projectKey) return true;
  if (expected.revision !== current.revision) return true;
  if (expected.jobId !== undefined && expected.jobId !== current.jobId) {
    return true;
  }
  return false;
}
