import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import AdmZip from "adm-zip";

import { DashboardUpdateManager, CHECK_INTERVAL_MS, type CheckOutcome } from "./manager";
import { resolveActiveDashboard } from "./resolver";
import { activate, readState, versionDir, writeState } from "./state";
import type { DashboardFetch } from "./download";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "octop-dashboard-manager-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const BUNDLED = "<!doctype html><title>bundled</title>";

/** A minimal front-end bundle as a zip buffer. */
function frontendZip(entries: Record<string, string> = { "index.html": "<!doctype html><title>hot</title>" }): Buffer {
  const zip = new AdmZip();
  for (const [name, data] of Object.entries(entries)) zip.addFile(name, Buffer.from(data));
  return zip.toBuffer();
}

/**
 * A zip that really carries `../` in an entry name.
 *
 * `adm-zip`'s `addFile` normalizes the name away, so the raw entry is patched in
 * after the archive is written — this is the archive a hostile (or broken)
 * build server would hand us.
 */
function traversalZip(entries: Record<string, string>, evilName: string, evilData: string): Buffer {
  const zip = new AdmZip();
  for (const [name, data] of Object.entries(entries)) zip.addFile(name, Buffer.from(data));
  zip.addFile("evil.js", Buffer.from(evilData));
  const buffer = zip.toBuffer();
  const replaced = buffer
    .toString("latin1")
    .replace(/evil\.js/g, evilName.padEnd(evilName.length, " ").slice(0, "evil.js".length));
  return Buffer.from(replaced, "latin1");
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

const ZIP_URL = "https://ocbot.example.test/api/desktop/dashboard/0.4.3.zip";

function manifestBody(overrides: Record<string, unknown> = {}, zipBytes?: Buffer) {
  return {
    channel: "stable",
    version: "0.4.3",
    minContract: 3,
    maxContract: 3,
    zip: {
      url: ZIP_URL,
      sha256: sha256(zipBytes ?? frontendZip()),
      bytes: (zipBytes ?? frontendZip()).length,
    },
    ...overrides,
  };
}

/** Routes the manifest and the zip to canned responses. */
function fakeFetch(options: {
  manifest?: unknown;
  manifestStatus?: number;
  zipBytes?: Buffer;
  manifestError?: Error;
  onRequest?: (url: string) => void;
}): DashboardFetch {
  return async (url: string) => {
    options.onRequest?.(url);
    if (url.includes("dashboard-manifest")) {
      if (options.manifestError) throw options.manifestError;
      const status = options.manifestStatus ?? 200;
      return new Response(JSON.stringify(options.manifest ?? {}), { status });
    }
    const bytes = options.zipBytes ?? frontendZip();
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-length": String(bytes.length) },
    });
  };
}

function manager(options: Partial<ConstructorParameters<typeof DashboardUpdateManager>[0]> = {}) {
  const root = options.root ?? tempDir();
  return new DashboardUpdateManager({
    root,
    backendBase: "https://ocbot.example.test/videogen",
    contractVersion: 3,
    fetchImpl: fakeFetch({ manifest: manifestBody() }),
    ...options,
  });
}

