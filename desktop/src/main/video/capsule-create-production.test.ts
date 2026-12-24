import { isCapsuleWorkspace, listCapsuleWorkspaces } from "./capsule-workspaces";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { creationProducer } from "./capsule-create-production";
import { LocalLibraryStore } from "../library/store";
import type { Production } from "./capsule-create";
const job: Production = { id: "job", revision: 1, status: "running" };
const turn = {
  text: "day",
  billing: { taskId: "t", callId: "c", status: "settled" },
  draft: {
    brief: "day",
    revision: 1,
    aspectRatio: "9:16" as const,
    shots: [
      { id: "s1", seconds: 5, description: "day" },
      { id: "s2", seconds: 4, description: "sky" },
    ],
  },
};
const mp4 = Buffer.from("0000ftyp0000");
test("packaged studio stays closed; an unconfirmed backend cannot run production", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-block-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let attempts = 0;
  const env = {
    root,
    packaged: true,
    token: "token",
    store: new LocalLibraryStore("https://example.test", "alice", root),
    output: async () => root,
    studio: {
      withCreationStudio: async () => {
        attempts++;
        return null;
      },
    },
  };
  assert.equal((await creationProducer(env)(job, turn, undefined, "5")).code, "TASK_BUDGET_UNAVAILABLE");
  assert.equal(attempts, 0);
  assert.equal(
    (await creationProducer({ ...env, packaged: false })(job, turn, undefined, "5")).code,
    "STUDIO_BUDGET_UNAVAILABLE",
  );
});
test("produce and repair use separate verified workspaces; lost results never trigger a second call", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-studio-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "run");
  const tools: string[] = [];
  const produce = creationProducer({
    root,
    packaged: false,
    token: "token",
    store: new LocalLibraryStore("https://example.test", "alice", root),
    output: async () => root,
    studio: {
      withCreationStudio: async (_, budget, run) =>
        run(
          ["produce_video", "repair_scene", "reassemble_workspace"].map((name) => ({
            name,
            inputSchema: {
              properties: {
                requirements: {},
                storyboard_path: {},
                target_duration: {},
                aspect_ratio: {},
                workspace_dir: {},
                scene_id: {},
                image_prompt: {},
                video_prompt: {},
                video_files: {},
              },
            },
          })),
          async (tool, args) => {
            tools.push(tool);
            if (budget.taskId === "lost") throw Error("timeout");
            const workspace = String(args.workspace_dir ?? ws);
            if (tool === "produce_video") {
              await mkdir(ws);
              const text = await readFile(String(args.storyboard_path), "utf8");
              const doc = JSON.parse(text);
              for (const scene of doc.storyboard) {
                scene.video_path = join(ws, scene.index + ".mp4");
                await writeFile(scene.video_path, mp4);
              }
              doc.locked_input = { sha256: createHash("sha256").update(text).digest("hex") };
              await writeFile(join(ws, "storyboard.json"), JSON.stringify(doc));
            }
            if (tool === "repair_scene") {
              assert.notEqual(workspace, ws);
              assert.equal(args.scene_id, "2");
              const sb = join(workspace, "storyboard.json");
              const doc = JSON.parse(await readFile(sb, "utf8"));
              const video = join(workspace, "new.mp4");
              await writeFile(video, mp4);
              doc.storyboard[1].video_path = video;
              await writeFile(sb, JSON.stringify(doc));
              return { ok: true, code: "", message: "" };
            }
            await mkdir(join(workspace, "release"));
            const video = join(workspace, "release", "final_video.mp4");
            await writeFile(video, mp4);
            return {
              ok: true,
              code: "",
              message: "",
              data: { workspace_dir: workspace, final_video: video },
            };
          },
        ),
    },
  });
  const first = await produce(job, turn, undefined, "5");
  assert.equal(first.status, "completed");
  const before = await readFile(join(ws, "storyboard.json"), "utf8");
  const second = await produce(
    { ...job, id: "repair", revision: 2 },
    { ...turn, sceneId: "s2", draft: { ...turn.draft, revision: 2 } },
    undefined,
    "5",
    first,
  );
  assert.equal(second.status, "completed");
  assert.equal(await readFile(join(ws, "storyboard.json"), "utf8"), before);
  assert.equal((await produce({ ...job, id: "lost" }, turn, undefined, "5")).status, "unknown");
  assert.deepEqual(tools, ["produce_video", "repair_scene", "reassemble_workspace", "produce_video"]);
});

test("originals stay out of remake discovery; one selected local product image is copied and verified", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-product-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new LocalLibraryStore("https://example.test", "alice", root);
  await store.init();
  const data = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const asset = await store.add("main.png", "image/png", data);
  await store.archiveGroups([{ name: "Travel mug", itemIds: [asset.id] }]);
  const productId = (await store.listProducts())[0]!.id;
  const selection = { productId, assetIds: [asset.id], mainImageId: asset.id };
  const output = join(root, "output");
  const ws = join(output, "original");
  const references = join(ws, "work", "reference_images");
  await mkdir(references, { recursive: true });
  const remake = join(output, "existing");
  await mkdir(remake);
  await writeFile(join(remake, "storyboard.json"), "{}");
  let count = 0;
  const produce = creationProducer({
    root,
    packaged: false,
    token: "test",
    store,
    output: async () => output,
    studio: {
      withCreationStudio: async (_, budget, run) =>
        run(
          [
            {
              name: "produce_video",
              inputSchema: {
                properties: { requirements: {}, storyboard_path: {}, target_duration: {}, aspect_ratio: {} },
              },
            },
          ],
          async (tool, args) => {
            count++;
            const text = await readFile(String(args.storyboard_path), "utf8");
            const doc = JSON.parse(text);
            assert.equal(doc.octop_creation_id, budget.taskId);
            assert.equal(doc.reference_design.object_reference.user_provided_image_index, 0);
            const image = await readFile(doc.user_reference_images[0]);
            assert.deepEqual(image, data);
            await writeFile(join(references, "object_reference_from_user_0.jpg"), image);
            doc.locked_input = { sha256: createHash("sha256").update(text).digest("hex") };
            await writeFile(join(ws, "storyboard.json"), JSON.stringify(doc));
            const video = join(ws, "final.mp4");
            await writeFile(video, mp4);
            return { ok: true, code: "", message: "", data: { workspace_dir: ws, final_video: video } };
          },
        ),
    },
  });
  assert.equal((await produce(job, turn, selection, "8")).status, "completed");
  assert.equal(await isCapsuleWorkspace(ws), false);
  assert.deepEqual(
    (await listCapsuleWorkspaces(output)).map((w) => w.name),
    ["existing"],
  );
  await store.remove(asset.id);
  assert.equal(
    (await produce({ ...job, id: "missing" }, turn, selection, "8")).code,
    "MAIN_IMAGE_UNAVAILABLE",
  );
  assert.equal(count, 1);
});
