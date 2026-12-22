import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { LocalLibraryStore } from "../library/store";
import { VideoJobStore } from "../video/job-store";
import {
  claimLegacyRoot,
  legacyLibraryRoot,
  legacyVideoJobsRoot,
  listLegacyRoots,
  migrateLegacyIfPresent,
  migrationManifestPath,
  opaqueUserId,
  userDataRoot,
  userLibraryRoot,
  userVideoJobsRoot,
  verifyMigrationManifest,
} from "./user-data-root";

test("user data roots are opaque and never contain the raw user id", () => {
  const openid = "wx-openid-123456";
  const nickname = "nickname-Amy";
  const a = opaqueUserId(openid);
  const b = opaqueUserId(nickname);
  assert.notEqual(a, b);
  assert.equal(a, opaqueUserId(openid));
  assert.match(a, /^u-[0-9a-f]{16}$/);
  assert.equal(a.includes("wx-openid"), false);
  assert.equal(b.includes("Amy"), false);
  const base = join("C:", "octop-data");
  assert.equal(userDataRoot(base, openid), join(base, "users", a));
  assert.equal(userLibraryRoot(base, openid, "https://api.example.test").includes(openid), false);
  assert.equal(userVideoJobsRoot(base, nickname, "https://api.example.test").includes(nickname), false);
});

