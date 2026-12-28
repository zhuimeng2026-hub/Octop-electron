import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  clearFinishedJobHistory,
  jobHistoryDir,
  readJobHistory,
} from "./rea-video-history";

async function makeHistory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "octop-job-history-"));
  const jobs = jobHistoryDir(root);
  await mkdir(jobs, { recursive: true });
  await writeFile(
    join(jobs, "done.json"),
    JSON.stringify({ id: "done", status: "completed" }),
    "utf-8",
  );
  await writeFile(join(jobs, "done.log"), "log", "utf-8");
  await writeFile(
    join(jobs, "failed.json"),
    JSON.stringify({ id: "failed", status: "failed" }),
    "utf-8",
  );
  await writeFile(
    join(jobs, "busy.json"),
    JSON.stringify({ id: "busy", status: "running" }),
    "utf-8",
  );
  await writeFile(join(jobs, "broken.json"), "not json", "utf-8");
  return jobs;
}

test("the history folder is .mcp_jobs under the project root", () => {
  assert.equal(
    jobHistoryDir("D:/rea-video"),
    join("D:/rea-video", ".mcp_jobs"),
  );
});

test("the records of a history folder are read with their state", async () => {
  const jobs = await makeHistory();
  const records = await readJobHistory(jobs);
  assert.equal(records.length, 4);
  const busy = records.find((record) => record.id === "busy");
  assert.equal(busy?.status, "running");
  const broken = records.find((record) => record.id === "broken");
  assert.equal(broken?.status, "");
});

test("a cleanup removes the finished records and keeps the running one", async () => {
  const jobs = await makeHistory();
  const result = await clearFinishedJobHistory(jobs);
  assert.equal(result.removed, 2);
  assert.equal(result.kept, 2);
  assert.equal(result.missing, false);
  const left = (await readJobHistory(jobs)).map((record) => record.id).sort();
  assert.deepEqual(left, ["broken", "busy"]);
});

test("a cleanup of a missing folder reports that nothing was there", async () => {
  const result = await clearFinishedJobHistory(
    join(tmpdir(), "octop-job-history-missing"),
  );
  assert.equal(result.missing, true);
  assert.equal(result.removed, 0);
});
