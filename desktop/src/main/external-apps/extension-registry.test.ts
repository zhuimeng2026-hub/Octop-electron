import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { MANIFEST_FILE_NAME } from "./extension-manifest";
import {
  entryFromManifest,
  managedComponentDirectory,
  registerManifest,
  registerManifests,
  stdioManifest,
} from "./extension-registry";

async function makeAppDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "octop-extension-registry-"));
  await mkdir(join(dir, "components"));
  return dir;
}

/** A command file name that is executable on this platform. */
function commandFileName(base: string): string {
  return process.platform === "win32" ? `${base}.cmd` : `${base}.sh`;
}

/** Write an executable command file and return its absolute path. */
async function writeCommand(dir: string, base: string): Promise<string> {
  const command = join(dir, commandFileName(base));
  await writeFile(
    command,
    process.platform === "win32" ? "@echo off\r\necho ok\r\n" : "#!/bin/sh\necho ok\n",
    "utf8",
  );
  if (process.platform !== "win32") await chmod(command, 0o755);
  return command;
}

test("two arbitrary ids register and resolve the right command", async () => {
  const appData = await makeAppDir();
  try {
    const alphaDir = managedComponentDirectory(appData, "alpha-tool");
    const betaDir = managedComponentDirectory(appData, "beta-thing");
    await mkdir(alphaDir, { recursive: true });
    await mkdir(betaDir, { recursive: true });
    await writeCommand(alphaDir, "run-alpha");

    const alpha = stdioManifest("alpha-tool", commandFileName("run-alpha"), ["--flag"]);
    const beta = stdioManifest("beta-thing", commandFileName("run-beta"));
    await writeCommand(betaDir, "run-beta");

    const registered = registerManifests([alpha, beta], {
      appDataDirectory: appData,
      componentDirectory: alphaDir,
    });
    // Both manifests are parsed regardless of directory; the registry has no
    // per-app branching. Resolve each against its own directory below.
    assert.equal(registered.length, 2);

    const alphaEntry = entryFromManifest(alpha, {
      appDataDirectory: appData,
      componentDirectory: alphaDir,
    });
    assert.equal(alphaEntry.id, "alpha-tool");
    assert.equal(alphaEntry.command, join(alphaDir, commandFileName("run-alpha")));
    assert.deepEqual(alphaEntry.args, ["--flag"]);
    assert.equal(alphaEntry.cwd, alphaDir);

    const betaEntry = entryFromManifest(beta, {
      appDataDirectory: appData,
      componentDirectory: betaDir,
    });
    assert.equal(betaEntry.id, "beta-thing");
    assert.equal(betaEntry.command, join(betaDir, commandFileName("run-beta")));

    const alphaResult = registerManifest(alpha, {
      appDataDirectory: appData,
      componentDirectory: alphaDir,
    });
    assert.equal(alphaResult.state, "ready");
  } finally {
    await rm(appData, { recursive: true, force: true });
  }
});

test("a missing command yields missing state with missingPaths", async () => {
  const appData = await makeAppDir();
  try {
    const dir = join(appData, "components", "gone-tool");
    await mkdir(dir, { recursive: true });
    const manifest = stdioManifest("gone-tool", commandFileName("not-there"));
    const result = registerManifest(manifest, {
      appDataDirectory: appData,
      componentDirectory: dir,
    });
    assert.equal(result.state, "missing");
    assert.equal(result.entry?.id, "gone-tool");
    assert.deepEqual(result.missingPaths, [join(dir, commandFileName("not-there"))]);
  } finally {
    await rm(appData, { recursive: true, force: true });
  }
});

test("an unsupported schemaVersion is invalid and does not throw", async () => {
  const appData = await makeAppDir();
  try {
    const result = registerManifest(
      { ...stdioManifest("future-tool", "x"), schemaVersion: 999 },
      { appDataDirectory: appData, componentDirectory: appData },
    );
    assert.equal(result.state, "invalid");
    assert.match(result.message, /版本/);
    assert.equal(result.entry, null);
  } finally {
    await rm(appData, { recursive: true, force: true });
  }
});

test("a real manifest file can be registered end to end", async () => {
  const appData = await makeAppDir();
  try {
    const dir = join(appData, "components", "declared-tool");
    await mkdir(dir, { recursive: true });
    await writeCommand(dir, "server.py");
    const manifest = stdioManifest("declared-tool", commandFileName("server.py"), ["serve"]);
    await writeFile(join(dir, MANIFEST_FILE_NAME), JSON.stringify(manifest), "utf8");

    const result = registerManifest(
      JSON.parse(await readFile(join(dir, MANIFEST_FILE_NAME), "utf8")),
      { appDataDirectory: appData, componentDirectory: dir },
    );
    assert.equal(result.state, "ready");
    assert.equal(result.entry?.id, "declared-tool");
    assert.deepEqual(result.entry?.args, ["serve"]);
  } finally {
    await rm(appData, { recursive: true, force: true });
  }
});