describe("DashboardUpdateManager — up-to-date and quiet paths", () => {
  it("A1: an equal version updates nothing and logs up-to-date", async () => {
    const root = tempDir();
    writeState(root, activate(null, "stable", { version: "0.4.3", contractVersion: 3, activatedAt: "2026-12-01T00:00:00Z" }));
    const lines: string[] = [];
    const outcome = await manager({ root, log: (line) => lines.push(line) }).checkNow();
    assert.deepEqual(outcome, { status: "up-to-date", version: "0.4.3" });
    assert.ok(lines.some((line) => line.includes("up-to-date")));
    assert.equal(existsSync(versionDir(root, "stable", "0.4.3")), false);
  });

  it("A12: the kill switch sends no request at all", async () => {
    const requests: string[] = [];
    const root = tempDir();
    const outcome = await manager({
      root,
      autoUpdate: false,
      fetchImpl: fakeFetch({ manifest: manifestBody(), onRequest: (url) => requests.push(url) }),
    }).autoCheck();
    assert.deepEqual(outcome, { status: "disabled" });
    assert.deepEqual(requests, []);
  });

  it("A5: an unreachable manifest is a silent skip, not a failure", async () => {
    const root = tempDir();
    const lines: string[] = [];
    const outcome = await manager({
      root,
      log: (line) => lines.push(line),
      fetchImpl: fakeFetch({ manifestError: new Error("getaddrinfo ENOTFOUND") }),
    }).checkNow();
    assert.equal(outcome.status, "up-to-date");
    assert.ok(lines.some((line) => line.includes("manifest unavailable")));
    assert.equal(readState(root)?.consecutiveFailures, 0);
  });

  it("treats a 5xx manifest as 'nothing to do'", async () => {
    const root = tempDir();
    const outcome = await manager({ root, fetchImpl: fakeFetch({ manifestStatus: 503 }) }).checkNow();
    assert.equal(outcome.status, "up-to-date");
    assert.equal(readState(root)?.consecutiveFailures, 0);
  });

  it("skips a check inside the 24 hour window", async () => {
    const root = tempDir();
    const now = new Date("2026-12-02T12:00:00Z");
    writeState(root, {
      schema: 1,
      channel: "stable",
      active: null,
      previous: null,
      consecutiveFailures: 0,
      lastCheckAt: new Date(now.getTime() - 60_000).toISOString(),
    });
    const outcome = await manager({ root, now: () => now }).autoCheck();
    assert.deepEqual(outcome, { status: "not-due" });
  });

  it("A10: stops auto-checking after two consecutive failures", async () => {
    const root = tempDir();
    writeState(root, {
      schema: 1,
      channel: "stable",
      active: null,
      previous: null,
      consecutiveFailures: 2,
      lastCheckAt: "2026-01-01T00:00:00Z",
    });
    const outcome = await manager({ root }).autoCheck();
    assert.deepEqual(outcome, { status: "suspended" });
  });

  it("A10: a manual check still runs after the auto check was suspended", async () => {
    const root = tempDir();
    writeState(root, {
      schema: 1,
      channel: "stable",
      active: null,
      previous: null,
      consecutiveFailures: 5,
      lastCheckAt: new Date().toISOString(),
    });
    const outcome = await manager({ root }).checkNow();
    assert.equal(outcome.status, "updated");
  });
});

describe("DashboardUpdateManager — activation", () => {
  it("A2: downloads, verifies, extracts and activates the new version", async () => {
    const root = tempDir();
    const outcome = await manager({ root }).checkNow();
    assert.deepEqual(outcome, { status: "updated", version: "0.4.3" });

    const dir = versionDir(root, "stable", "0.4.3");
    assert.equal(existsSync(join(dir, "index.html")), true);
    // The pin written by the shell keeps the next boot's contract check honest.
    const info = JSON.parse(readFileSync(join(dir, "build-info.json"), "utf8"));
    assert.equal(info.version, "0.4.3");
    assert.equal(info.contractVersion, 3);

    const state = readState(root);
    assert.equal(state?.active?.version, "0.4.3");
    assert.equal(state?.consecutiveFailures, 0);
  });

  it("A2: the next boot switches to the hot directory and keeps two versions", async () => {
    const root = tempDir();
    writeState(root, activate(null, "stable", { version: "0.4.2", contractVersion: 3, activatedAt: "2026-12-01T00:00:00Z" }));
    mkdirSync(versionDir(root, "stable", "0.4.2"), { recursive: true });
    writeFileSync(join(versionDir(root, "stable", "0.4.2"), "index.html"), BUNDLED);

    const outcome = await manager({
      root,
      fetchImpl: fakeFetch({ manifest: manifestBody({ version: "0.4.3" }) }),
    }).checkNow();
    assert.equal(outcome.status, "updated");

    const bundled = join(tempDir(), "bundled");
    mkdirSync(bundled, { recursive: true });
    writeFileSync(join(bundled, "index.html"), BUNDLED);
    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "hot");
    assert.equal(active.version, "0.4.3");
    assert.equal(readState(root)?.previous?.version, "0.4.2");
    // Q3: only active + previous survive on disk.
    assert.deepEqual(readdirSync(join(root, "stable")).sort(), ["0.4.2", "0.4.3"]);
  });

  it("Q3: prunes versions older than previous", async () => {
    const root = tempDir();
    for (const version of ["0.4.0", "0.4.1", "0.4.2"]) {
      mkdirSync(versionDir(root, "stable", version), { recursive: true });
      writeFileSync(join(versionDir(root, "stable", version), "index.html"), BUNDLED);
    }
    writeState(root, activate(null, "stable", { version: "0.4.2", contractVersion: 3, activatedAt: "2026-12-01T00:00:00Z" }));
    await manager({ root, fetchImpl: fakeFetch({ manifest: manifestBody({ version: "0.4.3" }) }) }).checkNow();
    assert.deepEqual(readdirSync(join(root, "stable")).sort(), ["0.4.2", "0.4.3"]);
  });

  it("strips a single wrapper directory inside the zip", async () => {
    const root = tempDir();
    const zip = frontendZip({ "build/index.html": "<!doctype html><title>wrapped</title>" });
    const outcome = await manager({ root, fetchImpl: fakeFetch({ manifest: manifestBody({}, zip), zipBytes: zip }) }).checkNow();
    assert.equal(outcome.status, "updated");
    assert.equal(existsSync(join(versionDir(root, "stable", "0.4.3"), "index.html")), true);
  });

  it("is idempotent: activating the same version twice leaves one directory", async () => {
    const root = tempDir();
    await manager({ root }).checkNow();
    const state = readState(root);
    rmSync(join(root, "x"), { force: true });
    // Re-run with the same manifest: version equals active, so it is up-to-date.
    const again = await manager({ root }).checkNow();
    assert.equal(again.status, "up-to-date");
    assert.deepEqual(readState(root)?.active, state?.active);
    assert.deepEqual(readdirSync(join(root, "stable")), ["0.4.3"]);
  });

  it("leaves no staging or download litter behind", async () => {
    const root = tempDir();
    await manager({ root }).checkNow();
    const leftovers = readdirSync(root).filter((name) => name.startsWith("."));
    assert.deepEqual(leftovers, []);
  });
});

