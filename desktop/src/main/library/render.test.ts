import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, link, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { LibraryError, type LocalAsset } from "./library-types";
import { LocalLibraryStore, storeJobOwner } from "./store";
import { jobStatus, renderLocal, resolveStream, saveLocal } from "./render";
import type { LocalRenderDeps } from "./render";
import { acquireRenderSlot, releaseRenderSlot, renderSlot } from "../video/render-slot";

const imageBytes = Buffer.from("fake-png-bytes-for-local-asset");

function asset(id: string, filename: string): LocalAsset {
  return {
    id,
    filename,
    mediaType: "image/png",
    bytes: imageBytes.length,
    sha256: createHash("sha256").update(imageBytes).digest("hex"),
    storedName: `${id}-${filename}`,
    createdAt: 1,
  };
}

function script(scenes: { asset?: string }[] = [{ asset: "cover.png" }]): string {
  return JSON.stringify({ title: "Local film", fps: 30, scenes });
}

/**
 * A fake runtime.
 *
 * The runtime ships a real `node` next to `desktop-worker.mjs`, so the fixture
 * links the running Node binary instead of faking one: a stub *script* named
 * `node.exe` cannot be spawned on Windows, and the shell would have to know
 * about `.cmd` shims.
 *
 * The stub worker mirrors the real one's contract — `--out` is the output
 * *file* for a single render and the output *directory* for a batch render —
 * so the fixture fails when the caller passes the wrong one.
 */
async function fakeRuntime(root: string, batch = false): Promise<string> {
  const dir = join(root, "runtime");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "runtime.json"),
    JSON.stringify({
      schema: "octop-desktop-video-runtime/1",
      templateVersion: 1,
      outputBatchVersion: batch ? 1 : 0,
    }),
  );
  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  await link(process.execPath, join(dir, nodeName));
  await writeFile(join(dir, "desktop-worker.mjs"), STUB_WORKER);
  return dir;
}

/**
 * The stub worker. It parses the same flags as the real worker and emits the
 * same events, so the caller is exercised end to end.
 */
const STUB_WORKER = `
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const emit = (message) => process.stdout.write(JSON.stringify(message) + "\\n");

const args = process.argv.slice(2);
let out = "";
let targets = null;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--out") out = args[++i];
  else if (args[i] === "--targets") targets = JSON.parse(args[++i]);
}

emit({ type: "stage", stage: "preparing" });
if (!targets) {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(resolve(out), Buffer.alloc(16, 1));
  emit({ type: "complete", output: resolve(out), bytes: 16 });
} else {
  const root = resolve(out);
  mkdirSync(root, { recursive: true });
  const outputs = [];
  for (const target of targets) {
    const destination = join(root, target.filename);
    writeFileSync(destination, Buffer.alloc(16, 1));
    const reported = process.platform === "win32"
      ? destination.replace(/^[a-z]:/i, (drive) => drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase())
      : destination;
    const item = { targetId: target.id, output: reported, bytes: 16 };
    outputs.push(item);
    emit({ type: "target-complete", ...item });
  }
  emit({ type: "batch-complete", succeeded: outputs.length, failed: 0, outputs });
}
emit({ type: "stage", stage: "saving" });
`;

async function makeStore(root: string): Promise<LocalLibraryStore> {
  const store = new LocalLibraryStore("https://example.test", "tester", root);
  await store.init();
  await store.add("cover.png", "image/png", imageBytes);
  return store;
}

function makeDeps(store: LocalLibraryStore, runtimeDir: string): LocalRenderDeps {
  return {
    store,
    jobs: {} as LocalRenderDeps["jobs"],
    runtimeDir,
    logger: () => undefined,
    exporter: {
      save: async () => true,
    },
  };
}

async function makeFixture(batch = false): Promise<{
  root: string;
  store: LocalLibraryStore;
  deps: LocalRenderDeps;
}> {
  const root = await mkdtemp(join(tmpdir(), "octop-library-render-"));
  const store = await makeStore(root);
  const runtimeDir = await fakeRuntime(root, batch);
  return { root, store, deps: makeDeps(store, runtimeDir) };
}

