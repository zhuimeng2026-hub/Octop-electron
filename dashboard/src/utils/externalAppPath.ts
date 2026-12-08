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
 * The parts of the shell's validation verdict this module needs.
 *
 * Only the `ok` flag matters here; the rest of the verdict is rendered by
 * the drawer, which shows the full reason.
 */
export interface ExternalAppVerdictLike {
  /** Whether the entry can be started. */
  ok?: boolean;
}

/**
 * Whether an entry can actually serve a call.
 *
 * A configured entry is not the same as a usable one. The shell validates
 * every entry against the filesystem, and one whose application directory
 * was removed comes back with `ok: false` ("目录不存在：D:\rea-video").
 *
 * Such an entry must not be picked over a working one: the feature then
 * fails with a stale path even though the shell has a healthy component
 * ready. A manual entry that still validates keeps its precedence — only a
 * broken one steps aside.
 *
 * An entry without a verdict counts as usable: an older shell may not report
 * one, and refusing to use it would break a working configuration.
 */
export function isUsableExternalApp(entry: {
  /** Disabled entries are not in use. */
  enabled?: boolean;
  /** The shell's verdict for this entry. */
  validation?: ExternalAppVerdictLike;
}): boolean {
  if (entry.enabled === false) return false;
  return entry.validation?.ok !== false;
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
