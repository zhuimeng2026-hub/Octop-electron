import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { MANIFEST_FILE_NAME } from "./extension-manifest";
import { discoverExtensions } from "./extension-discovery";
import type { ExtensionManifest } from "./extension-manifest";

function manifest(id: string): ExtensionManifest {
  return {
    schemaVersion: 1,
    id,
    name: { en: id },
    kind: "mcp",
    transport: { type: "stdio", command: "run", args: [] },
    workingDirectory: ".",
    capabilities: { tools: true, resources: false, prompts: false },
  };
}

async function place(root: string, bucket: string, id: string, data: unknown = manifest(id)): Promise<string> {
  const dir = join(root, bucket, id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, MANIFEST_FILE_NAME), JSON.stringify(data), "utf8");
  return dir;
}

test("all three roots are discovered", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-discovery-"));
  try {
    const managed = await place(root, "components", "managed-one");
    const user = await place(root, "extensions", "user-one");
    const configured = join(root, "configured-one");
    await mkdir(configured, { recursive: true });
    await writeFile(join(configured, MANIFEST_FILE_NAME), JSON.stringify(manifest("configured-one")), "utf8");

    const result = discoverExtensions({
      appDataDirectory: root,
      configuredDirectories: [configured],
    });
    assert.equal(result.extensions.length, 3);
    const byId = new Map(result.extensions.map((e) => [e.manifest.id, e]));
    assert.equal(byId.get("managed-one")?.directory, managed);
    assert.equal(byId.get("managed-one")?.source, "managed");
    assert.equal(byId.get("user-one")?.directory, user);
    assert.equal(byId.get("user-one")?.source, "user");
    assert.equal(byId.get("configured-one")?.directory, configured);
    assert.equal(byId.get("configured-one")?.source, "configured");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("managed layout wins when the same id appears everywhere", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-discovery-"));
  try {
    const managed = await place(root, "components", "dup-id");
    await place(root, "extensions", "dup-id");
    const configured = join(root, "other", "dup-config");
    await mkdir(configured, { recursive: true });
    await writeFile(join(configured, MANIFEST_FILE_NAME), JSON.stringify(manifest("dup-id")), "utf8");

    const result = discoverExtensions({
      appDataDirectory: root,
      configuredDirectories: [configured],
    });
    assert.equal(result.extensions.length, 1);
    assert.equal(result.extensions[0]?.directory, managed);
    assert.equal(result.extensions[0]?.source, "managed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an invalid manifest goes into the rejected list with a reason", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-discovery-"));
  try {
    const badDir = join(root, "components", "bad-one");
    await mkdir(badDir, { recursive: true });
    await writeFile(
      join(badDir, MANIFEST_FILE_NAME),
      JSON.stringify({ ...manifest("bad-one"), schemaVersion: 99 }),
      "utf8",
    );
    const good = await place(root, "components", "good-one");

    const result = discoverExtensions({ appDataDirectory: root });
    assert.equal(result.extensions.length, 1);
    assert.equal(result.extensions[0]?.directory, good);
    assert.equal(result.rejected.length, 1);
    assert.equal(result.rejected[0]?.directory, badDir);
    assert.equal(result.rejected[0]?.code, "MANIFEST_VERSION_UNSUPPORTED");
    assert.match(result.rejected[0]?.message ?? "", /版本/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("discovery is read-only and tolerates an empty app-data directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-discovery-"));
  try {
    const result = discoverExtensions({ appDataDirectory: root });
    assert.deepEqual(result, { extensions: [], rejected: [] });
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
