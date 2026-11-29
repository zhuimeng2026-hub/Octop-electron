import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import rendererConfig from "./renderer/vite.config";

function gitStamp(args: string[], envName: string): string {
  const fromEnv = process.env[envName]?.trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync("git", args, {
      cwd: resolve(__dirname, "../.."),
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    }).trim();
  } catch {
    return "";
  }
}

// Build entries: main process, preload bridge, and the shell's own pages
// (splash + fatal-error Result). The renderer is its own Vite + React app
// (`renderer/vite.config.ts`); it imports nothing from the Dashboard bundle,
// which is what lets the shell paint a real page before the Python sidecar —
// and the Dashboard — exist at all.
export default defineConfig({
  main: {
    define: {
      "process.env.OCTOP_GIT_COMMIT": JSON.stringify(gitStamp(["rev-parse", "HEAD"], "GITHUB_SHA")),
      "process.env.OCTOP_GIT_DATE": JSON.stringify(
        gitStamp(["log", "-1", "--format=%cI"], "OCTOP_GIT_DATE"),
      ),
      // Remote thin-shell target. Baked in by build-exe.ps1 -RemoteUrl so the
      // packaged exe loads a full remote Dashboard with no local sidecar.
      REMOTE_DASHBOARD_URL: JSON.stringify(process.env.OCTOP_DESKTOP_URL ?? ""),
      // Video component manifest. Two schemes are intentional: dw.mengxa.com
      // resolves to several nodes with different TLS/HTTP health, and the
      // installer probes them per scheme before opening parallel Range chunks.
      VIDEO_COMPONENTS_URL: JSON.stringify(
        process.env.OCTOP_DESKTOP_VIDEO_COMPONENTS_URL ??
          "https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json,http://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json",
      ),
    },
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, "main/index.ts") },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, "preload/index.ts"),
          // Separate, much smaller bridge for the shell's own pages (splash +
          // fatal error). They must not be handed the Dashboard's API.
          early: resolve(__dirname, "preload/early.ts"),
          // Remote shell: video bridge only, never the local shell bridge.
          video: resolve(__dirname, "preload/video.ts"),
        },
      },
    },
  },
  renderer: rendererConfig,
});
