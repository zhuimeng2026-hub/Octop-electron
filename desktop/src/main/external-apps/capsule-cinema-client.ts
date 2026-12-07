import { promises as fs } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ExternalAppManager } from "./manager";

export interface CapsuleCinemaRequest {
  /** Explicit task directory. It must be under the managed Capsule output directory. */
  taskDirectory: string;
  /** Explicit material directory used for the hand-off manifest. */
  materialDirectory: string;
  /** rea-video VIDEO.md/breakdown bridge payload. */
  breakdown?: Record<string, unknown> | null;
  /** Optional explicit video paths in shot order. */
  videoFiles?: string[];
  /** Optional voice/audio paths in shot order. */
  audioFiles?: string[];
  /** Optional per-shot durations and subtitles. */
  shots?: Array<Record<string, unknown>>;
  timeoutMs?: number;
  /** Optional copy target; Capsule itself writes release/final_video.mp4. */
  outputPath?: string;
}

export interface CapsuleCinemaResult {
  ok: boolean;
  status: "completed" | "missing" | "invalid" | "unsupported" | "failed";
  message: string;
  taskDirectory: string;
  outputPath: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  handoffPath?: string;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function pickShots(breakdown: Record<string, unknown> | null | undefined): Array<Record<string, unknown>> {
  if (!breakdown) return [];
  for (const key of ["scenes", "shots", "storyboard"]) {
    const value = breakdown[key];
    if (Array.isArray(value)) {
      return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
    }
  }
  return [];
}

export function buildCapsuleStoryboard(
  request: Pick<CapsuleCinemaRequest, "breakdown" | "videoFiles" | "audioFiles" | "shots">,
): Record<string, unknown> {
  const sourceShots = request.shots?.length ? request.shots : pickShots(request.breakdown);
  const videos = request.videoFiles ?? [];
  const audios = request.audioFiles ?? [];
  const count = Math.max(sourceShots.length, videos.length, audios.length);
  const scenes = Array.from({ length: count }, (_, index) => {
    const source = sourceShots[index] ?? {};
    const videoPath = stringValue(source.video_path ?? source.videoPath) || videos[index] || "";
    const audioPath = stringValue(source.audio_path ?? source.audioPath) || audios[index] || "";
    const duration = Number(source.duration ?? source.duration_seconds ?? 0);
    return {
      scene_id: Number(source.scene_id ?? source.sceneId ?? index + 1),
      duration: Number.isFinite(duration) && duration > 0 ? duration : 5,
      description: stringValue(source.description ?? source.scene_description),
      subtitle_text: stringValue(source.subtitle_text ?? source.subtitle ?? source.narration),
      video_path: videoPath,
      audio_path: audioPath,
    };
  });
  return {
    schema: "octop.rea_video_capsule_handoff.v1",
    source: {
      breakdown_present: Boolean(request.breakdown),
      video_count: videos.length,
      audio_count: audios.length,
    },
    // The studio's contract reads the shot list from `storyboard` (see
    // lib/src/contracts/storyboard_contract.py); a `scenes` key is ignored by
    // run_concat.py, which then reports "找不到可拼接的视频文件".
    storyboard: scenes,
  };
}

function ensureAbsolute(pathValue: string, label: string): string {
  if (!pathValue || !isAbsolute(pathValue)) throw new Error(`${label} must be an absolute path`);
  return resolve(pathValue);
}

function isWithin(child: string, parent: string): boolean {
  const relation = relative(resolve(parent), resolve(child));
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

export async function prepareCapsuleTask(request: CapsuleCinemaRequest): Promise<{
  taskDirectory: string;
  outputPath: string;
  handoffPath: string;
  storyboardPath: string;
}> {
  const taskDirectory = ensureAbsolute(request.taskDirectory, "taskDirectory");
  const materialDirectory = ensureAbsolute(request.materialDirectory, "materialDirectory");
  if (!isWithin(materialDirectory, taskDirectory)) {
    throw new Error("materialDirectory must be inside taskDirectory");
  }
  await fs.mkdir(materialDirectory, { recursive: true });
  await fs.mkdir(join(taskDirectory, "inputs"), { recursive: true });
  await fs.mkdir(join(taskDirectory, "release"), { recursive: true });
  const storyboard = buildCapsuleStoryboard(request);
  const storyboardPath = join(taskDirectory, "storyboard.json");
  const handoffPath = join(taskDirectory, "inputs", "rea-video-capsule-handoff.json");
  await fs.writeFile(storyboardPath, JSON.stringify(storyboard, null, 2) + "\n", "utf8");
  await fs.writeFile(handoffPath, JSON.stringify({
    schema: "octop.rea_video_capsule_handoff.v1",
    materialDirectory,
    storyboardPath,
    breakdown: request.breakdown ?? null,
    storyboard,
  }, null, 2) + "\n", "utf8");
  return {
    taskDirectory,
    outputPath: join(taskDirectory, "release", "final_video.mp4"),
    handoffPath,
    storyboardPath,
  };
}

export async function runCapsuleCinema(
  manager: Pick<ExternalAppManager, "invoke">,
  request: CapsuleCinemaRequest,
): Promise<CapsuleCinemaResult> {
  const prepared = await prepareCapsuleTask(request);
  const storyboard = JSON.parse(await fs.readFile(prepared.storyboardPath, "utf8")) as { storyboard?: unknown[] };
  const scenes = Array.isArray(storyboard.storyboard) ? storyboard.storyboard : [];
  const videoFiles = scenes
    .map((scene) => scene && typeof scene === "object" ? stringValue((scene as Record<string, unknown>).video_path) : "")
    .filter(Boolean);
  if (videoFiles.length === 0) {
    return {
      ok: false,
      status: "unsupported",
      message: "当前 Capsule Cinema 适配器至少需要一个可用的视频镜头；不会伪造渲染成功",
      taskDirectory: prepared.taskDirectory,
      outputPath: prepared.outputPath,
      handoffPath: prepared.handoffPath,
    };
  }

  // The managed component is an MCP server; invoke the same tool the
  // re-render dialog uses instead of passing CLI arguments to it.
  const invocation = await manager.invoke("managed-capsule-cinema", {
    tool: "reassemble_workspace",
    payload: {
      workspace_dir: prepared.taskDirectory,
      video_files: videoFiles,
    },
    timeoutMs: request.timeoutMs ?? 300_000,
  });
  if (!invocation.ok) {
    const missing = invocation.code === "NOT_FOUND" || invocation.code === "COMMAND_MISSING";
    return {
      ok: false,
      status: missing ? "missing" : "failed",
      message: invocation.message,
      taskDirectory: prepared.taskDirectory,
      outputPath: prepared.outputPath,
      stdout: invocation.stdout,
      stderr: invocation.stderr,
      exitCode: invocation.exitCode,
      handoffPath: prepared.handoffPath,
    };
  }

  const outputPath = request.outputPath
    ? ensureAbsolute(request.outputPath, "outputPath")
    : prepared.outputPath;
  if (!isWithin(outputPath, prepared.taskDirectory)) {
    return {
      ok: false,
      status: "invalid",
      message: "outputPath must stay inside taskDirectory",
      taskDirectory: prepared.taskDirectory,
      outputPath: prepared.outputPath,
      handoffPath: prepared.handoffPath,
    };
  }
  if (outputPath !== prepared.outputPath) {
    await fs.copyFile(prepared.outputPath, outputPath);
  }
  return {
    ok: true,
    status: "completed",
    message: "Capsule Cinema 拼接完成",
    taskDirectory: prepared.taskDirectory,
    outputPath,
    stdout: invocation.stdout,
    stderr: invocation.stderr,
    exitCode: invocation.exitCode,
    handoffPath: prepared.handoffPath,
  };
}
