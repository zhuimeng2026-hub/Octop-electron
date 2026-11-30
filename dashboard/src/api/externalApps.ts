import { getDesktopBridge } from "../utils/desktopBridge";
import type {
  ExternalAppConfig,
  ExternalAppEntry,
  ExternalAppInvokeOptions,
  ExternalAppInvokeResult,
  ExternalAppTool,
  ExternalAppValidation,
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
  return api.invoke(id, options);
}

/** Tools exposed by an MCP-backed entry. */
export async function listExternalAppTools(
  id: string,
): Promise<ExternalAppTool[]> {
  const api = bridge();
  if (!api) return [];
  return api.tools(id);
}
