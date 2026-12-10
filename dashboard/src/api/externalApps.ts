import { getDesktopBridge } from "../utils/desktopBridge";
import { getAuthToken } from "./request";
import type {
  ExternalAppConfig,
  ExternalAppEntry,
  ExternalAppInvokeOptions,
  ExternalAppInvokeResult,
  ExternalAppTool,
  ExternalAppValidation,
  ManagedComponentInfo,
  ManagedComponentInstallState,
} from "../utils/desktopBridge";

/**
 * Access to the desktop shell's external applications (CLI / MCP).
 *
 * The whole surface lives in the Electron shell, so every call is a no-op
 * outside the desktop app: the sidebar hides the group there anyway, and the
 * helpers below return an empty list rather than throwing.
 */

function bridge() {
  return getDesktopBridge()?.externalApps ?? null;
}

/** True when the shell exposes the external-application surface. */
export function externalAppsSupported(): boolean {
  return bridge() !== null;
}

/** Every configured entry, with its live validation state. */
export async function listExternalApps(): Promise<ExternalAppEntry[]> {
  const api = bridge();
  if (!api) return [];
  return api.list();
}

/**
 * The components the shell manages itself.
 *
 * They are registered, versioned and rolled back by the shell, so they are
 * reported through their own channel and do not appear in `list()`. A feature
 * that drives a managed component has to ask for them here — otherwise it
 * reports "not installed" for a component the shell says is ready.
 *
 * Returns an empty list outside the desktop app.
 */
export async function listManagedComponents(): Promise<ManagedComponentInfo[]> {
  const api = bridge();
  if (!api?.managed) return [];
  try {
    return await api.managed();
  } catch {
    // A shell without the channel (an older one) is not an error.
    return [];
  }
}

/** Insert or update one entry. */
export async function saveExternalApp(
  entry: ExternalAppConfig,
): Promise<ExternalAppEntry[]> {
  const api = bridge();
  if (!api) return [];
  return api.save(entry);
}

/** Remove one entry. */
export async function removeExternalApp(
  id: string,
): Promise<ExternalAppEntry[]> {
  const api = bridge();
  if (!api) return [];
  return api.remove(id);
}

/** Check a directory the user picked, before it is saved. */
export async function validateExternalAppPath(
  path: string,
): Promise<ExternalAppValidation | null> {
  const api = bridge();
  if (!api) return null;
  return api.validate(path);
}

/** Run an entry. MCP entries need a tool name. */
export async function invokeExternalApp(
  id: string,
  options?: ExternalAppInvokeOptions,
): Promise<ExternalAppInvokeResult | null> {
  const api = bridge();
  if (!api) return null;
  // The shell reads the server's active model with this token and hands the
  // credentials to a local tool that calls the model itself. The token stops
  // at the shell.
  const token = getAuthToken();
  return api.invoke(id, {
    ...options,
    ...(token ? { token } : {}),
  });
}

/** Tools exposed by an MCP-backed entry. */
export async function listExternalAppTools(
  id: string,
): Promise<ExternalAppTool[]> {
  const api = bridge();
  if (!api) return [];
  return api.tools(id);
}

/**
 * Close the cached MCP server of one entry.
 *
 * A live session keeps the code its process loaded at handshake time, so a
 * component replaced on disk keeps answering from the old build until the
 * session is dropped. The renderer calls this after an install, before it
 * probes again. A shell from before this channel reports nothing to do.
 */
export async function closeExternalAppSession(id: string): Promise<boolean> {
  const api = bridge();
  if (!api?.closeSession) return false;
  try {
    return await api.closeSession(id);
  } catch {
    return false;
  }
}

/**
 * Install a managed component and wait for it to land.
 *
 * `ManagedComponentInstall` drives the same channel with progress; callers
 * that need the install to finish before their next step (an upgrade, then a
 * retry) ask here instead. Returns null when the shell cannot install.
 */
export async function installManagedComponent(
  id: string,
): Promise<ManagedComponentInstallState | null> {
  const api = bridge();
  if (!api?.installManaged) return null;
  return api.installManaged(id, getAuthToken());
}
