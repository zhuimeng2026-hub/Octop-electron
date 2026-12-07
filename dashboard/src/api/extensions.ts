/**
 * Extension catalog helpers.
 *
 * A thin layer over the desktop bridge's external-app surface. It knows no
 * application names: tools and their schemas come from the MCP server's
 * `tools/list` response, so a newly installed extension shows up without a
 * front-end change.
 */

import { invokeExternalApp, listExternalAppTools } from "./externalApps";
import type {
  ExternalAppDiagnosis,
  ExternalAppInvokeResult,
  ExternalAppTool,
} from "../utils/desktopBridge";
import { getDesktopBridge } from "../utils/desktopBridge";

export const LONG_TASK_TIMEOUT_MS = 3_600_000;

/** List the tools an MCP extension exposes. */
export async function listExtensionTools(
  id: string,
): Promise<ExternalAppTool[]> {
  return listExternalAppTools(id);
}

/** Call one tool; `longTask` raises the budget to one hour. */
export async function invokeExtensionTool(
  id: string,
  tool: string,
  payload: Record<string, unknown>,
  longTask = false,
): Promise<ExternalAppInvokeResult | null> {
  return invokeExternalApp(id, {
    tool,
    payload,
    timeoutMs: longTask ? LONG_TASK_TIMEOUT_MS : undefined,
  });
}

/** Test the connection without changing any stored state. */
export async function diagnoseExtension(
  id: string,
): Promise<ExternalAppDiagnosis | null> {
  const diagnose = getDesktopBridge()?.externalApps?.diagnose;
  if (!diagnose) return null;
  return diagnose(id);
}
