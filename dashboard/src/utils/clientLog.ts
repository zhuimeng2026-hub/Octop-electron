/**
 * Local client logging for newly added dashboard features.
 *
 * In the desktop shell a line goes through the preload bridge into the shell's
 * `desktop.log`; in a plain browser it falls back to the console. Lines carry
 * only primitives — ids, codes, counts — never tokens, secrets or full content.
 *
 * Nothing here may throw: a failing logger must never break the page.
 */

import { getDesktopBridge } from "./desktopBridge";

export type ClientLogLevel = "info" | "error";

export interface ClientLogEvent {
  /** Feature scope, e.g. `"micro-drama"` or `"sidebar-nav"`. */
  scope: string;
  /** Where in the flow this happened, e.g. `"bridge.save_failed"`. */
  step: string;
  level?: ClientLogLevel;
  /** Short detail — an error message or a status code. */
  detail?: string;
  /** Extra primitive context flattened into the line. */
  data?: Record<string, string | number | boolean | null | undefined>;
}

function sanitize(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 500);
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function formatDetail(detail: unknown, data: unknown): string {
  const parts: string[] = [];
  if (typeof detail === "string" && detail) parts.push(sanitize(detail));
  if (data && typeof data === "object") {
    for (const [key, value] of Object.entries(
      data as Record<string, unknown>,
    )) {
      if (!isPrimitive(value)) continue;
      const text = sanitize(String(value));
      if (!text) continue;
      parts.push(`${key}=${text}`);
    }
  }
  return parts.length ? ` ${parts.join(" ")}` : "";
}

export function logClientEvent(event: ClientLogEvent): void {
  try {
    const level: ClientLogLevel = event.level === "error" ? "error" : "info";
    const message = `[${event.scope}] ${event.step}${formatDetail(
      event.detail,
      event.data,
    )}`;
    const bridge = getDesktopBridge();
    if (bridge?.log) {
      bridge.log(level, message);
      return;
    }
    if (level === "error") console.error(message);
    else console.info(message);
  } catch {
    // A logger must never break the feature it observes.
  }
}

export function logClientError(
  scope: string,
  step: string,
  error: unknown,
  data?: ClientLogEvent["data"],
): void {
  const detail =
    error instanceof Error
      ? error.message
      : typeof error === "string"
      ? error
      : String(error);
  logClientEvent({ scope, step, level: "error", detail, data });
}
