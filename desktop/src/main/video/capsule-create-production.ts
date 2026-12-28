import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, realpath, copyFile, writeFile, stat } from "node:fs/promises";
import { join, relative, isAbsolute, sep, resolve } from "node:path";
import type { MediaRelayConfig } from "../../shared/billing-contract";
import type { LocalLibraryStore } from "../library/store";
import type { ExternalAppManager } from "../external-apps/manager";
import type { CreateLogger, CreationDeps, Production, Selection } from "./capsule-create";
import { draftMode, videoDurationSpec } from "./capsule-create-planner";
import { produceImages, type ImageRelayReply } from "./capsule-create-images";
import { lockedDocument, validMp4, verifyProductionDetailed } from "./capsule-create-storyboard";
import { resolveCreationLibrary } from "./capsule-conversation-library";

type Environment = {
  packaged: boolean;
  mediaConfig?: () => Promise<MediaRelayConfig | null>;
  token: string;
  root: string;
  studio: Pick<ExternalAppManager, "withCreationStudio">;
  output: () => Promise<string | null>;
  store: LocalLibraryStore;
  /** Image mode: forward one `/images/generations` request through the server media relay. */
  imageRelay?: (path: string, body: Record<string, unknown>) => Promise<ImageRelayReply>;
  logger?: CreateLogger;
};
function inside(root: string, file: string) {
  const rel = relative(root, file);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const compact = (value: string, max = 200) => value.replace(/\s+/g, " ").trim().slice(0, max);
const errorSummary = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

async function stageImage(store: LocalLibraryStore, selected: Selection, dir: string) {
  await store.init();
  const checked = await resolveCreationLibrary(store, selected);
  if (!checked.ok) return null;
  const { asset, data } = await store.read(selected.mainImageId);
  if (
    asset.productId !== selected.productId ||
    !selected.assetIds.includes(asset.id) ||
    !["image/png", "image/jpeg", "image/webp"].includes(asset.mediaType) ||
    asset.usage !== "scene" ||
    hash(data) !== asset.sha256
  )
    return null;
  const ext = asset.mediaType.split("/")[1];
  const path = join(dir, "product." + ext);
  await writeFile(path, data, { flag: "wx", mode: 0o600 });
  return { path, name: checked.context.product.name, sha256: asset.sha256 };
}

// Use only the previous verified project's rendered clips. Never edit or copy an entire studio workspace.
async function stageUnchanged(
  parent: Production,
  root: string,
  candidate: string,
  target: number,
  count: number,
) {
  if (!parent.workspace || !parent.video) return null;
  const source = await realpath(parent.workspace);
  if (!inside(root, source) || !inside(source, await realpath(parent.video))) return null;
  const file = await realpath(join(source, "storyboard.json"));
  if (!inside(source, file)) return null;
  const doc = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(doc.storyboard) || doc.storyboard.length !== count) return null;
  const clips: string[] = [];
  for (let i = 0; i < count; i++) {
    if (i === target) {
      clips.push("");
      continue;
    }
    const path = doc.storyboard[i]?.video_path;
    if (typeof path !== "string" || !path.toLowerCase().endsWith(".mp4")) return null;
    const clip = await realpath(resolve(source, path));
    if (!inside(source, clip) || !(await stat(clip)).isFile()) return null;
    const dest = join(candidate, "keep-" + i + ".mp4");
    await copyFile(clip, dest);
    clips.push(dest);
  }
  return clips;
}

/**
 * Resolve the delivered MP4 of one workspace. General-video runs name the file
 * `release/<title>_<timestamp>.mp4` and record it in artifact_manifest.json,
 * so a fixed `release/final_video.mp4` lookup misses real deliverables.
 * Only files inside the workspace that pass the MP4 header check are accepted.
 */
