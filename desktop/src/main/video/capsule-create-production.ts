import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, copyFile, writeFile, stat } from "node:fs/promises";
import { join, relative, isAbsolute, sep, resolve } from "node:path";
import type { LocalLibraryStore } from "../library/store";
import type { ExternalAppManager } from "../external-apps/manager";
import type { CreationDeps, Production, Selection } from "./capsule-create";
import { lockedDocument, verifyProduction } from "./capsule-create-storyboard";
import { resolveCreationLibrary } from "./capsule-conversation-library";

type Environment = {
  packaged: boolean;
  token: string;
  root: string;
  studio: Pick<ExternalAppManager, "withCreationStudio">;
  output: () => Promise<string | null>;
  store: LocalLibraryStore;
};
function inside(root: string, file: string) {
  const rel = relative(root, file);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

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

export function creationProducer(env: Environment): CreationDeps["produce"] {
  return async (job, turn, selection, maxCredits, parent) => {
    const blocked = (code: string): Production => ({ ...job, status: "blocked", code });
    const unknown = (): Production => ({ ...job, status: "unknown", code: "RECONCILE_REQUIRED" });
    if (env.packaged) return blocked("TASK_BUDGET_UNAVAILABLE");
    let submitted = false;
    try {
      const repair = !!(turn.sceneId && parent);
      // Upstream run_scene currently fixes 9:16 and does not expose the product reference via MCP.
      if (repair && (selection || turn.draft.aspectRatio !== "9:16"))
        return blocked("REPAIR_CAPABILITY_MISSING");
      const dir = join(env.root, "runs", job.id);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const anchor = selection ? await stageImage(env.store, selection, dir) : undefined;
      if (anchor === null) return blocked("MAIN_IMAGE_UNAVAILABLE");
      const draft = turn.draft;
      const document = { ...lockedDocument(draft, anchor), octop_creation_id: job.id };
      const text = JSON.stringify(document);
      const fingerprint = hash(text);
      const path = join(dir, "storyboard.json");
      await writeFile(path, text, { mode: 0o600, flag: "wx" });
      const budget = { taskId: job.id, maxCredits, confirmed: true as const };
      const outcome = await env.studio.withCreationStudio(env.token, budget, async (tools, call) => {
        const has = (name: string, fields: string[]) => {
          const props = tools.find((t) => t.name === name)?.inputSchema?.properties;
          return !!props && typeof props === "object" && fields.every((k) => Object.hasOwn(props, k));
        };
        if (
          repair
            ? !has("repair_scene", ["workspace_dir", "scene_id", "image_prompt", "video_prompt"]) ||
              !has("reassemble_workspace", ["workspace_dir", "video_files"])
            : !has("produce_video", ["requirements", "storyboard_path", "target_duration", "aspect_ratio"])
        )
          return blocked("STUDIO_CAPABILITY_MISSING");
        if (repair && parent) {
          const root = await env.output();
          if (!root) return blocked("OUTPUT_UNAVAILABLE");
          const index = draft.shots.findIndex((s) => s.id === turn.sceneId);
          const shot = draft.shots[index];
          if (!shot) return blocked("SCENE_NOT_FOUND");
          const workspace = join(root, "create-" + job.id);
          await mkdir(workspace, { mode: 0o700 });
          const clips = await stageUnchanged(parent, root, workspace, index, draft.shots.length);
          if (!clips) return blocked("PARENT_CLIPS_MISSING");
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
          if (!fixed.ok) return unknown();
          const rel = JSON.parse(await readFile(sb, "utf8")).storyboard[index].video_path;
          if (!rel) return unknown();
          const replacement = await realpath(resolve(workspace, rel));
          if (!inside(workspace, replacement) || !replacement.endsWith(".mp4")) return unknown();
          clips[index] = replacement;
          const assembled = await call("reassemble_workspace", {
            workspace_dir: workspace,
            video_files: clips,
          });
          if (!assembled.ok) return unknown();
          const verified = await verifyProduction(
            root,
            {
              ...assembled,
              data: { workspace_dir: workspace, final_video: join(workspace, "release", "final_video.mp4") },
            },
            fingerprint,
            false,
          );
          return verified ? { ...job, ...verified, status: "completed" as const } : unknown();
        }
        submitted = true;
        const result = await call("produce_video", {
          requirements: draft.brief,
          storyboard_path: path,
          target_duration: Math.ceil(draft.shots.reduce((sum, s) => sum + s.seconds, 0)),
          aspect_ratio: draft.aspectRatio,
        });
        const root = await env.output();
        const verified = root && (await verifyProduction(root, result, fingerprint, anchor?.sha256 ?? false));
        return verified ? { ...job, ...verified, status: "completed" as const } : unknown();
      });
      return outcome ?? blocked("STUDIO_BUDGET_UNAVAILABLE");
    } catch {
      return submitted ? unknown() : blocked("PREFLIGHT_FAILED");
    }
  };
}
