import { app, BrowserWindow, ipcMain } from "electron";

import { EARLY_IPC } from "../../shared/early-ipc";
import { encodeShellError, SHELL_ERROR_PARAM, type ShellFailure } from "../../shared/shell-error";
import { desktopLog } from "../log/desktop-log";
import {
  concealWindowsMenuBar,
  windowBackground,
  windowChrome,
  type WindowChromeTheme,
} from "./chrome";
import {
  watchForCrashes,
  hasRendererCrashed,
  isQuitRequestedByUser,
  requestQuitByUser,
} from "./crash-watch";
import { DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE } from "./size";

/**
 * Early Window (§4): shown immediately so the cold start never shows a blank
 * screen. The same window loads the Dashboard once ``/api/health`` is green.
 * It is not closed and replaced.
 */

export interface EarlyWindowOptions {
  /** Splash page (``renderer/splash.html``). */
  splashFile: string;
  /** Failure Result page (``renderer/error.html``). */
  errorFile: string;
  /** Stamped onto the failure page so a report always names the running build. */
  version: string;
  /**
   * Device light/dark preference, already resolved. The splash cannot read the
   * Dashboard's localStorage (different origin), so the colour has to arrive
   * with the page URL.
   */
  theme: WindowChromeTheme;
  /** ``preload/early.js`` — the one-method bridge these pages are allowed. */
  preload?: string;
}

export interface EarlyWindow {
  /** Replace the splash with the failure Result — same window, no blank frame. */
  showError(failure: ShellFailure): void;
  /**
   * Replace the page with the failure Result after a renderer crash.
   *
   * Unlike {@link showError} this does **not** end the launch on close: the
   * crash page's "重试启动" relaunches the app, and closing it leaves the
   * shell in the tray rather than killing it — the crash reason is in the
   * log, and the user may want to look at it before deciding.
   */
  showCrash(failure: ShellFailure): void;
  /** The window the user already has open. Later steps load into it. */
  readonly browserWindow: BrowserWindow;
  close(): void;
}

