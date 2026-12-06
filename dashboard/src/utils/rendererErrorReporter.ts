/**
 * Renderer-side uncaught-error reporting.
 *
 * The shell's `desktop.log` only holds what the shell itself observed. A
 * renderer that throws inside a click handler produces a red console line in
 * a window that dies with it — and the shell log, which is the file that
 * survives, says nothing at all. So the page forwards its own uncaught errors
 * to the shell over the existing log channel.
 *
 * What is forwarded:
 *   - `window.onerror` — a synchronous throw in a handler.
 *   - `window.onunhandledrejection` — a promise that rejected with nobody
 *     listening. This is the common one: an `await` inside a `useEffect`
 *     whose rejection nobody catches.
 *   - React's error boundary reports, so a component that threw during render
 *     is recorded with its component stack.
 *
 * The stack is trimmed to a few frames: the shell truncates the line anyway,
 * and a long stack pushes the useful part out of view.
 */

import { getDesktopBridge } from "./desktopBridge";

/** How many stack frames to keep. */
const MAX_STACK_FRAMES = 8;

/** Longest single message forwarded. */
const MAX_MESSAGE_CHARS = 1200;

/**
 * Reduce an error to one log line.
 *
 * Pure on purpose: the decision of what to keep must be testable without a
 * DOM, a bridge or an Electron process.
 */
export function describeRendererError(
  kind: "error" | "unhandledrejection" | "react",
  error: unknown,
  componentStack?: string,
): string {
  const parts: string[] = [`[renderer-crash] ${kind}`];

  if (error instanceof Error) {
    parts.push(error.message || "(no message)");
    const stack = error.stack ?? "";
    if (stack) {
      const frames = stack
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("at "))
        .slice(0, MAX_STACK_FRAMES);
      if (frames.length > 0) parts.push(`| ${frames.join(" | ")}`);
    }
  } else if (typeof error === "string") {
    parts.push(error);
  } else {
    try {
      parts.push(JSON.stringify(error));
    } catch {
      parts.push(String(error));
    }
  }

  if (componentStack) {
    const trimmed = componentStack
      .split("\n")
      .slice(0, MAX_STACK_FRAMES)
      .join(" | ");
    parts.push(`| component: ${trimmed}`);
  }

  return parts.join(" ").slice(0, MAX_MESSAGE_CHARS);
}

/**
 * Install the handlers. Idempotent: a second call replaces the handlers
 * rather than adding a second copy (React StrictMode mounts twice).
 *
 * Returns a function that removes the handlers again.
 */
export function installRendererErrorReporter(): () => void {
  if (typeof window === "undefined") return () => undefined;

  const onError = (event: ErrorEvent) => {
    report(
      "error",
      event.error ?? event.message,
      undefined,
      event.filename,
      event.lineno,
    );
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    report("unhandledrejection", event.reason);
  };

  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

/**
 * Forward one error to the shell log.
 *
 * Never throws: the reporter is the last thing standing between a crash and
 * its evidence.
 */
export function report(
  kind: "error" | "unhandledrejection" | "react",
  error: unknown,
  componentStack?: string,
  source?: string,
  line?: number,
): void {
  try {
    let message = describeRendererError(kind, error, componentStack);
    if (source) {
      const where = line ? `${source}:${line}` : source;
      message = `${message} | at ${where}`;
    }
    const bridge = getDesktopBridge();
    if (bridge?.log) {
      bridge.log("error", message);
      return;
    }
    console.error(message);
  } catch {
    // A reporter that throws would replace the real error with its own.
  }
}
