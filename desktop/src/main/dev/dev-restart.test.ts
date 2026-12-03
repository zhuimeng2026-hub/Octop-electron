import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEV_RELAUNCH_EXIT_CODE,
  DEV_RESTART_MARKER_ENV,
  watchDevRestart,
  type DevRestartHost,
} from "./dev-restart";

function host(overrides: Partial<DevRestartHost> & { marker?: boolean } = {}) {
  const state = { marker: overrides.marker ?? false, quits: 0, polls: 0, unsubscribed: 0 };
  const schedule = (_tick: () => void, _ms: number) => () => {
    state.unsubscribed += 1;
  };
  const watcher = watchDevRestart({
    markerPath: overrides.markerPath ?? "C:\\repo\\logs\\.dev-restart",
    markerExists: () => {
      state.polls += 1;
      return state.marker;
    },
    quit: () => {
      state.quits += 1;
    },
    schedule,
    ...overrides,
  });
  return { state, watcher };
}

test("打包与 POSIX 启动器不接握手：没有 marker 变量就不监听", () => {
  assert.equal(watchDevRestart({ markerPath: "", markerExists: () => false, quit: () => {} }), null);
  assert.equal(watchDevRestart({ markerPath: "   ", markerExists: () => false, quit: () => {} }), null);
  assert.equal(watchDevRestart({ markerExists: () => false, quit: () => {} }), null);
});

test("退出码是 3，启动器按这个字面量识别重启请求", () => {
  assert.equal(DEV_RELAUNCH_EXIT_CODE, 3);
  assert.equal(DEV_RESTART_MARKER_ENV, "OCTOP_DEV_RESTART_MARKER");
});

test("marker 不存在就什么都不做", () => {
  const { state } = host({ marker: false });
  assert.equal(state.quits, 0);
});

test("marker 存在时只请求退出一次，之后不再重复", () => {
  const { state, watcher } = host({ marker: true });
  assert.equal(state.quits, 1, "启动时立刻检查，命中即退出");
  assert.equal(watcher?.check(), true, "再查一次仍然报告「已在重启」");
  assert.equal(state.quits, 1, "但不会第二次调用 quit");
});

test("stop 是幂等的：重复调用只取消一次订阅，之后不再退出", () => {
  const { state, watcher } = host({ marker: false });
  watcher?.stop();
  watcher?.stop();
  assert.equal(state.unsubscribed, 1, "取消订阅只发生一次");
  state.marker = true;
  assert.equal(watcher?.check(), false, "停掉之后即使 marker 出现也不退出");
  assert.equal(state.quits, 0);
});

test("stat 抛错（文件被占用）不算重启请求", () => {
  let quits = 0;
  const watcher = watchDevRestart({
    markerPath: "C:\\repo\\logs\\.dev-restart",
    markerExists: () => {
      throw new Error("EBUSY");
    },
    quit: () => {
      quits += 1;
    },
    schedule: () => () => {},
  });
  assert.equal(quits, 0);
  assert.equal(watcher?.check(), false);
});
