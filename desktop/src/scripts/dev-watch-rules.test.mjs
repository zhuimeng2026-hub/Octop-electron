import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_DEBOUNCE_MS,
  createDebouncer,
  classifyPath,
  classifyRelative,
  isIgnored,
  watchRoots,
} from "./dev-watch-rules.mjs";

const repoRoot = "D:\\Octop-electron";
const repoFile = (relative) => `${repoRoot}\\${relative.replace(/\//g, "\\")}`;
const verdictOf = (relative) => classifyRelative(relative);
const absoluteVerdictOf = (relative) => classifyPath(repoFile(relative), { repoRoot });

// --- which writes restart -------------------------------------------------

test("shell sources restart: main, preload, shared, renderer", () => {
  const paths = [
    "desktop/src/main/index.ts",
    "desktop/src/main/windows/early-window.ts",
    "desktop/src/preload/index.ts",
    "desktop/src/shared/ipc-contract.ts",
    "desktop/src/renderer/vite.config.ts",
    "desktop/src/renderer/src/App.tsx",
    "desktop/src/main/dev/dashboard-dev-server.ts",
  ];
  for (const path of paths) {
    assert.equal(verdictOf(path), "restart", path);
    assert.equal(absoluteVerdictOf(path), "restart", path);
  }
});

test("non-TypeScript shell assets restart too, since they ship in the same build", () => {
  for (const path of [
    "desktop/src/renderer/index.html",
    "desktop/src/renderer/styles/main.less",
    "desktop/src/renderer/assets/logo.svg",
    "desktop/src/main/config.json",
  ]) {
    assert.equal(verdictOf(path), "restart", path);
  }
});

// --- which writes hot-reload ---------------------------------------------

test("dashboard source is Vite HMR, never a restart", () => {
  for (const path of [
    "dashboard/src/App.tsx",
    "dashboard/src/components/LocalRemakeEditor.tsx",
    "dashboard/vite.config.ts",
    "dashboard/index.html",
  ]) {
    assert.equal(verdictOf(path), "hmr", path);
    assert.equal(absoluteVerdictOf(path), "hmr", path);
  }
});

// --- which writes are dropped --------------------------------------------

test("build output, dependencies, logs and runtime state are ignored", () => {
  const ignored = [
    "desktop/src/out/main/index.js",
    "desktop/src/out/preload/index.js",
    "desktop/src/out/renderer/index.html",
    "desktop/src/node_modules/electron/dist/electron.exe",
    "desktop/src/node_modules/.vite/deps/react.js",
    "desktop/node_modules/x/index.js",
    "dashboard/node_modules/vite/bin/vite.js",
    "dashboard/dist/index.html",
    "logs/desktop.log",
    "logs/vite.log",
    ".octop/portable/packages/octop/__init__.py",
    "desktop/src/release/win-unpacked/Octop.exe",
    ".git/index",
  ];
  for (const path of ignored) {
    assert.equal(verdictOf(path), "ignore", path);
    assert.equal(absoluteVerdictOf(path), "ignore", path);
  }
});

test("editor leftovers and files with no known extension are ignored", () => {
  for (const path of [
    "desktop/src/main/.index.ts.swp",
    "desktop/src/main/index.ts~",
    "desktop/src/main/index.ts.tmp",
    "desktop/src/main/index",
    "README.md",
  ]) {
    assert.equal(verdictOf(path), "ignore", path);
  }
});

test("a path outside the repository never matches", () => {
  assert.equal(classifyPath("C:\\Users\\me\\notes.ts", { repoRoot }), "ignore");
  assert.equal(classifyPath("D:\\Octop-electron-backup\\desktop\\src\\main\\index.ts", { repoRoot: "D:\\Other" }), "ignore");
});

test("repository root matching is case-insensitive", () => {
  assert.equal(
    classifyPath("d:\\octop-electron\\desktop\\src\\main\\index.ts", { repoRoot: "D:\\Octop-Electron" }),
    "restart",
  );
});

