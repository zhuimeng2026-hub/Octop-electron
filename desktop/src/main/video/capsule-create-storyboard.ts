import { createHash } from "node:crypto";
import { lstat, open, readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ExternalAppInvokeResult } from "../../shared/ipc-contract";
import type { Draft } from "../../shared/capsule-conversation";

export type LockedScene = {
  scene_id: number;
  index: number;
  description: string;
  duration: number;
  image_prompt_chinese: string;
  video_prompt_chinese: string;
  video_generation_type: "image_to_video";
  use_style_reference: false;
  needs_reference?: true;
  reference_type?: "object";
  reference_ids?: ["object_reference"];
};

export type LockedStoryboardDocument = {
  video_title: string;
  storyboard: LockedScene[];
  planning_results: {
    plan_result: Record<string, never>;
    story_result: { title: string };
    voice_result: Record<string, never>;
    music_result: Record<string, never>;
    sound_effects_result: Record<string, never>;
    engine_result: Record<string, never>;
    reference_result: LockedStoryboardDocument["reference_design"];
    art_style_result: Record<string, never>;
  };
  reference_design: {
    characters: [];
    object_reference?: {
      object_name: string;
      use_user_provided: true;
      user_provided_image_index: 0;
    };
  };
  user_reference_images?: [string];
};

export function lockedDocument(
  draft: Draft,
  anchor?: { path: string; name: string },
): LockedStoryboardDocument {
  const reference_design = anchor
    ? {
        characters: [] as [],
        object_reference: {
          object_name: anchor.name,
          use_user_provided: true as const,
          user_provided_image_index: 0 as const,
        },
      }
    : { characters: [] as [] };

  const storyboard = draft.shots.map(
    (shot, index): LockedScene => ({
      scene_id: index + 1,
      index: index + 1,
      description: shot.description,
      duration: shot.seconds,
      image_prompt_chinese: shot.description,
      video_prompt_chinese: shot.description,
      video_generation_type: "image_to_video",
      use_style_reference: false,
      ...(anchor
        ? {
            needs_reference: true as const,
            reference_type: "object" as const,
            reference_ids: ["object_reference"] as ["object_reference"],
          }
        : {}),
    }),
  );

  const planning_results = {
    plan_result: {},
    story_result: { title: draft.brief.slice(0, 80) },
    voice_result: {},
    music_result: {},
    sound_effects_result: {},
    engine_result: {},
    reference_result: reference_design,
    art_style_result: {},
  };

  return {
    video_title: draft.brief.slice(0, 80),
    storyboard,
    planning_results,
    reference_design,
    ...(anchor ? { user_reference_images: [anchor.path] as [string] } : {}),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strictChild(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function unwrapData(value: unknown): Record<string, unknown> | null {
  const outer = record(value);
  if (!outer || outer.ok === false) return null;
  const nested = record(outer.data);
  return nested && "workspace_dir" in nested ? nested : outer;
}

async function validMp4(path: string): Promise<boolean> {
  if (!basename(path).toLowerCase().endsWith(".mp4")) return false;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size < 12) return false;
    const handle = await open(path, "r");
    try {
      const header = Buffer.alloc(8);
      const read = await handle.read(header, 0, header.length, 0);
      return read.bytesRead === header.length && header.subarray(4, 8).toString("ascii") === "ftyp";
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

async function hasAnchorEvidence(workspace: string, digest: string): Promise<boolean> {
  const root = workspace;
  async function visit(dir: string, depth: number): Promise<boolean> {
    if (depth > 3) return false;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.isFile() && entry.name === "object_reference_from_user_0.jpg") {
        try {
          const info = await stat(path);
          if (
            info.isFile() &&
            info.size > 0 &&
            createHash("sha256")
              .update(await readFile(path))
              .digest("hex") === digest
          )
            return true;
        } catch {
          return false;
        }
      }
      if (entry.isDirectory() && (await visit(path, depth + 1))) return true;
    }
    return false;
  }
  return visit(root, 0);
}

export async function verifyProduction(
  root: string,
  result: ExternalAppInvokeResult,
  expectedHash: string,
  withAnchor: string | false,
): Promise<{ workspace: string; video: string } | null> {
  if (!result.ok || !isAbsolute(root) || !expectedHash) return null;
  const data = unwrapData(result.data);
  const workspaceInput = data?.workspace_dir;
  const videoInput = data?.final_video;
  if (typeof workspaceInput !== "string" || typeof videoInput !== "string") return null;
  if (!isAbsolute(workspaceInput) || !isAbsolute(videoInput)) return null;
  if (workspaceInput.includes("..") || videoInput.includes("..")) return null;

  let rootReal: string;
  let workspaceReal: string;
  let videoReal: string;
  try {
    rootReal = await realpath(resolve(root));
    workspaceReal = await realpath(workspaceInput);
    videoReal = await realpath(videoInput);
  } catch {
    return null;
  }
  if (!strictChild(rootReal, workspaceReal) || !strictChild(workspaceReal, videoReal)) return null;
  if (!(await validMp4(videoReal))) return null;

  try {
    const storyboardPath = join(workspaceReal, "storyboard.json");
    const storyboardStat = await lstat(storyboardPath);
    if (storyboardStat.isSymbolicLink() || !storyboardStat.isFile()) return null;
    const locked = JSON.parse(await readFile(storyboardPath, "utf8")) as unknown;
    const lockedRecord = record(locked);
    const inputRecord = record(lockedRecord?.locked_input);
    if (inputRecord?.sha256 !== expectedHash) return null;
  } catch {
    return null;
  }
  if (withAnchor && !(await hasAnchorEvidence(workspaceReal, withAnchor))) return null;
  return { workspace: workspaceReal, video: videoReal };
}
