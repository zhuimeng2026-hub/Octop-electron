import type {
  ExternalAppConfig,
  ExternalAppEntry,
} from "../../shared/ipc-contract";
import type { ManagedComponentRegistration } from "./managed-registry";

/**
 * Which external-application entry serves a call.
 *
 * The shell keeps two sources of entries: the user's own list and the
 * manifest-backed managed components it registers and versions itself. A
 * feature that drives one of them has to look in both, and it has to prefer
 * the one that can actually be started.
 */

/**
 * Whether a configured entry can serve a call.
 *
 * The shell validates every entry against the filesystem, so one whose
 * application directory was removed comes back with `ok: false` ("目录不
 * 存在：D:\rea-video"). Such an entry must not shadow a working one: the
 * feature then fails with a stale path even though the shell has a healthy
 * component ready.
 *
 * An entry without a verdict counts as usable: an older shell may not report
 * one, and refusing to use it would break a working configuration.
 */
export function isUsableEntry(entry: ExternalAppEntry): boolean {
  return entry.validation?.ok !== false;
}

/**
 * Pick the entry that serves `appId`.
 *
 * The user's own entry comes first, so pointing the shell at a particular
 * checkout on purpose keeps working. A configured entry the shell cannot
 * start is skipped in favour of the managed component with the same id —
 * the legacy preset still points at `D:\rea-video`, which does not exist on
 * a machine where the component was installed as a managed one, and it
 * shadowed the working component.
 */
export function resolveExternalAppEntry(
  appId: string,
  configured: readonly ExternalAppEntry[],
  managed: readonly ManagedComponentRegistration[],
): ExternalAppConfig | null {
  const own = configured.find((entry) => entry.id === appId);
  if (own && isUsableEntry(own)) return own;
  return managed.find((item) => item.entry?.id === appId)?.entry ?? null;
}
