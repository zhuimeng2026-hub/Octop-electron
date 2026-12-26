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

/**
 * Drop the live MCP session of one entry.
 *
 * The shell keeps a session alive between calls on purpose, which means the
 * server process still runs the code it started with. Right after a component
 * upgrade that is the *old* code, so a capability probe would report the
 * previous version. Returns `false` outside the desktop app, or on a shell
 * without this channel — the caller then knows the session survived.
 */
export async function closeExternalAppSession(id: string): Promise<boolean> {
  const api = bridge();
  if (!api?.closeSession) return false;
  try {
    return await api.closeSession(id);
  } catch {
    // An older shell without the channel is not an error: the caller only
    // loses the guarantee that the next probe reads the new component.
    return false;
  }
}

/** Tools exposed by an MCP-backed entry. */
export async function listExternalAppTools(
  id: string,
): Promise<ExternalAppTool[]> {
  const api = bridge();
  if (!api) return [];
  return api.tools(id);
}
