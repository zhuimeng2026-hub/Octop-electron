import type { SidebarNavLayout } from "./sidebarNavLayout";
import { logClientError } from "../utils/clientLog";

const STORAGE_PREFIX = "octop:sidebar-nav-layout:v1:";

export type StoredSidebarNavLayout = SidebarNavLayout | null;

export function sidebarNavStorageKey(userId: number | string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

function isSidebarNavLayout(value: unknown): value is SidebarNavLayout {
  if (!value || typeof value !== "object") return false;
  const record = value as { groups?: unknown; items?: unknown };
  return Array.isArray(record.groups) && Array.isArray(record.items);
}

/**
 * Read the current user's sidebar layout from local storage.
 *
 * `undefined` means this user has no local record yet (callers may migrate a
 * legacy server-side layout); `null` means the user explicitly uses the
 * default layout.
 */
export function loadSidebarNavLayout(
  userId: number | string | null | undefined,
): StoredSidebarNavLayout | undefined {
  if (userId === null || userId === undefined) return undefined;
  try {
    const raw = localStorage.getItem(sidebarNavStorageKey(userId));
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null) return null;
    if (!isSidebarNavLayout(parsed)) {
      logClientError(
        "sidebar-nav",
        "storage.invalid_layout",
        "stored layout has no groups/items arrays",
        { user_id: userId },
      );
      return undefined;
    }
    return parsed;
  } catch (error) {
    logClientError("sidebar-nav", "storage.load_failed", error, {
      user_id: userId,
    });
    return undefined;
  }
}

export function saveSidebarNavLayout(
  userId: number | string,
  layout: StoredSidebarNavLayout,
): boolean {
  try {
    localStorage.setItem(sidebarNavStorageKey(userId), JSON.stringify(layout));
    return true;
  } catch (error) {
    logClientError("sidebar-nav", "storage.save_failed", error, {
      user_id: userId,
    });
    return false;
  }
}