test("extra ignored directories can be added per machine", () => {
  const segments = ["desktop", "src", "main", "vendor-sdk", "index.ts"];
  assert.equal(isIgnored(segments, { ignoredDirs: ["vendor-sdk"] }), true);
  assert.equal(isIgnored(segments), false);
});

// --- watcher roots --------------------------------------------------------

test("watch roots cover the four shell source trees plus the dashboard", () => {
  assert.deepEqual(watchRoots(), [
    "desktop/src/main",
    "desktop/src/preload",
    "desktop/src/shared",
    "desktop/src/renderer",
    "dashboard",
  ]);
});

test("every watch root is itself watchable and every restart root classifies as restart", () => {
  for (const root of watchRoots()) {
    assert.equal(isIgnored(root.split("/")), false, root);
  }
  for (const root of ["main", "preload", "shared", "renderer"]) {
    assert.equal(verdictOf(`desktop/src/${root}/index.ts`), "restart", root);
  }
});

// --- debounce -------------------------------------------------------------

function fakeTimer() {
  const timers = new Map();
  let next = 1;
  return {
    clock: {
      setTimeout(fn, ms) {
        const id = next++;
        timers.set(id, { fn, ms });
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
    get pending() {
      return timers.size;
    },
    get delay() {
      return [...timers.values()][0]?.ms;
    },
    run() {
      const jobs = [...timers.entries()];
      timers.clear();
      for (const [, job] of jobs) job.fn();
    },
  };
}

test("a burst of writes collapses into a single debounced rebuild", () => {
  const timer = fakeTimer();
  const fired = [];
  const debouncer = createDebouncer({ timer: timer.clock, onFire: (batch) => fired.push(batch) });

  for (let index = 0; index < 10; index += 1) {
    debouncer.schedule(`desktop/src/main/index.ts#${index}`);
  }
  assert.equal(debouncer.pendingCount, 10);
  assert.equal(timer.pending, 1, "one armed timer for the whole burst");
  assert.equal(fired.length, 0, "nothing fires while saves keep coming");

  timer.run();
  assert.equal(fired.length, 1);
  assert.equal(fired[0].length, 10, "the batch keeps every write for the log line");
  assert.equal(debouncer.armed, false);
});

test("the debounce window restarts on each write instead of firing on the first", () => {
  const timer = fakeTimer();
  const debouncer = createDebouncer({ timer: timer.clock, debounceMs: 1500, onFire: () => {} });
  debouncer.schedule("a");
  assert.equal(timer.delay, 1500);
  debouncer.schedule("b");
  assert.equal(debouncer.armed, true);
  assert.equal(timer.pending, 1);
});

test("cancel drops the pending batch so a shutdown cannot start a rebuild", () => {
  const timer = fakeTimer();
  const fired = [];
  const debouncer = createDebouncer({ timer: timer.clock, onFire: (batch) => fired.push(batch) });
  debouncer.schedule("a");
  debouncer.cancel();
  assert.equal(debouncer.armed, false);
  assert.equal(timer.pending, 0);
  timer.run();
  assert.deepEqual(fired, []);
});

test("flushNow fires immediately and reports how many writes it carried", () => {
  const timer = fakeTimer();
  const fired = [];
  const debouncer = createDebouncer({ timer: timer.clock, onFire: (batch) => fired.push(batch) });
  debouncer.schedule("a");
  debouncer.schedule("b");
  assert.equal(debouncer.flushNow(), 2);
  assert.equal(fired.length, 1);
  assert.equal(debouncer.armed, false);
});

test("the default debounce stays inside the 1-2 s window the Issue asks for", () => {
  assert.ok(DEFAULT_DEBOUNCE_MS >= 1000 && DEFAULT_DEBOUNCE_MS <= 2000, String(DEFAULT_DEBOUNCE_MS));
});

test("createDebouncer rejects a missing callback and a non-positive window", () => {
  assert.throws(() => createDebouncer({}), TypeError);
  assert.throws(() => createDebouncer({ onFire() {}, debounceMs: 0 }), TypeError);
});
