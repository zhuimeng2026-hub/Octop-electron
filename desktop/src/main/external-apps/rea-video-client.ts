import { randomUUID } from "node:crypto";
import { isAbsolute, join, win32 } from "node:path";
import type { ExternalAppInvokeResult } from "../../shared/ipc-contract";

export interface ReaVideoInvoker {
  invoke(
    id: string,
    args?: {
      tool?: string;
      payload?: Record<string, unknown>;
      timeoutMs?: number;
    },
  ): Promise<ExternalAppInvokeResult>;
}

export interface ReaVideoStartInput {
  workspaceDir: string;
  videoPath: string;
  taskId?: string;
  outputDir?: string;
  lang?: "zh" | "en";
  vlm?: boolean;
  noCache?: boolean;
  extraArgs?: string[];
  timeoutMs?: number;
}

export interface ReaVideoTaskResult {
  taskId: string;
  jobId: string;
  workspaceDir: string;
  videoPath: string;
  outputDir: string;
  videoMdPath: string;
  breakdownPath: string;
  status: string;
  started?: number;
  raw: unknown;
}

export interface ReaVideoStatusResult {
  taskId: string;
  jobId: string;
  workspaceDir: string;
  outputDir: string;
  videoMdPath: string;
  breakdownPath: string;
  status: string;
  progress?: unknown;
  started?: number;
  finished?: number;
  raw: unknown;
}

function envelopeData(result: ExternalAppInvokeResult): Record<string, unknown> {
  if (!result.ok) throw new Error(result.message || result.code || "rea-video 调用失败");
  const data = result.data;
  if (!data || typeof data !== "object") throw new Error("rea-video 返回了无效数据");
  const outer = data as Record<string, unknown>;
  const nested = outer.data;
  return nested && typeof nested === "object" ? nested as Record<string, unknown> : outer;
}

function isPortableAbsolute(value: string): boolean {
  return isAbsolute(value) || win32.isAbsolute(value);
}

function joinPortable(base: string, ...children: string[]): string {
  return win32.isAbsolute(base) ? win32.join(base, ...children) : join(base, ...children);
}

function requireAbsolute(name: string, value: string): string {
  if (!value || !isPortableAbsolute(value)) throw new Error(`${name} 必须是绝对路径`);
  return value;
}

function outputPaths(outputDir: string) {
  return {
    outputDir,
    videoMdPath: joinPortable(outputDir, "VIDEO.md"),
    breakdownPath: joinPortable(outputDir, "breakdown.json"),
  };
}

/**
 * Thin Octop adapter for rea-video's existing MCP contract.
 * It only maps task/workspace paths and operation names; algorithm and cache
 * behavior remain inside rea-video.
 */
export class ReaVideoClient {
  private readonly tasks = new Map<string, { jobId: string; workspaceDir: string; videoPath: string; outputDir: string }>();

  private readonly invoker: ReaVideoInvoker;
  private readonly appId: string;

  constructor(invoker: ReaVideoInvoker, appId = "managed-rea-video") {
    this.invoker = invoker;
    this.appId = appId;
  }

  async start(input: ReaVideoStartInput): Promise<ReaVideoTaskResult> {
    const workspaceDir = requireAbsolute("workspaceDir", input.workspaceDir);
    const videoPath = requireAbsolute("videoPath", input.videoPath);
    const taskId = input.taskId || randomUUID();
    const outputDir = requireAbsolute(
      "outputDir",
      input.outputDir || joinPortable(workspaceDir, "rea-video", taskId),
    );
    const result = await this.invoker.invoke(this.appId, {
      tool: "start_breakdown",
      timeoutMs: input.timeoutMs,
      payload: {
        video_path: videoPath,
        out_dir: outputDir,
        lang: input.lang ?? "zh",
        vlm: input.vlm ?? false,
        no_cache: input.noCache ?? false,
        extra_args: input.extraArgs ?? [],
      },
    });
    const data = envelopeData(result);
    const jobId = typeof data.job_id === "string" ? data.job_id : "";
    if (!jobId) throw new Error("rea-video 未返回 job_id");
    this.tasks.set(taskId, { jobId, workspaceDir, videoPath, outputDir });
    return {
      taskId, jobId, workspaceDir, videoPath, ...outputPaths(outputDir),
      status: typeof data.status === "string" ? data.status : "running",
      started: typeof data.started === "number" ? data.started : undefined,
      raw: data,
    };
  }

  async status(taskId: string, timeoutMs = 120_000): Promise<ReaVideoStatusResult> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`找不到 rea-video 任务：${taskId}`);
    const result = await this.invoker.invoke(this.appId, {
      tool: "get_job",
      timeoutMs,
      payload: { job_id: task.jobId },
    });
    const data = envelopeData(result);
    return {
      taskId,
      jobId: task.jobId,
      workspaceDir: task.workspaceDir,
      ...outputPaths(task.outputDir),
      status: typeof data.status === "string" ? data.status : "unknown",
      progress: data.progress,
      started: typeof data.started === "number" ? data.started : undefined,
      finished: typeof data.finished === "number" ? data.finished : undefined,
      raw: data,
    };
  }

  async cancel(taskId: string, timeoutMs = 120_000): Promise<ReaVideoStatusResult> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`找不到 rea-video 任务：${taskId}`);
    const result = await this.invoker.invoke(this.appId, {
      tool: "cancel_job",
      timeoutMs,
      payload: { job_id: task.jobId },
    });
    const data = envelopeData(result);
    return {
      taskId,
      jobId: task.jobId,
      workspaceDir: task.workspaceDir,
      ...outputPaths(task.outputDir),
      status: typeof data.status === "string" ? data.status : "cancelled",
      progress: data.progress,
      started: typeof data.started === "number" ? data.started : undefined,
      finished: typeof data.finished === "number" ? data.finished : undefined,
      raw: data,
    };
  }
}
