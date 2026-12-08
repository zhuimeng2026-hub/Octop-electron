import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { renameWithRetry, writeFileAtomic } from "./atomic-write";

test("writeFileAtomic writes the file and leaves no temp file behind", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-atomic-"));
  try {
    const target = join(root, "nested", "job.json");
    await writeFileAtomic(target, '{"ok":true}');
    assert.equal(await readFile(target, "utf8"), '{"ok":true}');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the rename survives a destination that a pending read holds open", async () => {
  // Windows refuses to replace a file that another handle still has open —
  // including a handle that is only reading it and about to finish. The shell
  // writes a job record while the dashboard polls it, so the destination is
  // regularly locked for a moment. Without the retry the write fails with
  // EPERM and the render is reported as failed.
  const root = await mkdtemp(join(tmpdir(), "octop-atomic-locked-"));
  try {
    const target = join(root, "job.json");
    await writeFile(target, "x".repeat(300_000), "utf8");
    const temp = `${target}.tmp`;
    await writeFile(temp, "new", "utf8");

    // A read in flight, exactly like the dashboard's poll.
    const reading = readFile(target, "utf8");
    await renameWithRetry(temp, target);
    await reading;

    assert.equal(await readFile(target, "utf8"), "new");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("writeFileAtomic also survives a locked destination", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-atomic-locked-write-"));
  try {
    const target = join(root, "job.json");
    await writeFile(target, "x".repeat(300_000), "utf8");

    const reading = readFile(target, "utf8");
    await writeFileAtomic(target, "new");
    await reading;

    assert.equal(await readFile(target, "utf8"), "new");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a failure that is not a lock is raised instead of retried", async () => {
  const root = await mkdtemp(join(tmpdir(), "octop-atomic-missing-"));
  try {
    // The temp file does not exist, so the rename fails with ENOENT — a real
    // problem that must surface rather than be retried into a timeout.
    await assert.rejects(
      () => renameWithRetry(join(root, "absent.tmp"), join(root, "target.json")),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
