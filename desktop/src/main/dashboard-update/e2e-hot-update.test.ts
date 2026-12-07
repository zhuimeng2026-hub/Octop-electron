/**
 * End-to-end test of the Dashboard hot-update path (§12 A1–A12 subset).
 *
 * The unit tests in this folder each cover one piece: the manifest parser,
 * the state machine, the extractor. This one wires them together the way the
 * shell does — a local HTTP server plays the backend (it serves the manifest
 * and the zip the manifest points at), and the real DashboardUpdateManager
 * does fetch → sha256 verify → extract → atomic activate against a scratch
 * OCTOP_HOME.
 *
 * Nothing here mocks the manager itself: if the chain breaks, the bundle must
 * not activate.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { crc32 } from "node:zlib";
import AdmZip from "adm-zip";

import { DashboardUpdateManager } from "./manager";
import { readState } from "./state";
import { resolveActiveDashboard } from "./resolver";

const CONTRACT = 3;

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "octop-hot-e2e-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * A zip with one entry whose name is exactly `../evil.js`.
 *
 * adm-zip normalises such a name on the way in, so the malicious archive is
 * written byte by byte: only the local header and the central directory carry
 * the name, and the two agree — which is what a real zip-slip payload looks
 * like.
 */
function makeEvilZip(): Buffer {
  const name = Buffer.from("../evil.js", "utf8");
  const data = Buffer.from("boom", "utf8");
  const crc = crc32(data) >>> 0;

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);

  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt32LE(crc, 16);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(name.length, 28);
  cd.writeUInt32LE(0, 42);

  const central = Buffer.concat([cd, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);

  return Buffer.concat([local, name, data, central, end]);
}

/** A well-formed front-end bundle. */
function makeBundleZip(): Buffer {
  const zip = new AdmZip();
  zip.addFile("index.html", Buffer.from("<!doctype html><title>hot bundle</title>"));
  zip.addFile("assets/app.js", Buffer.from("console.log('hot');"));
  return zip.toBuffer();
}

interface Backend {
  base: string;
  state: { manifest: unknown; bundle: Buffer };
  close: () => void;
}

/** A backend stand-in. `manifest` and `bundle` are read per request. */
async function startBackend(): Promise<Backend> {
  const state: Backend["state"] = { manifest: null, bundle: Buffer.alloc(0) };
  const server: Server = createServer((req, res) => {
    if (req.url?.startsWith("/api/desktop/dashboard-manifest")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(state.manifest));
      return;
    }
    if (req.url?.startsWith("/api/desktop/dashboard-bundle/")) {
      res.writeHead(200, { "content-type": "application/zip" });
      res.end(state.bundle);
      return;
    }
    res.writeHead(404);
    res.end("nope");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    state,
    close: () => server.close(),
  };
}

