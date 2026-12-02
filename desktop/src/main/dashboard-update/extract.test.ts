/**
 * The allow-list is the one gate that can reject a whole release (§9).
 *
 * Every case here is about a *real* build artefact rather than a hypothetical:
 * `src/octop/dashboard/` is the exact tree the desktop package ships, and a
 * single unlisted extension inside it makes `inspectEntries` refuse the archive
 * before a byte is written. That failure is silent to the user and fatal to the
 * rollout, so it is pinned against the source tree instead of a fixture.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DASHBOARD_ALLOWED_EXTENSIONS,
  DASHBOARD_FORBIDDEN_EXTENSIONS,
  DashboardExtractError,
  entryExtension,
  inspectEntries,
  normalizeEntryName,
} from "./extract";

/** The built dashboard tree, relative to this file (`desktop/src/main/dashboard-update`). */
const HERE = dirname(fileURLToPath(import.meta.url));
const DASHBOARD_ARTIFACT = resolve(HERE, "../../../../src/octop/dashboard");

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
}

/** Extensions present in the built dashboard tree; empty when it was never built. */
function artifactExtensions(): string[] {
  if (!existsSync(join(DASHBOARD_ARTIFACT, "index.html"))) return [];
  const files: string[] = [];
  walk(DASHBOARD_ARTIFACT, files);
  return [...new Set(files.map((file) => extname(basename(file)).toLowerCase()))].filter(Boolean).sort();
}

function entry(name: string, size = 1) {
  return { entryName: name, header: { attr: 0, size } };
}

describe("dashboard bundle allow-list", () => {
  it("accepts the mascot animation and monaco nls extensions", () => {
    // Both are real build output; a bundle without them in the list can never
    // be activated.
    assert.ok(DASHBOARD_ALLOWED_EXTENSIONS.includes(".webm"));
    assert.ok(DASHBOARD_ALLOWED_EXTENSIONS.includes(".ts"));
    assert.doesNotThrow(() =>
      inspectEntries([entry("assets/octop-mascot-peek.webm"), entry("assets/nls.d.ts"), entry("index.html")]),
    );
  });

  it("covers every extension the dashboard build emits", (t) => {
    const extensions = artifactExtensions();
    if (extensions.length === 0) {
      // A checkout without `npm run build` has no artefact to compare against;
      // CI builds before running this suite, so the gap is local-only.
      t.skip(`no dashboard build artefact at ${DASHBOARD_ARTIFACT}`);
      return;
    }
    const uncovered = extensions.filter((ext) => !DASHBOARD_ALLOWED_EXTENSIONS.includes(ext));
    assert.deepEqual(
      uncovered,
      [],
      `dashboard build emits extensions the shell would reject: ${uncovered.join(", ")}`,
    );
    assert.deepEqual(
      extensions.filter((ext) => DASHBOARD_FORBIDDEN_EXTENSIONS.includes(ext)),
      [],
      "the build must never emit a forbidden (executable) extension",
    );
  });

  it("rejects the archive when a single entry is not allowed", () => {
    assert.throws(
      () => inspectEntries([entry("index.html"), entry("assets/app.wasm")]),
      (err: unknown) => err instanceof DashboardExtractError && err.reason === "extension",
    );
  });

  it("rejects executables even though they are not on the allow-list", () => {
    assert.throws(
      () => inspectEntries([entry("index.html"), entry("setup.exe")]),
      (err: unknown) => err instanceof DashboardExtractError && err.entry === "setup.exe",
    );
  });
});

describe("dashboard bundle entry names", () => {
  it("normalizes separators and trailing slashes", () => {
    assert.equal(normalizeEntryName("\\assets\\app.js"), "assets/app.js");
    assert.equal(normalizeEntryName("/assets/"), "assets");
  });

  it("reads the extension case-insensitively", () => {
    assert.equal(entryExtension("assets/App.JS"), ".js");
    assert.equal(entryExtension("assets"), "");
  });
});
