/**
 * Real media probing and subtitle validation for T-008 R2 B8.
 *
 * QA is evidence-based, not existence-based: `ffprobe` validates container,
 * codec, resolution, fps, duration and audio stream; the SRT parser validates
 * sequence numbers, timeline ordering and cue text; SHA-256 and byte size are
 * recorded in the delivery receipt. No secret or raw supplier response is
 * logged. When `ffprobe` is absent, `probe` capability is false and live
 * delivery is blocked.
 */

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Result of a real `ffprobe` inspection. */
export interface MediaProbe {
  container: string;
  video_codec: string;
  audio_codec: string | null;
  width: number;
  height: number;
  fps: number;
  /** Container duration in seconds. */
  duration_sec: number;
  /** Video bitrate in kbps. */
  bitrateKbps: number;
  /** Absolute drift between audio and video start times, ms. */
  avSyncDriftMs: number;
  /** Asset ids referenced by the rendered output. */
  usedAssets: string[];
}

/** One parsed SRT cue. */
export interface SrtCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

/** SRT validation result. */
export interface SrtParseResult {
  ok: boolean;
  cues: SrtCue[];
  problems: string[];
}

let ffprobeAvailable: boolean | undefined;

/** Whether a real `ffprobe` binary exists on this machine. */
export async function detectFfprobe(): Promise<boolean> {
  if (ffprobeAvailable !== undefined) return ffprobeAvailable;
  try {
    await execFileAsync("ffprobe", ["-version"], { timeout: 5000, windowsHide: true });
    ffprobeAvailable = true;
  } catch {
    ffprobeAvailable = false;
  }
  return ffprobeAvailable;
}

/** Allow tests to inject a cached availability result. */
export function setFfprobeAvailableForTest(value: boolean | undefined): void {
  ffprobeAvailable = value;
}

/** Probe a real media file with ffprobe (no shell interpolation). */
export async function probeMediaFile(filePath: string): Promise<MediaProbe> {
  if (!(await detectFfprobe())) {
    throw new Error("ffprobe unavailable");
  }
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-show_format", "-show_streams", "-of", "json", filePath],
    { timeout: 30_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout) as {
    format?: { format_name?: string; duration?: string; bit_rate?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      duration?: string;
      bit_rate?: string;
      start_time?: string;
    }>;
  };
  const video = parsed.streams?.find((s) => s.codec_type === "video");
  const audio = parsed.streams?.find((s) => s.codec_type === "audio");
  const [fpsNum, fpsDen] = (video?.avg_frame_rate || video?.r_frame_rate || "0/1").split("/");
  const fps = fpsDen && Number(fpsDen) > 0 ? Number(fpsNum) / Number(fpsDen) : 0;
  const vStart = Number(video?.start_time ?? 0);
  const aStart = Number(audio?.start_time ?? 0);
  return {
    container: parsed.format?.format_name ?? "",
    video_codec: video?.codec_name ?? "",
    audio_codec: audio?.codec_name ?? null,
    width: Number(video?.width ?? 0),
    height: Number(video?.height ?? 0),
    fps,
    duration_sec: Number(parsed.format?.duration ?? video?.duration ?? 0),
    bitrateKbps: Number(parsed.format?.bit_rate ?? video?.bit_rate ?? 0) / 1000,
    avSyncDriftMs: Math.abs(vStart - aStart) * 1000,
    usedAssets: [],
  };
}

/** Parse `HH:MM:SS,mmm` into milliseconds. */
function srtTimestamp(value: string): number | null {
  const m = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/.exec(value.trim());
  if (!m) return null;
  const [, h, min, s, ms] = m;
  return ((Number(h) * 3600 + Number(min) * 60 + Number(s)) * 1000) + Number(ms);
}

/** Validate SRT sequence numbers, timeline monotonicity and cue text. */
export function parseSrt(content: string): SrtParseResult {
  const problems: string[] = [];
  const cues: SrtCue[] = [];
  const blocks = content.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/).filter(Boolean);
  if (blocks.length === 0) {
    return { ok: false, cues, problems: ["SRT is empty"] };
  }
  for (let i = 0; i < blocks.length; i += 1) {
    const lines = blocks[i]!.split("\n");
    const index = Number(lines[0]?.trim());
    if (!Number.isInteger(index) || index !== i + 1) {
      problems.push(`block ${i + 1}: sequence number must be ${i + 1}, got "${lines[0] ?? ""}"`);
    }
    const timeline = lines[1] ?? "";
    const parts = timeline.split("-->");
    if (parts.length !== 2) {
      problems.push(`cue ${index}: invalid timeline "${timeline}"`);
      continue;
    }
    const startMs = srtTimestamp(parts[0] ?? "");
    const endMs = srtTimestamp(parts[1] ?? "");
    if (startMs === null || endMs === null) {
      problems.push(`cue ${index}: invalid timestamp format`);
      continue;
    }
    if (endMs <= startMs) problems.push(`cue ${index}: end <= start`);
    if (cues.length > 0 && startMs < cues[cues.length - 1]!.endMs) {
      problems.push(`cue ${index}: overlaps previous cue`);
    }
    const text = lines.slice(2).join("\n").trim();
    if (!text) problems.push(`cue ${index}: empty text`);
    cues.push({ index, startMs, endMs, text });
  }
  return { ok: problems.length === 0, cues, problems };
}

/** SHA-256 of a real file (hex). */
export async function sha256File(filePath: string): Promise<string> {
  const data = await readFile(filePath);
  return createHash("sha256").update(data).digest("hex");
}

/** Byte size of a real file. */
export async function fileSize(filePath: string): Promise<number> {
  return (await stat(filePath)).size;
}
