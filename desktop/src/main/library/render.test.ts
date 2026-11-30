import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { LibraryError, type LocalAsset } from "./library-types";
import { LocalLibraryStore, storeJobOwner } from "./store";
import { jobStatus, renderLocal, saveLocal } from "./render";
import type { LocalRenderDeps } from "./render";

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

/** A fake runtime: node is a stub that emits one 'complete' event and exits. */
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
  // The stub "node" writes a non-empty final.mp4 into its cwd (the out dir)
  // and exits 0, so renderLocal can drive a job to `completed` end to end.
  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  const stub = process.platform === "win32"
    ? "@echo off\nnode -e \"require('fs').writeFileSync('final.mp4', Buffer.alloc(16, 1))\"\n"
    : "#!/bin/sh\nnode -e \"require('fs').writeFileSync('final.mp4', Buffer.alloc(16, 1))\"\n";
  await writeFile(join(dir, nodeName), stub, { mode: 0o700 });
  await writeFile(join(dir, "desktop-worker.mjs"), "// stub worker\n");
  return dir;
}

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
  for (let i = 0; i < 100; i++) {
    try {
      const data = JSON.parse(await readFile(file, "utf8")) as {
        job?: { state?: string };
      };
      const state = data.job?.state;
      if (state !== "preparing" && state !== "rendering") return;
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

test("jobStatus maps unknown ids to LIBRARY_NOT_FOUND; bad runtime to RUNTIME_MISSING", async () => {
  const { root, deps } = await makeFixture();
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