async function workspaceFinalVideo(workspace: string): Promise<string | null> {
  const candidate = async (raw: unknown): Promise<string | null> => {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try {
      const resolved = isAbsolute(raw) ? raw : resolve(workspace, raw);
      const real = await realpath(resolved);
      return inside(workspace, real) && (await validMp4(real)) ? real : null;
    } catch {
      return null;
    }
  };
  try {
    const manifest = JSON.parse(await readFile(join(workspace, "artifact_manifest.json"), "utf8")) as Record<string, unknown>;
    const artifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
    for (const artifact of artifacts) {
      if (artifact && typeof artifact === "object" && (artifact as Record<string, unknown>).category === "final_video") {
        const found = await candidate((artifact as Record<string, unknown>).path);
        if (found) return found;
      }
    }
  } catch {
    // No manifest; fall through to the release manifests and directory scan.
  }
  for (const name of ["release_manifest.json", "release_checkpoint.json"]) {
    try {
      const doc = JSON.parse(await readFile(join(workspace, "release", name), "utf8")) as Record<string, unknown>;
      if (name === "release_manifest.json") {
        const found = await candidate(doc.final_video);
        if (found) return found;
        continue;
      }
      const checks = Array.isArray(doc.checks) ? doc.checks : [];
      for (const check of checks) {
        if (check && typeof check === "object" && (check as Record<string, unknown>).id === "final_video_exists") {
          const found = await candidate((check as Record<string, unknown>).detail);
          if (found) return found;
        }
      }
    } catch {
      // Missing or unreadable manifest; try the next source.
    }
  }
  const direct = await candidate(join(workspace, "release", "final_video.mp4"));
  if (direct) return direct;
  try {
    const entries = await readdir(join(workspace, "release"), { withFileTypes: true });
    const videos = entries
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.toLowerCase().endsWith(".mp4"))
      .map((entry) => join(workspace, "release", entry.name));
    const stamped = await Promise.all(
      videos.map(async (path) => ({ path, mtime: (await stat(path).catch(() => null))?.mtimeMs ?? 0 })),
    );
    for (const item of stamped.sort((a, b) => b.mtime - a.mtime)) {
      const found = await candidate(item.path);
      if (found) return found;
    }
  } catch {
    // No release directory; nothing to reconcile here.
  }
  return null;
}

/**
 * After an interrupted production, inspect the studio output root for the
 * exact job id written into the locked storyboard. Never resubmits or charges;
 * only reports a verified MP4 that already exists on disk.
 */
export async function reconcileProduction(
  root: string | null,
  job: Production,
): Promise<{ workspace: string; video: string } | null> {
  if (!root) return null;
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    return null;
  }
  async function visit(dir: string, depth: number): Promise<{ workspace: string; video: string } | null> {
    if (depth > 3) return null;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const workspace = join(dir, entry.name);
      const sb = join(workspace, "storyboard.json");
      try {
        const doc = JSON.parse(await readFile(sb, "utf8")) as Record<string, unknown>;
        const locked = doc.locked_input as Record<string, unknown> | undefined;
        if (
          doc.octop_creation_id === job.id &&
          locked &&
          typeof locked.sha256 === "string" &&
          locked.sha256.length > 0
        ) {
          const wsReal = await realpath(workspace);
          if (inside(rootReal, wsReal)) {
            const videoReal = await workspaceFinalVideo(wsReal);
            if (videoReal) return { workspace: wsReal, video: videoReal };
          }
        }
      } catch {
        // Not a studio workspace; continue scanning.
      }
      const nested = await visit(workspace, depth + 1);
      if (nested) return nested;
    }
    return null;
  }
  return visit(rootReal, 0);
}

