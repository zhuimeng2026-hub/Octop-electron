/**
 * Identity of an external application on this machine.
 *
 * Two entries can describe the very same application: one added by hand and
 * the one a preset writes carry different ids but the same directory. The
 * directory is what actually identifies the application, so it is what the
 * deduplication compares.
 */

/**
 * Normalize an application directory into a comparable key.
 *
 * Windows paths are case-insensitive and may end in a separator, so both have
 * to go: `D:\Capsule-Cinema` and `d:/capsule-cinema/` are one directory, not
 * two.
 */
export function normalizeExternalAppDir(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** The parts of an external application this module needs to compare them. */
export interface ExternalAppLike {
  /** Application directory. */
  path: string;
  /** Disabled entries are not in use. */
  enabled?: boolean;
}

/**
 * Keep one entry per application directory.
 *
 * The first entry for a directory wins, so a hand-added entry listed before a
 * preset one keeps its own name. Disabled entries are dropped: they are not
 * in use, and a disabled entry must not hide a working one.
 */
export function dedupeExternalApps<T extends ExternalAppLike>(
  entries: readonly T[],
): T[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (entry.enabled === false) return false;
    const key = normalizeExternalAppDir(entry.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
