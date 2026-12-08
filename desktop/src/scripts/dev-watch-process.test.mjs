import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  LOCK_BUSY_EXIT_CODE,
  RELAUNCH_EXIT_CODE,
  classifyShellExit,
  classifyShellProcess,
  descendantsOf,
  parseProcessList,
} from "./dev-watch-process.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));

/**
 * The launcher's view of the shell process.
 *
 * The development session dies in three different ways and the launcher has
 * to tell them apart: the shell asked for a restart, the shell could not take
 * the single-instance lock, or the user closed the app. Reading a lost race
 * as "the user closed the app" ends the session — that is the bug this
 * module's classification rules out.
 */

test("退出码 4 是「锁被占」，与「用户关掉应用」的 0 区分开", () => {
  assert.equal(LOCK_BUSY_EXIT_CODE, 4);
  assert.equal(classifyShellExit(LOCK_BUSY_EXIT_CODE), "lock-busy");
  assert.equal(classifyShellExit(0), "stop");
  assert.notEqual(classifyShellExit(0), classifyShellExit(LOCK_BUSY_EXIT_CODE));
});

test("退出码 3 是「重建重启」，独立于 restartRequested 判据", () => {
  assert.equal(RELAUNCH_EXIT_CODE, 3);
  assert.equal(classifyShellExit(RELAUNCH_EXIT_CODE), "restart");
  assert.notEqual(classifyShellExit(RELAUNCH_EXIT_CODE), classifyShellExit(0));
  assert.notEqual(classifyShellExit(RELAUNCH_EXIT_CODE), classifyShellExit(LOCK_BUSY_EXIT_CODE));
  assert.notEqual(classifyShellExit(RELAUNCH_EXIT_CODE), classifyShellExit(5));
});

test("壳侧与启动器侧的退出码常量必须一致", () => {
  const source = readFileSync(join(scriptDir, "..", "main", "dev", "dev-restart.ts"), "utf8");
  const shellLockBusy = source.match(/export const DEV_LOCK_BUSY_EXIT_CODE = (\d+)/)?.[1];
  const shellRelaunch = source.match(/export const DEV_RELAUNCH_EXIT_CODE = (\d+)/)?.[1];
  assert.ok(shellLockBusy, "dev-restart.ts 应声明 DEV_LOCK_BUSY_EXIT_CODE");
  assert.ok(shellRelaunch, "dev-restart.ts 应声明 DEV_RELAUNCH_EXIT_CODE");
  assert.equal(Number(shellLockBusy), LOCK_BUSY_EXIT_CODE);
  assert.equal(Number(shellRelaunch), RELAUNCH_EXIT_CODE);
});

test("启动器主动请求的重启，无论退出码是什么都算 restart", () => {
  assert.equal(classifyShellExit(0, { restartRequested: true }), "restart");
  assert.equal(classifyShellExit(3, { restartRequested: true }), "restart");
  assert.equal(classifyShellExit(LOCK_BUSY_EXIT_CODE, { restartRequested: true }), "restart");
});

test("没有重启请求时，非零退出码是崩溃，等一次修正后的保存", () => {
  assert.equal(classifyShellExit(1), "crash");
  assert.equal(classifyShellExit(5), "crash");
  assert.equal(classifyShellExit(null), "crash");
});

test("识别本仓库的壳主进程：命令行带着壳目录，且不是 Chromium 的辅助进程", () => {
  const found = classifyShellProcess(
    "D:\\Octop-electron\\desktop\\src\\node_modules\\electron\\dist\\electron.exe D:\\Octop-electron\\desktop\\src",
    { shellDir: "D:\\Octop-electron\\desktop\\src" },
  );
  assert.deepEqual(found, { role: "main" });
});

test("识别 Chromium 辅助进程：命令行带着本仓库的 user-data-dir", () => {
  const found = classifyShellProcess(
    '"D:\\Octop-electron\\desktop\\src\\node_modules\\electron\\dist\\electron.exe" ' +
      "--type=gpu-process --user-data-dir=D:/Octop-electron/.octop/desktop-data",
    {
      shellDir: "D:\\Octop-electron\\desktop\\src",
      userDataDir: "D:\\Octop-electron\\.octop\\desktop-data",
    },
  );
  assert.deepEqual(found, { role: "helper" });
});

test("路径分隔符不同也要认出来：斜杠与反斜杠等价", () => {
  const found = classifyShellProcess(
    "D:/Octop-electron/desktop/src/node_modules/electron/dist/electron.exe D:/Octop-electron/desktop/src",
    { shellDir: "D:\\Octop-electron\\desktop\\src" },
  );
  assert.deepEqual(found, { role: "main" });
});

test("别的 checkout 的 Electron 不动它", () => {
  assert.equal(
    classifyShellProcess(
      "D:\\other-repo\\desktop\\src\\node_modules\\electron\\dist\\electron.exe D:\\other-repo\\desktop\\src",
      { shellDir: "D:\\Octop-electron\\desktop\\src" },
    ),
    null,
  );
  assert.equal(
    classifyShellProcess(
      '"C:\\other\\electron.exe" --type=renderer --user-data-dir=C:/other/data',
      {
        shellDir: "D:\\Octop-electron\\desktop\\src",
        userDataDir: "D:\\Octop-electron\\.octop\\desktop-data",
      },
    ),
    null,
  );
});

test("空命令行不匹配任何东西", () => {
  assert.equal(classifyShellProcess("", { shellDir: "D:\\Octop-electron\\desktop\\src" }), null);
  assert.equal(classifyShellProcess(undefined, { shellDir: "D:\\Octop-electron\\desktop\\src" }), null);
});

test("解析进程表：每行是 pid、父 pid、命令行", () => {
  const parsed = parseProcessList(
    [
      "37128\t5244\tD:\\Octop-electron\\desktop\\src\\node_modules\\electron\\dist\\electron.exe D:\\Octop-electron\\desktop\\src",
      "37544\t37128\t\"electron.exe\" --type=gpu-process --user-data-dir=D:/Octop-electron/.octop/desktop-data",
      "",
    ].join("\n"),
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].pid, 37128);
  assert.equal(parsed[0].parentPid, 5244);
  assert.ok(parsed[0].commandLine.includes("desktop\\src"));
  assert.equal(parsed[1].pid, 37544);
  assert.equal(parsed[1].parentPid, 37128);
});

test("解析进程表时跳过残缺行，不让坏数据变成 NaN", () => {
  const parsed = parseProcessList("garbage\n123\tabc\tcmd\n456\t789\tcmd2");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].pid, 456);
  assert.equal(parsed[0].parentPid, 789);
});

test("找得到整棵进程树：壳退出后辅助进程仍带着父 pid", () => {
  const processes = [
    { pid: 37128, parentPid: 5244, commandLine: "electron.exe shell" },
    { pid: 37544, parentPid: 37128, commandLine: "electron.exe --type=gpu-process" },
    { pid: 37708, parentPid: 37544, commandLine: "electron.exe --type=renderer" },
    { pid: 90000, parentPid: 1, commandLine: "unrelated.exe" },
  ];
  const tree = descendantsOf([37128], processes);
  const pids = tree.map((entry) => entry.pid).sort((a, b) => a - b);
  assert.deepEqual(pids, [37128, 37544, 37708]);
});

test("树里没有目标 pid 时返回空", () => {
  const processes = [{ pid: 1, parentPid: 2, commandLine: "x" }];
  assert.deepEqual(descendantsOf([999], processes), []);
});
