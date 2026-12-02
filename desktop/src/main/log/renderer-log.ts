/**
 * Sanitising for log lines the renderer sends over `octop:log:write`.
 *
 * The renderer cannot write the shell's log file, and its console output dies
 * with the window, so the login chain reports its steps here. That makes the
 * page an untrusted writer, and the three rules below are what keeps one page
 * from corrupting the file for everyone else:
 *
 * - the level is `info` or `error`, nothing else — a page must not be able to
 *   mint a `WARN`/arbitrary level and change what the log means;
 * - newlines collapse to a single space — otherwise one entry splits into
 *   several and forges a line that looks like the shell wrote it;
 * - at most 2000 characters — otherwise the page can grow the file without
 *   bound.
 *
 * Kept apart from `index.ts` so the rules can be tested without booting
 * Electron: the sanitising is the security-relevant part, the `ipcMain`
 * registration is not.
 */

/** Longest renderer message that survives; the rest is cut. */
export const RENDERER_LOG_MAX_CHARS = 2000;

export type RendererLogLevel = "info" | "error";

/** One accepted log line, already prefixed and ready for `desktopLog()`. */
export interface RendererLogLine {
  level: RendererLogLevel;
  message: string;
}

/**
 * Apply the three rules. Returns `null` when nothing is left to write, so the
 * caller skips the write instead of appending an empty line.
 */
export function sanitizeRendererLog(
  level: unknown,
  message: unknown,
): RendererLogLine | null {
  const safeLevel: RendererLogLevel = level === "error" ? "error" : "info";
  const text = typeof message === "string" ? message : String(message ?? "");
  if (!text) return null;
  const collapsed = text.replace(/[\r\n]+/g, " ").trim().slice(0, RENDERER_LOG_MAX_CHARS);
  if (!collapsed) return null;
  return { level: safeLevel, message: `[renderer] ${collapsed}` };
}
