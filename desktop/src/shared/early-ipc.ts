/**
 * Channels the shell's own pages may use.
 *
 * Deliberately its own module rather than a slice of {@link IPC_CHANNELS}:
 * a sandboxed preload can only require ``electron`` and Node built-ins, so it
 * cannot load a Rollup *shared chunk*. Keeping these constants in their own
 * module lets the bundler inline them, which keeps every preload entry a
 * single self-contained file.
 *
 * The Dashboard bridge (``octopDesktop``) must never grow a "restart the app"
 * method. The failure page calls ``octopShell.restart`` instead. The splash
 * window uses the Dashboard preload so it can stay open and load the page.
 */
export const EARLY_IPC = {
  restart: "octop:early-restart",
  /**
   * The crash page's "退出应用" button.
   *
   * After a renderer crash the shell deliberately stays alive (the crash
   * reason lives in the log and the window must not be taken down by the
   * crash itself), so `window.close()` alone would leave the app running
   * with no window. This asks for a real, orderly exit instead.
   */
  quit: "octop:early-quit",
} as const;

/**
 * A drop on the Dashboard window. The shell's dom-ready script forwards the
 * absolute paths here because a sandboxed page cannot read them from the
 * ``DataTransfer`` itself; the main process answers with per-file URLs.
 */
export const DROP_REPORT_CHANNEL = "octop:desktop-drop-report";
