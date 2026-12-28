import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { userLibraryRoot } from "../storage/user-data-root";
import { libraryAction, type LibraryBridgeDeps } from "./bridge";

function depsFor(root: string): LibraryBridgeDeps {
  return {
    owner: async () => "owner-1",
    apiBaseURL: () => "https://api.example.test",
    octopHome: root,
    runtimeDir: join(root, "runtime"),
    pickFiles: async () => null,
    pickDirectory: async () => null,
    save: async () => true,
    render: {
      renderLocal: async () => ({ jobId: "job-1", state: "rendering" }),
      saveLocal: async () => ({ saved: true }),
      jobStatus: async () => ({ id: "job-1", state: "completed" }),
    },
    logger: () => undefined,
  };
}

test("legacy roots are listed read-only and claimed only explicitly", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-library-legacy-"));
  try {
    const legacy = join(root, "desktop-library", "scopehash", "ownerhash");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "index.json"), "{}");
    const deps = depsFor(root);

    const listed = (await libraryAction(deps, "listLegacyRoots", "token-1", {})) as Array<{
      path: string;
      claimed: boolean;
    }>;
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.claimed, false);
    assert.equal(listed[0]?.path, legacy);

    const entry = (await libraryAction(deps, "claimLegacyRoot", "token-1", {
      body: { kind: "library", path: legacy },
    })) as { files: Array<{ path: string }> };
    assert.deepEqual(entry.files.map((file) => file.path), ["index.json"]);
    const target = userLibraryRoot(root, "owner-1", "https://api.example.test");
    assert.equal(await readFile(join(target, "index.json"), "utf8"), "{}");

    const after = (await libraryAction(deps, "listLegacyRoots", "token-1", {})) as Array<{
      claimed: boolean;
    }>;
    assert.equal(after[0]?.claimed, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("claiming a path outside the legacy tree is rejected as LIBRARY_INVALID", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-library-legacy-"));
  try {
    const deps = depsFor(root);
    await assert.rejects(
      () =>
        libraryAction(deps, "claimLegacyRoot", "token-1", {
          body: { kind: "library", path: join(root, "elsewhere") },
        }),
      /LIBRARY_INVALID/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