export function createEarlyWindow(options: EarlyWindowOptions): EarlyWindow {
  registerRelaunchHandler();
  const mode = options.theme.mode;

  const win = new BrowserWindow({
    title: "Octop",
    width: DEFAULT_WINDOW_SIZE.width,
    height: DEFAULT_WINDOW_SIZE.height,
    // Same floor as the Dashboard: this window becomes the Dashboard, so a
    // size the page would refuse has to be refused here too.
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    // Same native chrome as the Dashboard window, so the swap from splash to
    // Dashboard does not move the traffic lights / caption buttons. Glyph colour
    // follows the resolved device theme, same as the page background.
    ...windowChrome(mode),
    backgroundColor: windowBackground(mode),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      ...(options.preload ? { preload: options.preload } : {}),
    },
  });
  // Before the first paint: the splash is a loading page and draws no menu.
  concealWindowsMenuBar(win);
  win.once("ready-to-show", () => {
    concealWindowsMenuBar(win);
    win.show();
  });

  // This window *becomes* the Dashboard (the splash is replaced in place, not
  // closed), so it is the one the user is looking at when the page crashes.
  // Without these listeners a dead renderer takes the window with it, the last
  // window closes, the app quits — and the reason is never written anywhere.
  // The crash flag lives in crash-watch so `window-all-closed` (main) sees the
  // same value; a local copy here would leave the app quitting as before.
  // True once the crash page is on screen. The close guard below exists to
  // stop the *crash* from taking the window (and the app) down; once the
  // user is looking at a page with a "退出应用" button, closing must work.
  let crashPageShown = false;

  const showCrash = (failure: ShellFailure): void => {
    if (win.isDestroyed()) return;
    const payload = encodeShellError({ ...failure, version: options.version });
    desktopLog().error(`[crash] showing the crash page: ${failure.message}`);
    // Deliberately no `win.once("closed", …)`: the crash page's "重试启动"
    // relaunches the app, and closing it must not quit the shell — the
    // crash reason is in the log and the user may want to read it.
    crashPageShown = true;
    void win.loadFile(options.errorFile, {
      query: { [SHELL_ERROR_PARAM]: payload, theme: mode },
    });
  };

  watchForCrashes(win, {
    windowGone: (reason, detail) => {
      desktopLog().error(`[crash] renderer gone: ${reason} (${detail})`);
      showCrash({
        title: "Octop 界面崩溃",
        message: "界面进程意外退出，应用已保留在后台。点击「重试启动」可以重新打开。",
        detail: `${reason}\n${detail}`,
      });
    },
    unresponsive: (detail) => desktopLog().warn(`[crash] renderer unresponsive: ${detail}`),
    responsive: (detail) => desktopLog().info(`[crash] renderer ${detail}`),
    preloadError: (detail) => desktopLog().error(`[crash] ${detail}`),
    loadFailed: (detail) => desktopLog().error(`[crash] document failed to load: ${detail}`),
  });
  // Keep the window (and therefore the app) alive when the renderer died: the
  // process may quit before the event is delivered, and a quit is exactly
  // what loses the evidence. The flag is set by the listener above, so this
  // does not depend on `isCrashed()`, which is not reliable at close time.
  win.on("close", (event) => {
    if (
      hasRendererCrashed() &&
      !crashPageShown &&
      !isQuitRequestedByUser() &&
      !win.isDestroyed()
    ) {
      event.preventDefault();
      desktopLog().warn("[crash] refusing to close a window whose renderer crashed");
    }
  });

  // Diagnostic hook: OCTOP_DEBUG_CRASH_RENDERER=1 kills the renderer shortly
  // after the window opens, so the crash path can be verified on a real build
  // instead of being taken on faith. Off unless the flag is set.
  if (process.env.OCTOP_DEBUG_CRASH_RENDERER === "1") {
    desktopLog().warn("[crash] OCTOP_DEBUG_CRASH_RENDERER=1 — crashing the renderer on purpose");
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.forcefullyCrashRenderer();
    }, 8000);
  }
  // The splash names the build it is starting; the failure page gets the same
  // value in its payload so the two can never disagree. `theme` is the resolved
  // mode — the page is static and does not track a later OS change.
  void win.loadFile(options.splashFile, {
    query: { version: options.version, theme: mode },
  });

  return {
    /**
     * The payload rides in the query string because the page is sandboxed: it
     * gets the one-method preload bridge and nothing else, so a URL is the only
     * channel the shell and its own page share for structured data.
     */
    showError(failure: ShellFailure): void {
      const payload = encodeShellError({ ...failure, version: options.version });
      // Dismissing the failure page ends the launch: on macOS the app would
      // otherwise idle in the Dock with no window and nothing left to show.
      win.once("closed", () => app.quit());
      void win.loadFile(options.errorFile, {
        query: { [SHELL_ERROR_PARAM]: payload, theme: mode },
      });
    },
    showCrash(failure: ShellFailure): void {
      showCrash(failure);
    },
    browserWindow: win,
    close(): void {
      if (!win.isDestroyed()) win.close();
    },
  };
}

let relaunchHandlerRegistered = false;

/**
 * "重试" on the failure page. Most boot failures are transient (a busy port, a
 * sidecar that lost a race), and the alternative — quit, find the icon, open it
 * again — is exactly the friction a failure page should remove. ``relaunch``
 * queues a fresh process before this one exits, so the new instance starts from
 * a clean slate rather than re-entering a half-finished boot.
 */
function registerRelaunchHandler(): void {
  if (relaunchHandlerRegistered) return;
  relaunchHandlerRegistered = true;
  ipcMain.on(EARLY_IPC.restart, () => {
    app.relaunch();
    app.exit(0);
  });
  // The crash page's "退出应用": after a renderer crash the shell stays
  // alive on purpose, so the page has to ask for the exit explicitly. The
  // flag tells the crash guard that this close is wanted, not a casualty.
  ipcMain.on(EARLY_IPC.quit, () => {
    requestQuitByUser();
    app.quit();
  });
}