test("legacy copy never overwrites, keeps a checksum manifest and records conflicts", async () => {
  const base = await mkdtemp(join(tmpdir(), "octop-user-root-"));
  try {
    const owner = "user-42";
    const api = "https://api.example.test";
    const legacy = legacyLibraryRoot(base, api, owner);
    await mkdir(join(legacy, "assets"), { recursive: true });
    await writeFile(join(legacy, "index.json"), JSON.stringify({ version: 1, assets: [], products: [] }));
    await writeFile(join(legacy, "assets", "a.png"), "AAAA");

    const target = userLibraryRoot(base, owner, api);
    const manifestPath = migrationManifestPath(base, owner, "library", api);
    // A different file already in the target must survive untouched.
    await mkdir(join(target, "assets"), { recursive: true });
    await writeFile(join(target, "assets", "a.png"), "BBBB");

    const entry = await migrateLegacyIfPresent({
      legacyDir: legacy,
      targetDir: target,
      manifestPath,
      kind: "library",
      userDir: opaqueUserId(owner),
      // Exercise the per-file conflict rule even though the target exists.
      targetPopulated: async () => false,
    });
    assert.ok(entry);
    assert.equal(entry.status, "copied");
    assert.equal(await readFile(join(target, "assets", "a.png"), "utf8"), "BBBB");
    assert.equal(
      await readFile(join(target, "index.json"), "utf8"),
      JSON.stringify({ version: 1, assets: [], products: [] }),
    );
    assert.deepEqual(
      entry.skipped.map((item) => [item.path, item.reason]),
      [["assets/a.png", "exists"]],
    );
    assert.deepEqual(entry.files.map((item) => item.path), ["index.json"]);
    assert.equal(entry.files[0]?.sha256.length, 64);
    // The legacy directory stays exactly as it was.
    assert.equal(await readFile(join(legacy, "assets", "a.png"), "utf8"), "AAAA");

    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      schema: number;
      userDir: string;
    };
    assert.equal(manifest.schema, 1);
    assert.equal(manifest.userDir, opaqueUserId(owner));
    assert.equal(JSON.stringify(manifest).includes(owner), false);
    assert.deepEqual(await verifyMigrationManifest(manifestPath), {
      ok: true,
      missing: [],
      mismatched: [],
    });

    // A second call is a no-op: the manifest records the migration once.
    assert.equal(
      await migrateLegacyIfPresent({
        legacyDir: legacy,
        targetDir: target,
        manifestPath,
        kind: "library",
        userDir: opaqueUserId(owner),
      }),
      null,
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("a populated target root is not mixed with legacy files", async () => {
  const base = await mkdtemp(join(tmpdir(), "octop-user-root-"));
  try {
    const owner = "user-8";
    const api = "https://api.example.test";
    const legacy = legacyLibraryRoot(base, api, owner);
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "index.json"), "legacy");
    const target = userLibraryRoot(base, owner, api);
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "index.json"), "current");
    const entry = await migrateLegacyIfPresent({
      legacyDir: legacy,
      targetDir: target,
      manifestPath: migrationManifestPath(base, owner, "library", api),
      kind: "library",
      userDir: opaqueUserId(owner),
      targetPopulated: async () => true,
    });
    assert.ok(entry);
    assert.equal(entry.status, "skipped");
    assert.equal(entry.skipped[0]?.reason, "target-populated");
    assert.equal(await readFile(join(target, "index.json"), "utf8"), "current");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("LocalLibraryStore reads a known owner's legacy root under users/<opaque>/library", async () => {
  const base = await mkdtemp(join(tmpdir(), "octop-user-root-"));
  try {
    const owner = "user-7";
    const api = "https://api.example.test";
    const legacy = legacyLibraryRoot(base, api, owner);
    await mkdir(legacy, { recursive: true });
    const index = JSON.stringify({ version: 1, assets: [], products: [] });
    await writeFile(join(legacy, "index.json"), index);

    const store = new LocalLibraryStore(api, owner, base);
    await store.init();
    assert.equal(store.root, userLibraryRoot(base, owner, api));
    assert.equal(await readFile(join(store.root, "index.json"), "utf8"), index);
    // The old root is preserved for audit and rollback.
    assert.equal(await readFile(join(legacy, "index.json"), "utf8"), index);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("VideoJobStore migrates legacy owner jobs and keeps owners apart", async () => {
  const base = await mkdtemp(join(tmpdir(), "octop-user-root-"));
  try {
    const owner = "owner-9";
    const server = "https://api.example.test";
    const legacy = legacyVideoJobsRoot(base, server, owner);
    await mkdir(legacy, { recursive: true });
    const record = JSON.stringify({ job: { id: "job1", ownerId: owner, state: "completed" } });
    await writeFile(join(legacy, "job1.json"), record);

    const store = new VideoJobStore(base, server);
    const loaded = await store.load(owner);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.job.id, "job1");
    assert.equal(await readFile(join(legacy, "job1.json"), "utf8"), record);
    assert.deepEqual(await store.load("owner-other"), []);
    const userRoot = userDataRoot(base, owner);
    assert.equal(store.jobDir(owner, "job2").startsWith(join(userRoot, "video-jobs")), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("legacy roots with unknown owners stay listed read-only until explicitly claimed", async () => {
  const base = await mkdtemp(join(tmpdir(), "octop-user-root-"));
  try {
    const legacy = join(base, "desktop-library", "scopehash", "ownerhash");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "index.json"), "{}");

    const listed = await listLegacyRoots(base);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.claimed, false);
    assert.equal(listed[0]?.files, 1);
    assert.deepEqual(await readdir(legacy), ["index.json"]);

    const target = join(userDataRoot(base, "user-1"), "library", "claimed-scope");
    await assert.rejects(
      claimLegacyRoot({
        baseDir: base,
        userId: "user-1",
        kind: "library",
        legacyDir: join(base, "outside"),
        targetDir: target,
      }),
      /LEGACY_ROOT_OUTSIDE_BASE/,
    );
    await assert.rejects(
      claimLegacyRoot({
        baseDir: base,
        userId: "user-1",
        kind: "library",
        legacyDir: legacy,
        targetDir: join(base, "elsewhere"),
      }),
      /TARGET_OUTSIDE_USER_ROOT/,
    );

    const entry = await claimLegacyRoot({
      baseDir: base,
      userId: "user-1",
      kind: "library",
      legacyDir: legacy,
      targetDir: target,
    });
    assert.equal(entry.files.length, 1);
    assert.equal(await readFile(join(target, "index.json"), "utf8"), "{}");
    assert.equal((await listLegacyRoots(base))[0]?.claimed, true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
