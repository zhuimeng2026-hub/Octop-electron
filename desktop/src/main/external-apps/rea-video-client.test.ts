import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExternalAppInvokeResult } from "../../shared/ipc-contract";
import { ReaVideoClient } from "./rea-video-client";

function ok(data: unknown): ExternalAppInvokeResult {
  return { ok: true, code: "", message: "ok", data: { ok: true, op: "x", data } };
}

test("maps start_breakdown to an explicit task and output contract", async () => {
  const calls: Array<{ tool?: string; payload?: Record<string, unknown> }> = [];
  const client = new ReaVideoClient({
    invoke: async (_id, args) => {
      calls.push({ tool: args?.tool, payload: args?.payload });
      return ok({ job_id: "job-1", status: "running", started: 123 });
    },
  });
  const result = await client.start({
    taskId: "task-1",
    workspaceDir: "C:\\Octop Data\\project",
    videoPath: "C:\\Octop Data\\input.mp4",
    noCache: false,
  });
  assert.equal(result.taskId, "task-1");
  assert.equal(result.jobId, "job-1");
  assert.equal(result.outputDir, "C:\\Octop Data\\project\\rea-video\\task-1");
  assert.equal(result.videoMdPath.endsWith("\\VIDEO.md"), true);
  assert.equal(result.breakdownPath.endsWith("\\breakdown.json"), true);
  assert.equal(calls[0]?.tool, "start_breakdown");
  assert.equal(calls[0]?.payload?.video_path, "C:\\Octop Data\\input.mp4");
  assert.equal(calls[0]?.payload?.out_dir, result.outputDir);
});

test("polls get_job and maps progress without copying cache logic", async () => {
  let call = 0;
  const client = new ReaVideoClient({
    invoke: async (_id, args) => {
      call++;
      assert.equal(args?.tool, "get_job");
      return ok({ status: "completed", progress: { step: 3 }, out: "C:\\project\\rea-video\\task-1" });
    },
  });
  // Seed task state through the real start call.
  const starter = new ReaVideoClient({
    invoke: async () => ok({ job_id: "job-1", status: "running" }),
  });
  await starter.start({
    taskId: "task-1",
    workspaceDir: "C:\\project",
    videoPath: "C:\\input.mp4",
  });
  const status = await starter.status("task-1");
  assert.equal(status.status, "completed");
  assert.deepEqual(status.progress, { step: 3 });
  assert.equal(call, 0);
});

test("maps MCP failures and unknown tasks to failures", async () => {
  const client = new ReaVideoClient({
    invoke: async () => ({ ok: false, code: "MCP_TIMEOUT", message: "timeout" }),
  });
  await assert.rejects(
    () => client.start({
      workspaceDir: "C:\\project",
      videoPath: "C:\\input.mp4",
    }),
    /timeout/,
  );
  await assert.rejects(() => client.status("missing"), /找不到/);
});