export function creationProducer(env: Environment): CreationDeps["produce"] {
  return async (job, turn, selection, maxCredits, parent) => {
    const log = env.logger;
    const ref = job.id.slice(0, 8);
    const blocked = (code: string, reason: string, extra = ""): Production => {
      log?.warn(
        `[capsule-create] production blocked job=${ref} revision=${job.revision} code=${code} reason=${reason}${extra}`,
      );
      return { ...job, status: "blocked", code };
    };
    const unknown = (reason: string, extra = ""): Production => {
      log?.warn(
        `[capsule-create] production unknown job=${ref} revision=${job.revision} code=RECONCILE_REQUIRED reason=${reason}${extra}`,
      );
      return { ...job, status: "unknown", code: "RECONCILE_REQUIRED" };
    };
    const repair = !!(turn.sceneId && parent);
    const imageMode = draftMode(turn.draft) === "image";
    log?.info(
      `[capsule-create] production start job=${ref} revision=${job.revision} mode=${imageMode ? "image" : repair ? "repair" : "produce"} max_credits=${maxCredits}`,
    );
    if (env.packaged) return blocked("TASK_BUDGET_UNAVAILABLE", "packaged_shell");
    const mediaConfig = env.mediaConfig ? await env.mediaConfig().catch(() => null) : null;
    if (imageMode) {
      if (!mediaConfig?.imageEnabled) {
        log?.warn(
          `[capsule-create] production blocked job=${ref} revision=${job.revision} code=STUDIO_MEDIA_GATEWAY_MISSING reason=server_media_config_absent`,
        );
        return blocked("STUDIO_MEDIA_GATEWAY_MISSING", "server_media_config_absent");
      }
      return produceImages(env, job, turn, mediaConfig, blocked, unknown);
    }
    const mediaRelayActive = !!(mediaConfig?.imageEnabled && mediaConfig?.videoEnabled);
    if (!mediaRelayActive) {
      log?.warn(
        `[capsule-create] production blocked job=${ref} revision=${job.revision} code=STUDIO_MEDIA_GATEWAY_MISSING reason=server_media_config_absent`,
      );
      return blocked("STUDIO_MEDIA_GATEWAY_MISSING", "server_media_config_absent");
    }
    let submitted = false;
    try {
      // Upstream run_scene currently fixes 9:16 and does not expose the product reference via MCP.
      if (repair && (selection || turn.draft.aspectRatio !== "9:16"))
        return blocked(
          "REPAIR_CAPABILITY_MISSING",
          selection ? "repair_with_selection" : "repair_aspect_not_916",
        );
      const dir = join(env.root, "runs", job.id);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const anchor = selection ? await stageImage(env.store, selection, dir) : undefined;
      if (anchor === null) return blocked("MAIN_IMAGE_UNAVAILABLE", "main_image_unresolved");
      const draft = turn.draft;
      const document = {
        ...lockedDocument(draft, anchor, videoDurationSpec(mediaConfig?.video)),
        octop_creation_id: job.id,
      };
      const text = JSON.stringify(document);
      const fingerprint = hash(text);
      const path = join(dir, "storyboard.json");
      await writeFile(path, text, { mode: 0o600, flag: "wx" });
      const budget = { taskId: job.id, maxCredits, confirmed: true as const };
      const outcome = await env.studio.withCreationStudio(env.token, budget, async (tools, call) => {
        const missing = (name: string, fields: string[]) => {
          const props = tools.find((t) => t.name === name)?.inputSchema?.properties;
          if (!props || typeof props !== "object") return `tool:${name}`;
          const absent = fields.filter((k) => !Object.hasOwn(props, k));
          return absent.length ? `${name}:${absent.join(",")}` : "";
        };
        const missingCapability = repair
          ? missing("repair_scene", ["workspace_dir", "scene_id", "image_prompt", "video_prompt"]) ||
            missing("reassemble_workspace", ["workspace_dir", "video_files"])
          : missing("produce_video", ["requirements", "storyboard_path", "target_duration", "aspect_ratio"]);
        if (missingCapability)
          return blocked("STUDIO_CAPABILITY_MISSING", "tool_schema_missing", ` missing=${missingCapability}`);
        if (repair && parent) {
          const root = await env.output();
          if (!root) return blocked("OUTPUT_UNAVAILABLE", "output_root_missing");
          const index = draft.shots.findIndex((s) => s.id === turn.sceneId);
          const shot = draft.shots[index];
          if (!shot) return blocked("SCENE_NOT_FOUND", "scene_missing", ` scene=${String(turn.sceneId ?? "-")}`);
          const workspace = join(root, "create-" + job.id);
          await mkdir(workspace, { mode: 0o700 });
          const clips = await stageUnchanged(parent, root, workspace, index, draft.shots.length);
          if (!clips) return blocked("PARENT_CLIPS_MISSING", "parent_clips_unavailable");
          const candidate = {
            ...document,
            locked_input: { sha256: fingerprint },
            storyboard: document.storyboard.map((s, i) => ({ ...s, video_path: clips[i] })),
          };
          const sb = join(workspace, "storyboard.json");
          await writeFile(sb, JSON.stringify(candidate), { flag: "wx", mode: 0o600 });
          submitted = true;
          const fixed = await call("repair_scene", {
            workspace_dir: workspace,
            scene_id: String(index + 1),
            image_prompt: shot.description,
            video_prompt: shot.description,
          });
          if (!fixed.ok) {
            return unknown(
              "repair_scene_failed",
              ` tool_code=${fixed.code || "-"} message=${compact(fixed.message)}`,
            );
          }
          const rel = JSON.parse(await readFile(sb, "utf8")).storyboard[index].video_path;
          if (!rel) return unknown("repair_scene_no_video_path");
          const replacement = await realpath(resolve(workspace, rel));
          if (!inside(workspace, replacement) || !replacement.endsWith(".mp4"))
            return unknown("repair_scene_invalid_video_path");
          clips[index] = replacement;
          const assembled = await call("reassemble_workspace", {
            workspace_dir: workspace,
            video_files: clips,
          });
          if (!assembled.ok) {
            return unknown(
              "reassemble_failed",
              ` tool_code=${assembled.code || "-"} message=${compact(assembled.message)}`,
            );
          }
          const verification = await verifyProductionDetailed(
            root,
            {
              ...assembled,
              data: { workspace_dir: workspace, final_video: join(workspace, "release", "final_video.mp4") },
            },
            fingerprint,
            false,
          );
          if (!verification.ok) return unknown("verify_failed", ` detail=${verification.reason}`);
          log?.info(`[capsule-create] production completed job=${ref} revision=${job.revision} mode=repair`);
          return {
            ...job,
            workspace: verification.workspace,
            video: verification.video,
            status: "completed" as const,
          };
        }
        submitted = true;
        const result = await call("produce_video", {
          requirements: draft.brief,
          storyboard_path: path,
          target_duration: Math.ceil(draft.shots.reduce((sum, s) => sum + s.seconds, 0)),
          aspect_ratio: draft.aspectRatio,
          capsule_params: {
            image_engine: "minimax-image-01",
            video_engine: mediaConfig?.video?.engine ?? "gateway-minimax-hailuo-2.3",
            ...(mediaConfig?.video?.resolution
              ? { video_resolution: mediaConfig.video.resolution }
              : {}),
          },
        });
        if (!result.ok) {
          return unknown(
            "produce_video_failed",
            ` tool_code=${result.code || "-"} message=${compact(result.message)}`,
          );
        }
        const root = await env.output();
        if (!root) return unknown("output_root_missing");
        const verification = await verifyProductionDetailed(root, result, fingerprint, anchor?.sha256 ?? false);
        if (!verification.ok) return unknown("verify_failed", ` detail=${verification.reason}`);
        log?.info(`[capsule-create] production completed job=${ref} revision=${job.revision} mode=produce`);
        return {
          ...job,
          workspace: verification.workspace,
          video: verification.video,
          status: "completed" as const,
        };
      });
      if (!outcome) return blocked("STUDIO_BUDGET_UNAVAILABLE", "studio_session_unavailable");
      return outcome;
    } catch (error) {
      if (submitted) {
        return unknown("exception_after_submit", ` error=${compact(errorSummary(error))}`);
      }
      return blocked("PREFLIGHT_FAILED", "exception_before_submit", ` error=${compact(errorSummary(error))}`);
    }
  };
}
