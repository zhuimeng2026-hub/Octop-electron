/**
 * Diagnostic logging for the desktop micro-drama modules.
 *
 * Writes to the shell's own `desktop.log` through `desktopLog()` with a
 * `[micro-drama]` prefix so one line gives the operation, ids and error code.
 * Never logs account ids, tokens, secrets or full project content.
 */

import { desktopLog } from "../log/desktop-log";

export type DramaLogLevel = "info" | "warn" | "error";

export type DramaLogData = Record<
  string,
  string | number | boolean | null | undefined
>;

function sanitize(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim().slice(0, 500);
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

export function logDrama(
  level: DramaLogLevel,
  step: string,
  detail?: unknown,
  data?: DramaLogData,
): void {
  try {
    const parts: string[] = [`[micro-drama] ${step}`];
    if (detail !== undefined && detail !== null) {
      const text =
        detail instanceof Error ? detail.message : String(detail);
      const safe = sanitize(text);
      if (safe) parts.push(` ${safe}`);
    }
    if (data && typeof data === "object") {
      for (const [key, value] of Object.entries(data)) {
        if (!isPrimitive(value)) continue;
        const text = sanitize(String(value));
        if (!text) continue;
        parts.push(` ${key}=${text}`);
      }
    }
    desktopLog()[level](parts.join(""));
  } catch {
    // A logger must never take down the bridge or the scheduler.
  }
}
