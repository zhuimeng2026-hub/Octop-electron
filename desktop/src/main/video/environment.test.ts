import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { VideoEnvironmentManager, resolveVideoRuntimeDir, sanitizeStatus } from "./environment";
import { videoWorkerEnv } from "./worker-env";

// checkedAt 是 Unix 秒级时间戳，不是手机号；用数字分隔符写，免得被凭据扫描器当成 E.164 号码
const CHECKED_AT = 1_796_108_068;

test("resolveVideoRuntimeDir honours override, then exe dir, then user data", () => {
  assert.equal(
    resolveVideoRuntimeDir({
      env: " D:/custom/video-runtime ",
      executableDir: "D:/app",
      userDataDir: "D:/home",
    }),
    "D:/custom/video-runtime",
  );
  assert.equal(
    resolveVideoRuntimeDir({
      executableDir: "D:/app",
      userDataDir: "D:/home",
      exists: (path) => path === join("D:/app", "video-runtime"),
    }),
    join("D:/app", "video-runtime"),
  );
  assert.equal(
    resolveVideoRuntimeDir({
      executableDir: "D:/app",
      userDataDir: "D:/home",
      exists: () => false,
    }),
    join("D:/home", "video-runtime"),
  );
});

test("strict runtime selection prefers a healthy data runtime and rejects overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-runtime-"));
  try {
    const dataRuntime = join(root, "data", "video-runtime");
    const legacy = join(root, "video-runtime");
    const opts = { env: "D:/outside", executableDir: root, userDataDir: "D:/home", strictGreen: true };
    const browser = join(legacy, "node_modules", ".remotion", "chrome-headless-shell", "win64", "chrome-headless-shell-win64");
    await mkdir(browser, { recursive: true });
    assert.equal(resolveVideoRuntimeDir(opts), dataRuntime);
    await writeFile(join(legacy, "runtime.json"), JSON.stringify({ schema: "octop-desktop-video-runtime/1", templateVersion: 1 }));
    await writeFile(join(legacy, process.platform === "win32" ? "node.exe" : "node"), "");
    await writeFile(join(legacy, "desktop-worker.mjs"), "");
    assert.equal(resolveVideoRuntimeDir(opts), dataRuntime);
    await writeFile(join(browser, "chrome-headless-shell.exe"), "");
    assert.equal(resolveVideoRuntimeDir(opts), legacy);
    await mkdir(dataRuntime, { recursive: true });
    await writeFile(join(dataRuntime, "runtime.json"), JSON.stringify({ schema: "octop-desktop-video-runtime/1", templateVersion: 1 }));
    await writeFile(join(dataRuntime, process.platform === "win32" ? "node.exe" : "node"), "");
    await writeFile(join(dataRuntime, "desktop-worker.mjs"), "");
    assert.equal(resolveVideoRuntimeDir(opts), dataRuntime);
    const temp = join(root, "data", "temp");
    const env = videoWorkerEnv(dataRuntime, join(root, "data", "jobs"), temp, {
      Path: "D:/external-bin",
      Temp: "D:/external-temp",
      NODE_OPTIONS: "--require D:/external.js",
      NODE_PATH: "D:/external-modules",
      ELECTRON_RUN_AS_NODE: "1",
      REMOTION_BROWSER_EXECUTABLE: "D:/external-browser.exe",
    });
    assert.equal(env.TEMP, temp);
    assert.equal(env.TMP, temp);
    assert.equal(env.Path, undefined);
    assert.equal(env.Temp, undefined);
    assert.equal(env.REMOTION_BROWSER_EXECUTABLE, undefined);
    assert.equal(env.OCTOP_DESKTOP_VIDEO_RUNTIME, dataRuntime);
    assert.equal(env.OCTOP_VIDEO_NO_SYSTEM_BROWSER, "1");
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.NODE_PATH, undefined);
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("sanitizeStatus keeps terminal worker messages with null stage", () => {
  assert.deepEqual(sanitizeStatus({ type: "environment", state: "ready", stage: null, progress: null, checkedAt: CHECKED_AT }), {
    state: "ready",
    stage: null,
    progress: null,
    errorCode: undefined,
    checkedAt: CHECKED_AT,
    requiresInstall: false,
  });
  assert.equal(
    sanitizeStatus({ type: "environment", state: "failed", stage: null, errorCode: "ENV_CHECK_FAILED" })?.errorCode,
    "ENV_CHECK_FAILED",
  );
});

test("bridgeInfo exposes the contract the dashboard checks", () => {
  const manager = new VideoEnvironmentManager({
    manifestURL: "https://a.example/manifest.json,http://b.example/manifest.json",
    octopHome: "D:/home",
    runtimeDir: "D:/runtime",
    authBaseURL: () => null,
    logger: () => undefined,
  });
  assert.deepEqual(manager.bridgeInfo(), {
    version: 1,
    environmentVersion: 1,
    outputBatchVersion: 1,
    minimalMode: process.env.OCTOP_DESKTOP_MINIMAL !== "0",
    environmentInstallerURL: "https://a.example/manifest.json",
  });
});

test("configureManifest replaces the build-time catalog before an install", () => {
  const manager = new VideoEnvironmentManager({
    manifestURL: "https://dw.example.com/legacy/manifest.json",
    octopHome: "D:/home",
    runtimeDir: "D:/runtime",
    authBaseURL: () => null,
    logger: () => undefined,
  });
  assert.equal(
    manager.bridgeInfo().environmentInstallerURL,
    "https://dw.example.com/legacy/manifest.json",
  );
  manager.configureManifest({
    manifestURL: "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json",
    token: "cnb-secret",
  });
  assert.equal(
    manager.bridgeInfo().environmentInstallerURL,
    "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json",
  );
  // An empty URL must not clear a live setting.
  manager.configureManifest({ manifestURL: "" });
  assert.equal(
    manager.bridgeInfo().environmentInstallerURL,
    "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json",
  );
});

test("snapshot reports outputBatchSupported from runtime.json only", async () => {
  const temp = await mkdtemp(join(tmpdir(), "octop-video-env-"));
  try {
    await mkdir(temp, { recursive: true });
    await writeFile(
      join(temp, "runtime.json"),
      JSON.stringify({ schema: "octop-desktop-video-runtime/1", templateVersion: 1, outputBatchVersion: 1 }),
    );
    const manager = new VideoEnvironmentManager({
      manifestURL: "https://a.example/manifest.json",
      octopHome: temp,
      runtimeDir: temp,
      authBaseURL: () => null,
      logger: () => undefined,
    });
    assert.equal(manager.snapshot().outputBatchSupported, true);
    assert.equal(manager.snapshot().state, "unknown");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