/** Wait until the background worker finishes and the job settles. */
async function settled(deps: LocalRenderDeps, id: string): Promise<void> {
  const file = join(deps.store.root, "library-jobs", `${id}.json`);
  const pending = new Set(["preparing", "rendering", "saving"]);
  for (let i = 0; i < 200; i++) {
    try {
      const data = JSON.parse(await readFile(file, "utf8")) as {
        job?: { state?: string };
      };
      const state = data.job?.state;
      if (state !== undefined && !pending.has(state)) return;
    } catch {
      // Job file not written yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("renderLocal writes script and manifest verbatim from local material", async () => {
  const { root, store, deps } = await makeFixture();
  try {
    const raw = script();
    const res = await renderLocal(deps, {
      projectId: "demo_1",
      title: "Demo",
      script: raw,
      assetMap: { "cover.png": "L" + createHash("sha256").update(imageBytes).digest("hex").slice(0, 12) },
    });
    assert.match(res.jobId, /^[0-9a-f]{32}$/);
    assert.equal(res.state, "rendering");

    await settled(deps, res.jobId);
    const dir = join(store.root, "library-jobs", res.jobId, "data");
    assert.equal(await readFile(join(dir, "script.json"), "utf8"), raw);
    assert.deepEqual(await readFile(join(dir, "assets", "cover.png")), imageBytes);

    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;
    assert.equal(manifest.schema, "octop-remotion-package/1");
    assert.equal(manifest.template_version, "1");
    assert.equal(manifest.project_id, "demo_1");
    assert.equal(manifest.project_name, "Demo");
    assert.equal(manifest.script_sha256, createHash("sha256").update(raw).digest("hex"));
    const assets = manifest.assets as { path: string; sha256: string; bytes: number }[];
    assert.equal(assets.length, 1);
    assert.equal(assets[0]?.path, "assets/cover.png");
    assert.equal(assets[0]?.bytes, imageBytes.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("renderLocal rejects a missing asset mapping and an oversized assetMap", async () => {
  const { root, deps } = await makeFixture();
  try {
    await assert.rejects(
      () =>
        renderLocal(deps, {
          projectId: "demo",
          title: "Demo",
          script: script([{ asset: "missing.png" }]),
          assetMap: {},
        }),
      (error: unknown) => error instanceof LibraryError && error.code === "LIBRARY_NOT_FOUND",
    );

    const huge: Record<string, string> = {};
    for (let i = 0; i < 201; i++) huge[`a${i}.png`] = "L" + "0".repeat(12);
    await assert.rejects(
      () =>
        renderLocal(deps, {
          projectId: "demo",
          title: "Demo",
          script: script(),
          assetMap: huge,
        }),
      (error: unknown) => error instanceof LibraryError && error.code === "LIBRARY_INVALID",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("renderLocal enforces the one-render-at-a-time BUSY guard", async () => {
  const { root, deps } = await makeFixture();
  try {
    const body = {
      projectId: "demo",
      title: "Demo",
      script: script(),
      assetMap: { "cover.png": "L" + createHash("sha256").update(imageBytes).digest("hex").slice(0, 12) },
    };
    const first = await renderLocal(deps, body);
    await assert.rejects(
      () => renderLocal(deps, body),
      (error: unknown) => error instanceof LibraryError && error.code === "BUSY",
    );
    await settled(deps, first.jobId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the local render refuses to start while the video bridge holds the render slot", async () => {
  const { root, deps } = await makeFixture();
  try {
    // The video bridge takes the shared slot (see video/render-slot.ts).
    acquireRenderSlot({ source: "video", jobId: "video-job-1" });
    const body = {
      projectId: "demo",
      title: "Demo",
      script: script(),
      assetMap: { "cover.png": "L" + createHash("sha256").update(imageBytes).digest("hex").slice(0, 12) },
    };
    await assert.rejects(
      () => renderLocal(deps, body),
      (error: unknown) => error instanceof LibraryError && error.code === "BUSY",
    );
    // The slot must be untouched: the local render never took it.
    assert.deepEqual(renderSlot(), { source: "video", jobId: "video-job-1" });
  } finally {
    releaseRenderSlot({ source: "video", jobId: "video-job-1" });
    await rm(root, { recursive: true, force: true });
  }
});

test("the local render releases the shared slot when preparation fails", async () => {
  const { root, deps } = await makeFixture();
  try {
    // A missing asset mapping fails after the slot was taken.
    const body = {
      projectId: "demo",
      title: "Demo",
      script: script(),
      assetMap: {},
    };
    await assert.rejects(
      () => renderLocal(deps, body),
      (error: unknown) => error instanceof LibraryError && error.code === "LIBRARY_NOT_FOUND",
    );
    // The slot must be free again, or the video bridge would stay blocked.
    assert.equal(renderSlot(), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("renderLocal rejects invalid targets and a runtime without batch support", async () => {
  const { root, deps } = await makeFixture();
  try {
    const base = {
      projectId: "demo",
      title: "Demo",
      script: script(),
      assetMap: { "cover.png": "L" + createHash("sha256").update(imageBytes).digest("hex").slice(0, 12) },
    };
    await assert.rejects(
      () =>
        renderLocal(deps, {
          ...base,
          targets: [{ id: "bad id", width: 1080, height: 1920, fps: 30, filename: "a.mp4" }],
        }),
      (error: unknown) => error instanceof LibraryError && error.code === "INVALID_TARGETS",
    );
    await assert.rejects(
      () =>
        renderLocal(deps, {
          ...base,
          targets: [{ id: "t1", width: 1080, height: 1920, fps: 30, filename: "a.mp4" }],
        }),
      (error: unknown) => error instanceof LibraryError && error.code === "BATCH_UNAVAILABLE",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("renderLocal renders every target of a batch and records their outputs", async () => {
  const { root, deps } = await makeFixture(true);
  try {
    const res = await renderLocal(deps, {
      projectId: "demo",
      title: "Demo",
      script: script(),
      assetMap: { "cover.png": "L" + createHash("sha256").update(imageBytes).digest("hex").slice(0, 12) },
      targets: [
        { id: "t1", width: 1080, height: 1920, fps: 30, filename: "a.mp4" },
        { id: "t2", width: 1080, height: 1920, fps: 30, filename: "b.mp4" },
      ],
    });
    await settled(deps, res.jobId);

    const status = await jobStatus(deps, res.jobId);
    assert.equal(status.state, "completed");
    const targets = status.targets ?? [];
    assert.equal(targets.length, 2);
    for (const target of targets) {
      assert.equal(target.status, "completed");
      // The capability-gated stream URL points at the finished product.
      assert.match(target.videoUrl ?? "", /^octop:\/\/app\/video\//);
    }

    // The products live directly in the job's out directory.
    const outDir = join(deps.store.root, "library-jobs", res.jobId, "out");
    for (const filename of ["a.mp4", "b.mp4"]) {
      const info = await stat(join(outDir, filename));
      assert.equal(info.size, 16);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the video stream route resolves a local render and refuses a wrong capability", async () => {
  const { root, deps } = await makeFixture();
  try {
    const res = await renderLocal(deps, {
      projectId: "demo",
      title: "Demo",
      script: script(),
      assetMap: { "cover.png": "L" + createHash("sha256").update(imageBytes).digest("hex").slice(0, 12) },
    });
    await settled(deps, res.jobId);

    // The URL the page gets back must point at a file the shell can serve.
    const status = await jobStatus(deps, res.jobId);
    const url = new URL(status.videoUrl ?? "");
    // /video/<jobId>/<capability>
    const parts = url.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
    assert.equal(parts.length, 3);
    assert.equal(parts[0], "video");
    const jobId = parts[1] as string;
    const capability = parts[2] as string;

    const resolved = await resolveStream([deps.store], deps.runtimeDir, jobId as string, capability as string);
    assert.ok(resolved, "the capability in the URL must resolve the finished render");
    assert.equal((await stat(resolved.path)).size, 16);

    // A wrong capability must not reach the file.
    assert.equal(
      await resolveStream([deps.store], deps.runtimeDir, jobId as string, "0".repeat(32)),
      null,
    );
    assert.equal(
      await resolveStream([deps.store], deps.runtimeDir, "f".repeat(32), capability as string),
      null,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("saveLocal routes single vs batch, and jobStatus returns the local job", async () => {
  const { root, deps } = await makeFixture();
  const saved: string[] = [];
  deps.exporter = {
    save: async (name: string) => {
      saved.push(name);
      return true;
    },
  };
  try {
    const res = await renderLocal(deps, {
      projectId: "demo",
      title: "Demo",
      script: script(),
      assetMap: { "cover.png": "L" + createHash("sha256").update(imageBytes).digest("hex").slice(0, 12) },
    });
    await settled(deps, res.jobId);

    const status = await jobStatus(deps, res.jobId);
    assert.equal(status.id, res.jobId);
    assert.equal(status.ownerId, storeJobOwner(deps.store.root));
    assert.equal(status.projectId, "demo");

    assert.deepEqual(await saveLocal(deps, res.jobId, false), { saved: true });
    assert.deepEqual(saved, ["Demo.mp4"]);
    await assert.rejects(
      () => saveLocal(deps, res.jobId, true),
      (error: unknown) => error instanceof LibraryError && error.code === "LIBRARY_NOT_FOUND",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("jobStatus maps unknown ids to LIBRARY_NOT_FOUND; bad runtime to RUNTIME_MISSING", async () => {  const { root, deps } = await makeFixture();
  try {
    await assert.rejects(
      () => jobStatus(deps, randomBytes(16).toString("hex")),
      (error: unknown) => error instanceof LibraryError && error.code === "LIBRARY_NOT_FOUND",
    );
    const missing = makeDeps(deps.store, join(root, "no-runtime"));
    await assert.rejects(
      () =>
        renderLocal(missing, {
          projectId: "demo",
          title: "Demo",
          script: script(),
          assetMap: {},
        }),
      (error: unknown) => error instanceof LibraryError && error.code === "RUNTIME_MISSING",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
