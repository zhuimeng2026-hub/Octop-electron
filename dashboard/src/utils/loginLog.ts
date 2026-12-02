/**
 * Login-chain logging.
 *
 * A sign-in that fails is the hardest kind of bug to diagnose: the page shows
 * a spinner, the shell shows nothing, and the two processes keep their logs
 * apart. This module funnels the login chain into the shell's `desktop.log`,
 * so one file — in the order it was written — tells the whole story of a
 * sign-in attempt.
 *
 * Scope is deliberately narrow. This is not a general-purpose client logger:
 * it covers the login chain and the failures worth seeing, nothing else.
 *
 * - Desktop shell: the line goes through the preload bridge into the shell's
 *   own log file.
 * - Browser (server mode): there is no shell, so the line goes to the console.
 *
 * Nothing here may throw: a logger that breaks the page it observes is worse
 * than no logger at all.
 */

import { getDesktopBridge } from "./desktopBridge";

/**
 * How a step of the chain ended. Kept small on purpose — a log line that
 * carries an arbitrary object is a log line nobody reads.
 */
export type LoginLogLevel = "info" | "error";

/** One step of the login chain. */
export interface LoginLogEvent {
  /** Where in the chain this happened, e.g. `"login.submit"`. */
  step: string;
  /** `info` for progress, `error` for a failure the user hit. */
  level?: LoginLogLevel;
  /** Short detail — a status code, an error message, a username. */
  detail?: string;
  /**
   * Extra context, flattened into the message. Only primitives are worth
   * putting here; anything else is dropped rather than serialised.
   */
  data?: Record<string, string | number | boolean | null | undefined>;
}

function formatDetail(detail: string | undefined, data: LoginLogEvent["data"]): string {
  const parts: string[] = [];
  if (detail) parts.push(detail);
  if (data) {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined || value === null) continue;
      parts.push(`${key}=${String(value)}`);
    }
  }
  return parts.length ? ` ${parts.join(" ")}` : "";
}

/**
 * Record one step of the login chain.
 *
 * Never throws: the bridge may be missing (browser mode) or the write may be
 * refused, and neither is a reason to break the sign-in the user is trying to
 * complete.
 */
export function logLoginEvent(event: LoginLogEvent): void {
  try {
    const level: LoginLogLevel = event.level === "error" ? "error" : "info";
    const message = `[login] ${event.step}${formatDetail(event.detail, event.data)}`;
    const bridge = getDesktopBridge();
    if (bridge?.log) {
      bridge.log(level, message);
      return;
    }
    if (level === "error") console.error(message);
    else console.info(message);
  } catch {
    // A logger must never be the reason a sign-in fails.
  }
}

/** Convenience for the failure cases, which are the ones worth reading. */
export function logLoginError(step: string, error: unknown, data?: LoginLogEvent["data"]): void {
  const detail =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  logLoginEvent({ step, level: "error", detail, data });
}