describe("dashboard hot update, end to end", () => {
  it("downloads, verifies and activates a published bundle (A2)", async () => {
    const backend = await startBackend();
    const bundle = makeBundleZip();
    backend.state.bundle = bundle;
    backend.state.manifest = {
      channel: "stable",
      version: "0.5.0",
      minContract: CONTRACT,
      maxContract: CONTRACT,
      publishedAt: new Date().toISOString(),
      notes: "e2e",
      zip: {
        url: `${backend.base}/api/desktop/dashboard-bundle/stable/0.5.0`,
        sha256: sha256(bundle),
        bytes: bundle.length,
      },
    };

    const root = tempDir();
    const manager = new DashboardUpdateManager({
      root,
      backendBase: backend.base,
      contractVersion: CONTRACT,
    });

    const outcome = await manager.checkNow();
    assert.equal(outcome.status, "updated");

    const state = readState(root);
    assert.equal(state?.active?.version, "0.5.0");
    assert.equal(state?.previous, null);
    assert.equal(state?.consecutiveFailures, 0);
    assert.ok(existsSync(join(root, "stable", "0.5.0", "index.html")));
    assert.ok(existsSync(join(root, "stable", "0.5.0", "build-info.json")));

    backend.close();
  });

  it("keeps the previous version active when the digest does not match (A3)", async () => {
    const backend = await startBackend();
    const bundle = makeBundleZip();
    backend.state.bundle = bundle;
    backend.state.manifest = {
      channel: "stable",
      version: "0.5.0",
      minContract: CONTRACT,
      maxContract: CONTRACT,
      publishedAt: null,
      notes: null,
      zip: {
        url: `${backend.base}/api/desktop/dashboard-bundle/stable/0.5.0`,
        sha256: sha256(bundle),
        bytes: bundle.length,
      },
    };

    const root = tempDir();
    const manager = new DashboardUpdateManager({
      root,
      backendBase: backend.base,
      contractVersion: CONTRACT,
    });
    await manager.checkNow();

    // Publish a newer version whose bytes do not match the promised digest.
    const tampered = Buffer.concat([bundle, Buffer.from("tampered")]);
    backend.state.bundle = tampered;
    backend.state.manifest = {
      channel: "stable",
      version: "0.6.0",
      minContract: CONTRACT,
      maxContract: CONTRACT,
      publishedAt: null,
      notes: null,
      zip: {
        url: `${backend.base}/api/desktop/dashboard-bundle/stable/0.6.0`,
        sha256: sha256(bundle), // promises the clean bytes
        bytes: tampered.length,
      },
    };

    const outcome = await manager.checkNow();
    assert.equal(outcome.status, "failed");
    assert.match(String(outcome.detail), /sha256 mismatch/);
    assert.equal(readState(root)?.active?.version, "0.5.0");
    assert.ok((readState(root)?.consecutiveFailures ?? 0) >= 1);
    assert.ok(!existsSync(join(root, "stable", "0.6.0")), "no half-activated directory");

    backend.close();
  });

  it("rejects the whole archive when it carries a traversal entry (A7)", async () => {
    const backend = await startBackend();
    const evil = makeEvilZip();
    backend.state.bundle = evil;
    backend.state.manifest = {
      channel: "stable",
      version: "0.8.0",
      minContract: CONTRACT,
      maxContract: CONTRACT,
      publishedAt: null,
      notes: null,
      zip: {
        url: `${backend.base}/api/desktop/dashboard-bundle/stable/0.8.0`,
        sha256: sha256(evil),
        bytes: evil.length,
      },
    };

    const root = tempDir();
    const manager = new DashboardUpdateManager({
      root,
      backendBase: backend.base,
      contractVersion: CONTRACT,
    });

    const outcome = await manager.checkNow();
    assert.equal(outcome.status, "failed");
    assert.match(String(outcome.detail), /unsafe entry/);
    assert.equal(readState(root)?.active, null);
    assert.ok(!existsSync(join(root, "stable", "0.8.0")));

    backend.close();
  });

  it("rejects the whole archive when it carries a forbidden extension (A8)", async () => {
    const backend = await startBackend();
    const zip = new AdmZip();
    zip.addFile("index.html", Buffer.from("<!doctype html>"));
    zip.addFile("setup.exe", Buffer.from("MZ..."));
    const bytes = zip.toBuffer();
    backend.state.bundle = bytes;
    backend.state.manifest = {
      channel: "stable",
      version: "0.9.0",
      minContract: CONTRACT,
      maxContract: CONTRACT,
      publishedAt: null,
      notes: null,
      zip: {
        url: `${backend.base}/api/desktop/dashboard-bundle/stable/0.9.0`,
        sha256: sha256(bytes),
        bytes: bytes.length,
      },
    };

    const root = tempDir();
    const manager = new DashboardUpdateManager({
      root,
      backendBase: backend.base,
      contractVersion: CONTRACT,
    });

    const outcome = await manager.checkNow();
    assert.equal(outcome.status, "failed");
    assert.match(String(outcome.detail), /extension/);
    assert.equal(readState(root)?.active, null);

    backend.close();
  });

  it("falls back to the bundled copy when the active directory is gone (A6)", async () => {
    const root = tempDir();
    const bundledDir = join(root, "bundled");
    mkdirSync(bundledDir, { recursive: true });
    writeFileSync(join(bundledDir, "index.html"), "<!doctype html><title>bundled</title>");

    const resolved = resolveActiveDashboard({
      root: join(root, "dashboard"),
      bundled: bundledDir,
      contractVersion: CONTRACT,
    });

    assert.equal(resolved.source, "bundled");
    assert.equal(resolved.dir, realpathSync(bundledDir));
  });

  it("does nothing when the published version is not newer (A1)", async () => {
    const backend = await startBackend();
    const bundle = makeBundleZip();
    backend.state.bundle = bundle;
    backend.state.manifest = {
      channel: "stable",
      version: "0.5.0",
      minContract: CONTRACT,
      maxContract: CONTRACT,
      publishedAt: null,
      notes: null,
      zip: {
        url: `${backend.base}/api/desktop/dashboard-bundle/stable/0.5.0`,
        sha256: sha256(bundle),
        bytes: bundle.length,
      },
    };

    const root = tempDir();
    const manager = new DashboardUpdateManager({
      root,
      backendBase: backend.base,
      contractVersion: CONTRACT,
    });

    await manager.checkNow();
    const again = await manager.checkNow();
    assert.equal(again.status, "up-to-date");

    backend.close();
  });

  it("surfaces a contract mismatch without counting it as a failure (A4)", async () => {
    const backend = await startBackend();
    const bundle = makeBundleZip();
    backend.state.bundle = bundle;
    backend.state.manifest = {
      channel: "stable",
      version: "0.7.0",
      minContract: 99,
      maxContract: 99,
      publishedAt: null,
      notes: null,
      zip: {
        url: `${backend.base}/api/desktop/dashboard-bundle/stable/0.7.0`,
        sha256: sha256(bundle),
        bytes: bundle.length,
      },
    };

    const root = tempDir();
    const manager = new DashboardUpdateManager({
      root,
      backendBase: backend.base,
      contractVersion: CONTRACT,
    });

    const outcome = await manager.checkNow();
    assert.equal(outcome.status, "contract-mismatch");
    assert.equal(readState(root)?.consecutiveFailures ?? 0, 0);

    backend.close();
  });
});
