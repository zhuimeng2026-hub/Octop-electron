import { delimiter, join } from "node:path";

const greenOverrides = new Set([
  "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_PATH", "PATH",
  "REMOTION_BROWSER_EXECUTABLE", "TEMP", "TMP", "TMPDIR",
  "OCTOP_DESKTOP_VIDEO_CACHE", "OCTOP_DESKTOP_VIDEO_RUNTIME", "OCTOP_VIDEO_NO_SYSTEM_BROWSER",
]);

/** Pass runtime and temporary paths explicitly to every green render worker. */
export function videoWorkerEnv(
  runtimeDir: string,
  cacheDir: string,
  greenTemp?: string,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (!greenTemp) return { ...source, OCTOP_DESKTOP_VIDEO_CACHE: cacheDir };
  const env = { ...source };
  for (const key of Object.keys(env)) {
    if (greenOverrides.has(key.toUpperCase())) delete env[key];
  }
  const system32 = join(source.SystemRoot ?? "C:\\Windows", "System32");
  return {
    ...env,
    PATH: [runtimeDir, system32].join(delimiter),
    TEMP: greenTemp,
    TMP: greenTemp,
    TMPDIR: greenTemp,
    OCTOP_DESKTOP_VIDEO_CACHE: cacheDir,
    OCTOP_DESKTOP_VIDEO_RUNTIME: runtimeDir,
    OCTOP_VIDEO_NO_SYSTEM_BROWSER: "1",
  };
}
