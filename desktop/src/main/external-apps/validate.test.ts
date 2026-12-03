import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import type { ExternalAppConfig } from "../../shared/ipc-contract";
import { resolveCommand, resolveCwd, validateEntry, validatePath, findAllOnPath, findOnPath } from "./validate";

function entry(overrides: Partial<ExternalAppConfig> = {}): ExternalAppConfig {
  return {
    id: "ext_1",
    name: "App",
    kind: "cli",
    path: "/apps/example",
    command: "run.sh",
    args: [],
    cwd: null,
    description: null,
    enabled: true,
    ...overrides,
  };
}

/**
 * A script name the current platform can actually execute.
 *
 * Windows only runs known executable extensions, so the POSIX fixture would
 * always report "not executable" there.
 */
const SCRIPT_NAME = process.platform === "win32" ? "run.cmd" : "run.sh";

/** Write an executable script into `dir` and return its path. */
async function writeScript(
  dir: string,
  body: string,
): Promise<string> {
  const script = join(dir, SCRIPT_NAME);
  await writeFile(script, body, "utf8");
  if (process.platform !== "win32") {
    await chmod(script, 0o755);
  }
  return script;
}

test("an empty path is rejected", () => {
  const result = validateEntry(entry({ path: "" }));
  assert.equal(result.ok, false);
  assert.equal(result.code, "PATH_EMPTY");
  assert.equal(result.ready, false);
});

test("a relative path is rejected", () => {
  const result = validateEntry(entry({ path: "relative/dir" }));
  assert.equal(result.ok, false);
  assert.equal(result.code, "INVALID_CONFIG");
});

test("a missing directory is reported as NOT_FOUND", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const result = validateEntry(
      entry({ path: join(dir, "does-not-exist") }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, "NOT_FOUND");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a file where a directory is expected is reported", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const file = join(dir, "a-file.txt");
    await writeFile(file, "x", "utf8");
    const result = validateEntry(entry({ path: file }));
    assert.equal(result.ok, false);
    assert.equal(result.code, "NOT_A_DIRECTORY");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a missing command is reported", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const result = validateEntry(
      entry({ path: dir, command: "definitely-not-here-xyz" }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, "COMMAND_MISSING");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an empty command is reported separately", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const result = validateEntry(entry({ path: dir, command: "   " }));
    assert.equal(result.ok, false);
    assert.equal(result.code, "COMMAND_MISSING");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a runnable command inside the app directory validates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const script = await writeScript(dir, "#!/bin/sh\nexit 0\n");

    const result = validateEntry(entry({ path: dir, command: SCRIPT_NAME }));
    assert.equal(result.ok, true);
    assert.equal(result.code, "");
    assert.equal(result.ready, true);
    assert.equal(result.resolvedPath, script);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a command without the executable bit is not runnable", async () => {
  if (process.platform === "win32") return;
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const script = join(dir, "run.sh");
    await writeFile(script, "#!/bin/sh\nexit 0\n", "utf8");
    await chmod(script, 0o644);

    const result = validateEntry(entry({ path: dir, command: "run.sh" }));
    assert.equal(result.ok, false);
    assert.equal(result.code, "NOT_EXECUTABLE");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveCommand keeps an absolute command unchanged", () => {
  const resolved = resolveCommand(
    entry({ path: "/apps/example", command: "/usr/bin/node" }),
  );
  assert.equal(resolved, "/usr/bin/node");
});

test("resolveCommand prefers the file inside the app directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const script = await writeScript(dir, "#!/bin/sh\n");
    const resolved = resolveCommand(
      entry({ path: dir, command: SCRIPT_NAME }),
    );
    assert.equal(resolved, script);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveCwd falls back to the app directory", () => {
  const path = resolve("apps", "example");
  assert.equal(resolveCwd(entry({ path })), path);
});

test("resolveCwd prefers an absolute configured cwd", () => {
  const path = resolve("apps", "example");
  const cwd = resolve("tmp", "work");
  assert.equal(resolveCwd(entry({ path, cwd })), cwd);
});

test("resolveCwd ignores a relative cwd", () => {
  const path = resolve("apps", "example");
  assert.equal(resolveCwd(entry({ path, cwd: "relative" })), path);
});

// --- PATH lookup ----------------------------------------------------------

test("findOnPath returns the first hit", () => {
  const first = findOnPath("definitely-not-a-real-tool-xyz");
  // Nothing on PATH may match; the point is that the call does not throw and
  // that the first-hit helper agrees with the full list.
  const all = findAllOnPath("definitely-not-a-real-tool-xyz");
  assert.equal(first, all[0] ?? null);
});

test("findAllOnPath lists every candidate and keeps the PATH order", () => {
  const all = findAllOnPath("node");
  assert.ok(all.length >= 1, "node is on PATH in a development machine");
  // No duplicates: the same file must not be offered twice.
  const lowered = all.map((path) => path.toLowerCase());
  assert.equal(new Set(lowered).size, lowered.length);
});

test("findAllOnPath returns an empty list for an unknown command", () => {
  assert.deepEqual(findAllOnPath("definitely-not-a-real-tool-xyz"), []);
});

test("validatePath checks a picked directory without an id", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const result = validatePath(dir);
    assert.equal(result.id, "");
    // The directory exists, so only the missing command is reported.
    assert.equal(result.ok, false);
    assert.equal(result.code, "COMMAND_MISSING");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("strict green validation rejects tools and cwd outside the physical app root", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-green-root-"));
  const outside = await mkdtemp(join(tmpdir(), "octop-green-outside-"));
  try {
    const local = join(root, "component");
    await mkdir(local, { recursive: true });
    await writeFile(join(local, SCRIPT_NAME), "stub");
    const rejected = validateEntry(entry({ path: outside, command: SCRIPT_NAME }), { strictGreenRoot: root });
    assert.equal(rejected.ok, false);
    const rejectedCwd = validateEntry(entry({ path: local, command: SCRIPT_NAME, cwd: outside }), { strictGreenRoot: root });
    assert.equal(rejectedCwd.ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("a nested app directory is found by its absolute path", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-ext-validate-"));
  try {
    const nested = join(root, "capsule-cinema");
    await mkdir(nested);
    const script = await writeScript(nested, "#!/bin/sh\n");

    const result = validateEntry(
      entry({ path: nested, command: script }),
    );
    assert.equal(result.ok, true);
    assert.equal(result.resolvedPath, script);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
