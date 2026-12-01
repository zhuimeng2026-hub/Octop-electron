import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { VideoEnvironmentManager, resolveVideoRuntimeDir, sanitizeStatus } from "./environment";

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
