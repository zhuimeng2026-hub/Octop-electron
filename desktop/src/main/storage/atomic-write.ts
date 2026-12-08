import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Write a file atomically, tolerating a destination that is briefly locked.
 *
 * The write goes to a temporary file next to the target and is then renamed
 * over it, so a crash never leaves a half-written file behind.
 *
 * On Windows a rename cannot replace a file that another handle still has
 * open — not even one that is only *reading* it and about to finish. The
 * shell renders in the background while the dashboard polls the job record,
 * so the reader's handle is routinely open on the very file the writer is
 * replacing: the rename fails with `EPERM` and the render is reported as
 * failed even though every input was fine.
 *
 * The lock is transient — the reader closes its handle within milliseconds —
 * so the rename is retried with a short backoff. POSIX has no such
 * restriction, so there the first attempt always succeeds.
 */

/** Windows error codes that mean "something else holds the file right now". */
const TRANSIENT_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/** How many times to retry the rename before giving up. */
const RENAME_ATTEMPTS = 40;

/** The wait before the first retry; it doubles on each further attempt. */
const RENAME_BASE_DELAY_MS = 2;

/**
 * The ceiling for the whole retry sequence.
 *
 * A pending `readFile` of a job record finishes in well under a millisecond,
 * so the first few attempts already suffice. The ceiling only matters for a
 * reader that hangs — then the write fails loudly instead of blocking the
 * render forever.
 */
const RENAME_MAX_TOTAL_MS = 2_000;

function isTransient(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" && TRANSIENT_CODES.has(code);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Replace `target` with `temp`.
 *
 * Retries while the destination is locked by another process. A failure that
 * is not a lock (`ENOENT` for a missing directory, for instance) is raised
 * straight away — retrying would only hide a real problem.
 */
export async function renameWithRetry(temp: string, target: string): Promise<void> {
  const started = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temp, target);
      return;
    } catch (error) {
      const waited = Date.now() - started;
      const nextDelay = RENAME_BASE_DELAY_MS * 2 ** Math.min(attempt, 8);
      if (
        attempt >= RENAME_ATTEMPTS - 1 ||
        !isTransient(error) ||
        waited + nextDelay > RENAME_MAX_TOTAL_MS
      ) {
        throw error;
      }
      await delay(nextDelay);
    }
  }
}

/**
 * Write `data` to `target` atomically.
 *
 * The parent directory is created when it is missing, so callers do not have
 * to create it separately before the first write.
 */
export async function writeFileAtomic(
  target: string,
  data: string,
  options: { mode?: number } = {},
): Promise<void> {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temp = `${target}.tmp`;
  await writeFile(temp, data, { mode: options.mode ?? 0o600 });
  await renameWithRetry(temp, target);
}
