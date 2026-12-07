/**
 * Crash and uncaught-error reporting for the Dashboard window.
 *
 * Without this, a renderer that dies takes the page down with it and leaves
 * *nothing* behind: no stack, no exit reason, no clue which of the many
 * features the user had just touched was the last thing that ran. The shell
 * log then ends on some unrelated line, and the report says "the app crashed".
 *
 * Four failure modes are covered, because they look identical from the
 * outside but have completely different causes:
 *
 * 1. `render-process-gone` — the renderer process itself died (OOM, a native
 *    crash, a sandbox violation). Electron hands over the reason and, on some
 *    platforms, the exit code.
 * 2. `unresponsive` / `responsive` — the renderer's event loop is blocked. The
 *    window is still there but frozen; this is the "闪退但窗口还在" case.
 * 3. `preload-error` — the preload script threw. The page loads without its
 *    bridge, so every `octopDesktop.*` call throws in the renderer; a dozen
 *    different features then fail with an unrelated-looking error.
 * 4. `did-fail-load` — the document itself never loaded.
 *
 * The renderer's own uncaught errors arrive over the existing `octop:log:write`
 * channel (see `renderer-log.ts`); this module handles the main-process half
 * of the story.
 */

import type { BrowserWindow } from "electron";

/** What a caller wants to know about a failure. */
export interface CrashReporter {
  /** The window died. Nothing to salvage; the app is effectively over. */
  windowGone(reason: string, detail: string): void;
  /** The window is alive but the renderer stopped responding. */
  unresponsive(detail: string): void;
  /** The renderer started responding again. */
  responsive(detail: string): void;
  /** The preload script failed; the page has no bridge. */
  preloadError(detail: string): void;
  /** The document failed to load. */
  loadFailed(detail: string): void;
}

/** Human-readable names for `render-process-gone` reasons. */
export const RENDER_GONE_REASONS: Record<string, string> = {
  cleanExit: "clean exit",
  abnormalExit: "abnormal exit (crash or kill)",
  killed: "killed",
  crashed: "crashed",
  oom: "out of memory",
  launchFailed: "launch failed",
  integrityFailure: "integrity failure (code signing)",
};

export function describeRenderGoneReason(reason: string): string {
  return RENDER_GONE_REASONS[reason] ?? `unknown (${reason})`;
}

/**
 * Whether a renderer of this app has died.
 *
 * A dead renderer takes its window down with it, and the last closed window
 * quits the app — so by the time anyone could ask "what happened", the process
 * is gone and the reason is gone with it. The flag is the one piece of state
 * that survives long enough to stop that.
 */
let rendererCrashed = false;

export function hasRendererCrashed(): boolean {
  return rendererCrashed;
}

/** Reset the flag — used when a new window takes over from a crashed one. */
export function resetRendererCrashFlag(): void {
  rendererCrashed = false;
}

/**
 * Whether the user asked for the app to exit.
 *
 * The crash guard below keeps a crashed window (and therefore the app) alive
 * so the crash reason survives in the log. That guard must not stand in the
 * way of a deliberate exit: the crash page's "退出应用" button is exactly
 * that, and without this flag the button would appear to do nothing.
 */
let userRequestedQuit = false;

export function requestQuitByUser(): void {
  userRequestedQuit = true;
}

export function isQuitRequestedByUser(): boolean {
  return userRequestedQuit;
}

/**
 * Attach the listeners to a Dashboard window.
 *
 * `reporter` is injected so this module stays testable without booting
 * Electron — the wiring is the part that is easy to get wrong.
 */
export function watchForCrashes(win: BrowserWindow, reporter: CrashReporter): void {
  const contents = win.webContents;

  contents.on("render-process-gone", (_event, details) => {
    rendererCrashed = true;
    reporter.windowGone(
      describeRenderGoneReason(details.reason),
      `reason=${details.reason} exitCode=${details.exitCode}`,
    );
  });

  contents.on("unresponsive", () => {
    reporter.unresponsive("the renderer stopped responding");
  });

  contents.on("responsive", () => {
    reporter.responsive("the renderer recovered");
  });

  contents.on("preload-error", (_event, preloadPath, error) => {
    reporter.preloadError(`preload=${preloadPath} error=${error.message}`);
  });

  contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    reporter.loadFailed(
      `code=${errorCode} description=${errorDescription} url=${validatedURL}`,
    );
  });
}
