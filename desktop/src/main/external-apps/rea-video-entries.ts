import type { ExternalAppConfig, ExternalAppEntry } from "../../shared/ipc-contract";
import { isUsableEntry } from "./entry-resolution";
import type { ManagedComponentRegistration } from "./managed-registry";

/**
 * Whether an entry is a rea-video MCP app the shell can drive.
 *
 * Both the name and the directory count: the user's own checkout can live
 * anywhere, and the managed component sits under a versioned directory.
 */
export function isReaVideoApp(entry: ExternalAppConfig): boolean {
  return (
    entry.enabled &&
    entry.kind === "mcp" &&
    (entry.path.toLowerCase().includes("rea-video") ||
      entry.name.toLowerCase().includes("rea-video") ||
      entry.name.includes("视频拆解"))
  );
}

/**
 * Every rea-video entry the shell can call.
 *
 * The user's own list and the shell-managed components are two different
 * sources for the same application. rea-video is normally installed as a
 * managed component, so it is not part of the user's list at all — scanning
 * that list alone finds nothing on such an installation, and the re-render
 * screen then reported "找不到复刻项目" for a workspace the breakdown dialog
 * had produced.
 *
 * A managed component that is ready is just as usable as a configured entry,
 * so both are offered here. A configured entry whose directory is gone stays
 * out: calling it would only produce a spawn error.
 */
export function reaVideoEntries(
  configured: readonly ExternalAppEntry[],
  managed: readonly ManagedComponentRegistration[],
): ExternalAppConfig[] {
  const fromUser = configured.filter(
    (entry) => isUsableEntry(entry) && isReaVideoApp(entry),
  );
  const fromComponents = managed
    .filter((item) => item.state === "ready" && item.entry)
    .map((item) => item.entry as ExternalAppConfig)
    .filter((entry) => isReaVideoApp(entry));
  // One application, one call: a directory that is already on the list is
  // not offered a second time under another id, so the shell does not spawn
  // the same server twice to look for the same job.
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  return [...fromUser, ...fromComponents].filter((entry) => {
    const path = entry.path.replace(/\\/g, "/").toLowerCase();
    if (seenIds.has(entry.id) || seenPaths.has(path)) return false;
    seenIds.add(entry.id);
    seenPaths.add(path);
    return true;
  });
}
