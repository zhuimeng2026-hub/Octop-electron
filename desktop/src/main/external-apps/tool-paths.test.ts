import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  findApplicationTool,
  listMediaToolCandidates,
  resolveMediaTool,
} from "./tool-paths";

/**
 * A tool directory inside the application folder.
 *
 * The green layout keeps the media tools inside the application folder — the
 * runtime shards install into `data/tools`, a shipped copy lands in `tools` —
 * so the lookup has to find them there before it looks at the machine-wide
 * `PATH`.
 */
async function applicationDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "octop-tools-"));
  await mkdir(join(dir, "tools"), { recursive: true });
  await mkdir(join(dir, "data", "tools"), { recursive: true });
  return dir;
}

test("a tool in the application tools directory wins over PATH", async () => {
  const dir = await applicationDir();
  try {
    const shipped = join(dir, "tools", "ffmpeg.exe");
    await writeFile(shipped, "stub");
    assert.equal(findApplicationTool(dir, "ffmpeg"), shipped);
    const resolved = await resolveMediaTool("ffmpeg", dir);
    assert.equal(resolved?.path, shipped);
    assert.equal(resolved?.source, "application");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an installed runtime shard in data/tools is found", async () => {
  const dir = await applicationDir();
  try {
    const shard = join(dir, "data", "tools", "ffmpeg.exe");
    await writeFile(shard, "stub");
    assert.equal(findApplicationTool(dir, "ffmpeg"), shard);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("strict green lookup also accepts resources/tools and ignores PATH", async () => {
  const dir = await applicationDir();
  try {
    const shipped = join(dir, "resources", "tools", "ffmpeg.exe");
    await mkdir(join(dir, "resources", "tools"), { recursive: true });
    await writeFile(shipped, "stub");
    const candidates = listMediaToolCandidates("ffmpeg", dir, true);
    assert.deepEqual(candidates, [{ path: shipped, source: "application" }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the extension-less name is accepted on non-Windows layouts", async () => {
  const dir = await applicationDir();
  try {
    const shipped = join(dir, "tools", "ffmpeg");
    await writeFile(shipped, "stub");
    assert.equal(findApplicationTool(dir, "ffmpeg"), shipped);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a directory is not accepted as a tool", async () => {
  const dir = await applicationDir();
  try {
    await mkdir(join(dir, "tools", "ffmpeg.exe"), { recursive: true });
    assert.equal(findApplicationTool(dir, "ffmpeg"), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an empty application directory never resolves a tool", async () => {
  const dir = await applicationDir();
  try {
    assert.equal(findApplicationTool(dir, "ffmpeg"), null);
    assert.equal(findApplicationTool("", "ffmpeg"), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unknown tool name is not looked up by accident", async () => {
  const dir = await applicationDir();
  try {
    assert.equal(findApplicationTool(dir, "definitely-not-a-tool"), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- candidate ordering ----------------------------------------------------

test("the application directory comes before the PATH entries", async () => {
  const dir = await applicationDir();
  try {
    await writeFile(join(dir, "tools", "ffmpeg.exe"), "stub");
    const candidates = listMediaToolCandidates("ffmpeg", dir);
    assert.equal(candidates[0]?.source, "application");
    assert.equal(candidates[0]?.path, join(dir, "tools", "ffmpeg.exe"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("every PATH candidate is listed, not just the first", async () => {
  const dir = await applicationDir();
  // PATH must be deterministic: a CI runner without ffmpeg installed would
  // otherwise turn this into a machine-dependent assertion rather than a test
  // of the lookup. Point PATH at a stub so "listed" is proven, not assumed.
  const pathDir = await mkdtemp(join(tmpdir(), "octop-path-"));
  const ffmpegName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const stub = join(pathDir, ffmpegName);
  await writeFile(stub, "stub");
  const originalPath = process.env.PATH;
  process.env.PATH = pathDir;
  try {
    // The machine may carry a toolchain shim in front of a full build; the
    // caller has to see both so it can skip the one that cannot do the job.
    const candidates = listMediaToolCandidates("ffmpeg", dir);
    const onPath = candidates.filter((candidate) => candidate.source === "path");
    // The lookup builds the candidate from PATHEXT, whose Windows entries are
    // upper case (".EXE"), so the returned path spells the extension that way
    // even though the stub on disk is lower case. Windows resolves both to
    // the same file, so the comparison follows the filesystem and ignores
    // case there — the assertion is about *which* entry was found, not about
    // how its name is spelled.
    const spell = (path: string) =>
      process.platform === "win32" ? path.toLowerCase() : path;
    assert.deepEqual(
      onPath.map((candidate) => spell(candidate.path)),
      [spell(stub)],
      "every PATH entry for the tool is listed",
    );
  } finally {
    process.env.PATH = originalPath;
    await rm(dir, { recursive: true, force: true });
    await rm(pathDir, { recursive: true, force: true });
  }
});

test("resolveMediaTool skips a candidate the check rejects", async () => {
  const dir = await applicationDir();
  try {
    const unusable = join(dir, "tools", "ffmpeg.exe");
    await writeFile(unusable, "stub");
    // Nothing on this machine is usable in the test, so the resolver must
    // report that it found nothing rather than return the rejected candidate.
    const resolved = await resolveMediaTool("ffmpeg", dir, () => false);
    assert.equal(resolved, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveMediaTool returns the first candidate the check accepts", async () => {
  const dir = await applicationDir();
  try {
    const usable = join(dir, "tools", "ffmpeg.exe");
    await writeFile(usable, "stub");
    const resolved = await resolveMediaTool("ffmpeg", dir, (path) => path === usable);
    assert.equal(resolved?.path, usable);
    assert.equal(resolved?.source, "application");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