describe("DashboardUpdateManager — failure matrix", () => {
  it("A3: a sha256 mismatch deletes the file, counts a failure and activates nothing", async () => {
    const root = tempDir();
    const lines: string[] = [];
    const body = manifestBody({ zip: { url: ZIP_URL, sha256: "b".repeat(64), bytes: 10 } });
    const outcome = await manager({ root, log: (line) => lines.push(line), fetchImpl: fakeFetch({ manifest: body }) }).checkNow();

    assert.equal(outcome.status, "failed");
    assert.match(String(outcome.status === "failed" ? outcome.detail : ""), /sha256 mismatch/);
    assert.ok(lines.some((line) => line.includes("sha256 mismatch")));
    assert.equal(existsSync(join(root, ".download-0.4.3.zip")), false);
    assert.equal(readState(root)?.active, null);
    assert.equal(readState(root)?.consecutiveFailures, 1);
  });

  it("A4: a contract mismatch downloads nothing and is reported for the settings page", async () => {
    const root = tempDir();
    const requests: string[] = [];
    const body = manifestBody({ minContract: 4, maxContract: 4 });
    const outcome = await manager({
      root,
      fetchImpl: fakeFetch({ manifest: body, onRequest: (url) => requests.push(url) }),
    }).checkNow();

    assert.equal(outcome.status, "contract-mismatch");
    assert.deepEqual(requests.filter((url) => url.endsWith(".zip")), []);
    // Not a failure: the bundle is fine, this shell is simply too old (§7).
    assert.notEqual(readState(root)?.consecutiveFailures, 1);
    assert.equal(existsSync(versionDir(root, "stable", "0.4.3")), false);
  });

  it("A4: a manifest without sha256 is never downloaded", async () => {
    const root = tempDir();
    const requests: string[] = [];
    const body = manifestBody({ zip: { url: ZIP_URL, bytes: 10 } });
    const outcome = await manager({
      root,
      fetchImpl: fakeFetch({ manifest: body, onRequest: (url) => requests.push(url) }),
    }).checkNow();

    assert.equal(outcome.status, "failed");
    assert.deepEqual(requests.filter((url) => url.includes(".zip")), []);
  });

  it("A7: a zip with a traversal entry is rejected whole", async () => {
    const root = tempDir();
    const zip = traversalZip({ "index.html": BUNDLED }, "../evil.js", "alert(1)");
    const outcome = await manager({ root, fetchImpl: fakeFetch({ manifest: manifestBody({}, zip), zipBytes: zip }) }).checkNow();

    assert.equal(outcome.status, "failed");
    assert.match(String(outcome.status === "failed" ? outcome.detail : ""), /unsafe entry/);
    assert.equal(existsSync(join(root, "..", "evil.js")), false);
    assert.equal(existsSync(join(root, "evil.js")), false);
    assert.equal(existsSync(versionDir(root, "stable", "0.4.3")), false);
  });

  it("A8: a zip containing an executable is rejected whole", async () => {
    const root = tempDir();
    const zip = frontendZip({ "index.html": BUNDLED, "setup.exe": "MZ" });
    const outcome = await manager({ root, fetchImpl: fakeFetch({ manifest: manifestBody({}, zip), zipBytes: zip }) }).checkNow();

    assert.equal(outcome.status, "failed");
    assert.match(String(outcome.status === "failed" ? outcome.detail : ""), /forbidden extension/);
    assert.equal(existsSync(versionDir(root, "stable", "0.4.3")), false);
  });

  it("rejects a zip whose only file has a disallowed extension", async () => {
    const root = tempDir();
    const zip = frontendZip({ "index.html": BUNDLED, "payload.wasm": "00" });
    const outcome = await manager({ root, fetchImpl: fakeFetch({ manifest: manifestBody({}, zip), zipBytes: zip }) }).checkNow();
    assert.equal(outcome.status, "failed");
  });

  it("A9: a bundle without index.html fails staging verification", async () => {
    const root = tempDir();
    const zip = frontendZip({ "assets/index.js": "console.log(1)" });
    const outcome = await manager({ root, fetchImpl: fakeFetch({ manifest: manifestBody({}, zip), zipBytes: zip }) }).checkNow();
    assert.equal(outcome.status, "failed");
    assert.match(String(outcome.status === "failed" ? outcome.detail : ""), /no index\.html/);
    assert.equal(existsSync(join(root, ".staging-0.4.3")), false);
  });

  it("A10: two failing checks in a row suspend the automatic check", async () => {
    const root = tempDir();
    const body = manifestBody({ zip: { url: ZIP_URL, sha256: "c".repeat(64), bytes: 1 } });
    await manager({ root, fetchImpl: fakeFetch({ manifest: body }) }).checkNow();
    await manager({ root, fetchImpl: fakeFetch({ manifest: body }) }).checkNow();
    assert.equal(readState(root)?.consecutiveFailures, 2);
    const suspended = await manager({ root, fetchImpl: fakeFetch({ manifest: body }) }).autoCheck();
    assert.deepEqual(suspended, { status: "suspended" });
  });

  it("A6: keeps the previously activated version usable after a failed update", async () => {
    const root = tempDir();
    mkdirSync(versionDir(root, "stable", "0.4.2"), { recursive: true });
    writeFileSync(join(versionDir(root, "stable", "0.4.2"), "index.html"), BUNDLED);
    writeState(root, activate(null, "stable", { version: "0.4.2", contractVersion: 3, activatedAt: "2026-12-01T00:00:00Z" }));

    const body = manifestBody({ version: "0.4.3", zip: { url: ZIP_URL, sha256: "d".repeat(64), bytes: 1 } });
    await manager({ root, fetchImpl: fakeFetch({ manifest: body }) }).checkNow();

    const bundled = join(tempDir(), "bundled");
    mkdirSync(bundled, { recursive: true });
    const active = resolveActiveDashboard({ bundled, root, contractVersion: 3 });
    assert.equal(active.source, "hot");
    assert.equal(active.version, "0.4.2");
  });

  it("never throws out of the promise, whatever the fetch does", async () => {
    const root = tempDir();
    const throwing: DashboardFetch = async () => {
      throw new Error("boom");
    };
    const outcome: CheckOutcome = await manager({ root, fetchImpl: throwing }).checkNow();
    assert.ok(outcome.status === "up-to-date" || outcome.status === "failed");
  });

  it("coalesces concurrent checks into one request", async () => {
    const root = tempDir();
    let manifestRequests = 0;
    const m = manager({
      root,
      fetchImpl: fakeFetch({
        manifest: manifestBody(),
        onRequest: (url) => {
          if (url.includes("dashboard-manifest")) manifestRequests += 1;
        },
      }),
    });
    await Promise.all([m.checkNow(), m.checkNow(), m.checkNow()]);
    assert.equal(manifestRequests, 1);
  });

  it("uses the check interval constant the doc asks for", () => {
    assert.equal(CHECK_INTERVAL_MS, 24 * 60 * 60 * 1000);
  });
});
