import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  bundledActive,
  contractCompatible,
  readBuildInfo,
  resolveActiveDashboard,
  shouldAutoCheck,
} from "./resolver";
import { activate, readState, versionDir, writeState, emptyState } from "./state";

const dirs: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "octop-dashboard-resolve-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Materialize a plausible front-end directory. */
function makeFrontend(dir: string, options: { version?: string; contract?: number; index?: boolean; info?: boolean } = {}) {
  const { version, contract = 3, index = true, info = true } = options;
  mkdirSync(dir, { recursive: true });
  if (index) writeFileSync(join(dir, "index.html"), "<!doctype html>");
  if (info && version) {
    writeFileSync(join(dir, "build-info.json"), JSON.stringify({ version, contractVersion: contract }));
  }
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "assets", "index.js"), "console.log(1)");
}

const bundledDir = () => {
  const dir = join(tempRoot(), "bundled");
  makeFrontend(dir);
  return dir;
};

describe("readBuildInfo", () => {
  it("reads version and contract", () => {
    const dir = join(tempRoot(), "fe");
    makeFrontend(dir, { version: "0.4.3", contract: 3 });
    assert.deepEqual(readBuildInfo(dir), { version: "0.4.3", contractVersion: 3, builtAt: undefined });
  });

  it("returns null for a missing or malformed file", () => {
    const dir = join(tempRoot(), "fe");
    mkdirSync(dir, { recursive: true });
    assert.equal(readBuildInfo(dir), null);
    writeFileSync(join(dir, "build-info.json"), "{oops");
    assert.equal(readBuildInfo(dir), null);
    writeFileSync(join(dir, "build-info.json"), JSON.stringify({ version: "1.0.0" }));
    assert.equal(readBuildInfo(dir), null);
  });
});

describe("contractCompatible", () => {
  it("accepts a shell inside the declared range", () => {
    assert.equal(contractCompatible(3, 3), true);
    assert.equal(contractCompatible(2, 3, { min: 2, max: 4 }), true);
  });

  it("rejects a shell outside the declared range", () => {
    assert.equal(contractCompatible(4, 3), false);
    assert.equal(contractCompatible(1, 3, { min: 1, max: 2 }), false);
  });
});

describe("resolveActiveDashboard", () => {
  it("uses the bundled copy when there is no state", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.deepEqual(active, bundledActive(bundled));
    assert.equal(active.dir, bundled);
  });

  it("uses the activated version when every check passes", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    makeFrontend(versionDir(root, "stable", "0.4.3"), { version: "0.4.3" });
    writeState(root, activate(null, "stable", { version: "0.4.3", contractVersion: 3, activatedAt: "2026-12-02T00:00:00Z" }));

    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "hot");
    assert.equal(active.version, "0.4.3");
    assert.equal(active.dir, versionDir(root, "stable", "0.4.3"));
  });

  it("falls back and invalidates active when the directory was deleted", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    writeState(root, activate(null, "stable", { version: "0.4.3", contractVersion: 3, activatedAt: "2026-12-02T00:00:00Z" }));

    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "bundled");
    assert.equal(active.reason, "missing");
    const state = readState(root);
    assert.equal(state?.active, null);
    assert.equal(state?.consecutiveFailures, 1);
  });

  it("falls back when index.html is missing", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    makeFrontend(versionDir(root, "stable", "0.4.3"), { version: "0.4.3", index: false });
    writeState(root, activate(null, "stable", { version: "0.4.3", contractVersion: 3, activatedAt: "2026-12-02T00:00:00Z" }));

    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "bundled");
    assert.equal(active.reason, "no index.html");
    assert.equal(readState(root)?.active, null);
  });

  it("falls back when the build info names another version than state.json", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    makeFrontend(versionDir(root, "stable", "0.4.3"), { version: "0.4.2" });
    writeState(root, activate(null, "stable", { version: "0.4.3", contractVersion: 3, activatedAt: "2026-12-02T00:00:00Z" }));

    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "bundled");
    assert.match(String(active.reason), /build-info version/);
  });

  it("falls back when the front-end contract does not match the shell", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    makeFrontend(versionDir(root, "stable", "0.4.3"), { version: "0.4.3", contract: 4 });
    writeState(root, activate(null, "stable", { version: "0.4.3", contractVersion: 4, activatedAt: "2026-12-02T00:00:00Z" }));

    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "bundled");
    assert.match(String(active.reason), /contract 4 != shell 3/);
  });

  it("does not write when persist is false", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    const state = activate(null, "stable", { version: "0.4.3", contractVersion: 3, activatedAt: "2026-12-02T00:00:00Z" });
    writeState(root, state);

    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3, persist: false });
    assert.equal(active.source, "bundled");
    assert.deepEqual(readState(root), state);
  });

  it("accepts a hand-placed directory that carries no build-info.json", () => {
    const bundled = bundledDir();
    const root = tempRoot();
    makeFrontend(versionDir(root, "stable", "9.9.9"), { info: false });
    writeState(root, activate(null, "stable", { version: "9.9.9", contractVersion: 3, activatedAt: "2026-12-02T00:00:00Z" }));

    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "hot");
    assert.equal(active.version, "9.9.9");
  });
});

describe("shouldAutoCheck", () => {
  const interval = 24 * 60 * 60 * 1000;
  const now = new Date("2026-12-02T12:00:00Z");

  it("checks when nothing was ever recorded", () => {
    assert.equal(shouldAutoCheck(null, now, interval), true);
  });

  it("skips inside the 24 hour window", () => {
    const state = { ...emptyState(), lastCheckAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString() };
    assert.equal(shouldAutoCheck(state, now, interval), false);
  });

  it("checks again once the window elapsed", () => {
    const state = { ...emptyState(), lastCheckAt: new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString() };
    assert.equal(shouldAutoCheck(state, now, interval), true);
  });

  it("stays off once two updates failed in a row", () => {
    const state = { ...emptyState(), consecutiveFailures: 2 };
    assert.equal(shouldAutoCheck(state, now, interval), false);
  });
});
