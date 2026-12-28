/**
 * The breakdown history rea-video keeps on disk.
 *
 * rea-video writes one `<job_id>.json` per background job into `.mcp_jobs`
 * under its own project root, and `list_jobs` reports every file it finds.
 * The tool never prunes them, so a machine that ran a few breakdowns ends up
 * with a list full of records nobody cares about. These helpers let the shell
 * clear the finished ones when the user asks for it.
 */
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/** Where rea-video keeps the records of the breakdowns it ran. */
export function jobHistoryDir(projectRoot: string): string {
  return join(projectRoot, ".mcp_jobs");
}

/** One job record on disk. */
export interface JobHistoryRecord {
  /** The job id — the file name without its suffix. */
  id: string;
  /** The state the record carries; empty when it cannot be read. */
  status: string;
  /** The record file itself. */
  file: string;
}

/** What a cleanup did. */
export interface JobHistoryCleanup {
  /** Records that were removed. */
  removed: number;
  /** Records that stayed: the running job and anything unreadable. */
  kept: number;
  /** True when there was no history folder to clean. */
  missing: boolean;
}

/** The states a finished job can be in. */
const FINISHED = new Set(["completed", "failed", "cancelled"]);

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The job records in a history folder, one entry per job file. */
export async function readJobHistory(
  jobsDir: string,
): Promise<JobHistoryRecord[]> {
  let names: string[];
  try {
    names = await readdir(jobsDir);
  } catch {
    return [];
  }
  const records: JobHistoryRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = join(jobsDir, name);
    let status = "";
    try {
      const parsed = JSON.parse(await readFile(file, "utf-8")) as {
        status?: unknown;
      };
      status = typeof parsed.status === "string" ? parsed.status : "";
    } catch {
      // An unreadable record keeps its place: the tool is the only one that
      // knows which job is still working, and a broken file may be that one.
    }
    records.push({ id: name.slice(0, -".json".length), status, file });
  }
  return records;
}

/**
 * Remove the records of the breakdowns that are done.
 *
 * The running job keeps its record, and so does a record that cannot be
 * read. The breakdown results on disk are not touched — only the list of
 * runs, which is what the dialog shows.
 */
export async function clearFinishedJobHistory(
  jobsDir: string,
): Promise<JobHistoryCleanup> {
  if (!(await exists(jobsDir))) {
    return { removed: 0, kept: 0, missing: true };
  }
  const records = await readJobHistory(jobsDir);
  let removed = 0;
  let kept = 0;
  for (const record of records) {
    if (!FINISHED.has(record.status)) {
      kept += 1;
      continue;
    }
    await rm(record.file, { force: true });
    // The log belongs to the same job; it goes with the record.
    await rm(join(jobsDir, `${record.id}.log`), { force: true });
    removed += 1;
  }
  return { removed, kept, missing: false };
}
