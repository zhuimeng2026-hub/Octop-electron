import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  ExternalAppStore,
  defaultExternalAppsPath,
  sanitizeEntry,
} from "./store";

async function tempStore(): Promise<{ store: ExternalAppStore; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "octop-external-apps-"));
  return {
    store: new ExternalAppStore(join(dir, "external-apps.json")),
    dir,
  };
}

test("defaultExternalAppsPath sits in the user-data directory", () => {
  assert.equal(
    defaultExternalAppsPath(join("home", ".octop")),
    join("home", ".octop", "external-apps.json"),
  );
});

test("an empty store returns no entries", async () => {
  const { store, dir } = await tempStore();
  try {
    assert.deepEqual(store.load(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("saved entries survive a reload", async () => {
  const { store, dir } = await tempStore();
  try {
    store.upsert({
      id: "ext_1",
      name: "Capsule Cinema",
      kind: "cli",
      path: "C:\\apps\\capsule-cinema",
      command: "run.sh",
      args: ["--fast"],
      cwd: null,
      description: null,
      enabled: true,
    });

    const loaded = store.load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.name, "Capsule Cinema");
    assert.equal(loaded[0]?.kind, "cli");
    assert.deepEqual(loaded[0]?.args, ["--fast"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("upsert replaces an entry with the same id", async () => {
  const { store, dir } = await tempStore();
  try {
    store.upsert({
      id: "ext_1",
      name: "First",
      kind: "cli",
      path: "/apps/a",
      command: "run.sh",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });
    store.upsert({
      id: "ext_1",
      name: "Second",
      kind: "mcp",
      path: "/apps/a",
      command: "server.py",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });

    const loaded = store.load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.name, "Second");
    assert.equal(loaded[0]?.kind, "mcp");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("remove drops only the given entry", async () => {
  const { store, dir } = await tempStore();
  try {
    for (const id of ["ext_1", "ext_2"]) {
      store.upsert({
        id,
        name: id,
        kind: "cli",
        path: "/apps/a",
        command: "run.sh",
        args: [],
        cwd: null,
        description: null,
        enabled: true,
      });
    }
    const remaining = store.remove("ext_1");
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.id, "ext_2");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a broken file yields an empty list instead of throwing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-external-apps-"));
  try {
    const file = join(dir, "external-apps.json");
    await writeFile(file, "{ not json", "utf8");
    const store = new ExternalAppStore(file);
    assert.deepEqual(store.load(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a hand-edited file cannot inject unknown shapes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-external-apps-"));
  try {
    const file = join(dir, "external-apps.json");
    await writeFile(
      file,
      JSON.stringify([
        { id: "ok", kind: "cli", path: "/apps/a", command: "run.sh" },
        { id: "", kind: "cli", path: "/apps/a", command: "run.sh" },
        { id: "bad-kind", kind: "telepathy", path: "/apps/a", command: "x" },
        { id: "no-path", kind: "cli", path: "", command: "run.sh" },
        { id: "no-command", kind: "cli", path: "/apps/a", command: "" },
        "not-an-object",
      ]),
      "utf8",
    );
    const store = new ExternalAppStore(file);
    const loaded = store.load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.id, "ok");
    // Missing optional fields fall back to safe defaults.
    assert.deepEqual(loaded[0]?.args, []);
    assert.equal(loaded[0]?.enabled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sanitizeEntry clamps over-long strings", () => {
  const entry = sanitizeEntry({
    id: "x",
    kind: "cli",
    path: "/apps/a",
    command: "run.sh",
    name: "n".repeat(200),
  });
  assert.ok(entry);
  assert.equal(entry.name.length, 60);
});

test("sanitizeEntry drops non-string arguments", () => {
  const entry = sanitizeEntry({
    id: "x",
    kind: "cli",
    path: "/apps/a",
    command: "run.sh",
    args: ["ok", 42, null, "fine"],
  });
  assert.ok(entry);
  assert.deepEqual(entry.args, ["ok", "fine"]);
});

test("the store writes valid JSON that can be read back", async () => {
  const { store, dir } = await tempStore();
  try {
    store.upsert({
      id: "ext_1",
      name: "Rea Video",
      kind: "mcp",
      path: "/apps/rea-video",
      command: "scripts/rea_video_mcp.py",
      args: [],
      cwd: null,
      description: null,
      enabled: true,
    });
    const raw = JSON.parse(
      await readFile(join(dir, "external-apps.json"), "utf8"),
    ) as unknown[];
    assert.equal(Array.isArray(raw), true);
    assert.equal(raw.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ── E6: manifest / instance split ──────────────────────────────────────────

test("E6: a legacy flat entry still reads as ok", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-external-apps-"));
  try {
    const file = join(dir, "external-apps.json");
    await writeFile(
      file,
      JSON.stringify([
        {
          id: "managed-rea-video",
          name: "Rea Video",
          kind: "mcp",
          path: "/apps/rea-video",
          command: "python",
          args: ["server.py"],
          enabled: true,
        },
      ]),
      "utf8",
    );
    const loaded = new ExternalAppStore(file).load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.id, "managed-rea-video");
    assert.equal(loaded[0]?.command, "python");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("E6: saving writes the new instance structure", async () => {
  const { store, dir } = await tempStore();
  try {
    store.upsert({
      id: "ext_1",
      name: "My Tool",
      kind: "mcp",
      path: "/apps/my-tool",
      command: "python",
      args: ["server.py"],
      cwd: null,
      description: null,
      enabled: true,
    });
    const raw = JSON.parse(
      await readFile(join(dir, "external-apps.json"), "utf8"),
    ) as Array<Record<string, unknown>>;
    assert.equal(raw.length, 1);
    const instance = raw[0]!;
    assert.equal(instance.id, "ext_1");
    assert.equal(instance.manifestId, "ext_1");
    assert.equal(instance.enabled, true);
    assert.ok(instance.inlineManifest && typeof instance.inlineManifest === "object");
    // The flattened command/args are no longer top-level fields.
    assert.equal(instance.command, undefined);
    assert.equal(instance.args, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("E6: overrides cannot change id, kind or transport.type", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-external-apps-"));
  try {
    const file = join(dir, "external-apps.json");
    await writeFile(
      file,
      JSON.stringify([
        {
          id: "ext_1",
          manifestId: "ext_1",
          enabled: true,
          inlineManifest: {
            schemaVersion: 1,
            id: "ext_1",
            name: { en: "Original" },
            kind: "mcp",
            transport: { type: "stdio", command: "python", args: [] },
            workingDirectory: ".",
            capabilities: { tools: true, resources: false, prompts: false },
          },
          overrides: {
            id: "hacked-id",
            kind: "cli",
            "transport.type": "streamable_http",
            name: "Renamed",
          },
        },
      ]),
      "utf8",
    );
    const loaded = new ExternalAppStore(file).load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]?.id, "ext_1");
    assert.equal(loaded[0]?.kind, "mcp");
    assert.equal(loaded[0]?.name, "Renamed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
