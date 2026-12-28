import { isCapsuleWorkspace, listCapsuleWorkspaces } from "./capsule-workspaces";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { creationProducer, reconcileProduction } from "./capsule-create-production";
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
const serverMediaConfig = async () => ({
  providerId: "newapi-default",
  imageEnabled: true,
  videoEnabled: true,
  imageModel: "image-01",
  videoModel: "MiniMax-Hailuo-2.3",
});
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
    (await creationProducer({ ...env, packaged: false, mediaConfig: serverMediaConfig })(job, turn, undefined, "5")).code,
    "STUDIO_BUDGET_UNAVAILABLE",
  );
});
test("produce and repair use separate verified workspaces; lost results never trigger a second call", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-studio-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "run");
  const tools: string[] = [];
  const logs: string[] = [];
  const logger = { info: (line: string) => logs.push(line), warn: (line: string) => logs.push(line) };
  const produce = creationProducer({
    mediaConfig: serverMediaConfig,
    root,
    logger,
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
  assert.ok(logs.some((line) => line.includes("production start job=lost revision=1 mode=produce max_credits=5")));
  assert.ok(
    logs.some(
      (line) =>
        line.includes("production unknown job=lost revision=1 code=RECONCILE_REQUIRED reason=exception_after_submit") &&
        line.includes("timeout"),
    ),
  );
  assert.ok(logs.some((line) => line.includes("production completed job=job revision=1 mode=produce")));
});

test("production logs distinguish tool failure and verification failure reasons", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-log-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const logs: string[] = [];
  const logger = { info: (line: string) => logs.push(line), warn: (line: string) => logs.push(line) };
  const mk = (toolResult: (workspace: string) => unknown, mediaReady = true) =>
    creationProducer({
      root,
      logger,
      packaged: false,
      mediaConfig: mediaReady ? serverMediaConfig : async () => null,
      token: "token",
      store: new LocalLibraryStore("https://example.test", "alice", root),
      output: async () => root,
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
            async () => {
              const workspace = join(root, "ws-" + budget.taskId);
              await mkdir(workspace, { recursive: true });
              return (await toolResult(workspace)) as never;
            },
          ),
      },
    });
  const toolFailed = await mk(() => ({ ok: false, code: "PRODUCE_FAILED", message: "boom" }))(
    { ...job, id: "tool-fail-1" },
    turn,
    undefined,
    "5",
  );
  assert.equal(toolFailed.status, "unknown");
  assert.ok(
    logs.some((line) =>
      line.includes(
        "production unknown job=tool-fai revision=1 code=RECONCILE_REQUIRED reason=produce_video_failed tool_code=PRODUCE_FAILED message=boom",
      ),
    ),
  );
  const noGateway = await mk(
    () => ({ ok: false, code: "MCP_TOOL_FAILED", message: "Missing required env var: ARK_API_KEY" }),
    false,
  )({ ...job, id: "no-gateway-1" }, turn, undefined, "5");
  assert.equal(noGateway.status, "blocked");
  assert.equal("code" in noGateway ? noGateway.code : "", "STUDIO_MEDIA_GATEWAY_MISSING");
  const badVideo = await mk(async (workspace) => {
    const video = join(workspace, "final.mp4");
    await writeFile(video, Buffer.from("not-an-mp4"));
    return { ok: true, code: "", message: "", data: { workspace_dir: workspace, final_video: video } };
  });
  const verified = await badVideo({ ...job, id: "verify-fail-1" }, turn, undefined, "5");
  assert.equal(verified.status, "unknown");
  assert.ok(
    logs.some((line) =>
      line.includes(
        "production unknown job=verify-f revision=1 code=RECONCILE_REQUIRED reason=verify_failed detail=",
      ),
    ),
  );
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
    mediaConfig: serverMediaConfig,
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

test("reconcileProduction recovers only a verified MP4 bound to the exact job id", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-reconcile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "run-1");
  await mkdir(join(ws, "release"), { recursive: true });
  await writeFile(join(ws, "release", "final_video.mp4"), mp4);
  await writeFile(
    join(ws, "storyboard.json"),
    JSON.stringify({
      octop_creation_id: "job-1",
      locked_input: { sha256: "abc" },
    }),
  );
  assert.equal(await reconcileProduction(root, { ...job, id: "job-2", status: "unknown" }), null);
  const found = await reconcileProduction(root, { ...job, id: "job-1", status: "unknown" });
  assert.equal(found?.video, join(ws, "release", "final_video.mp4"));
  assert.equal(await reconcileProduction(null, { ...job, id: "job-1", status: "unknown" }), null);
});

test("reconcileProduction accepts the general-video release name recorded in artifact_manifest", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-reconcile-manifest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "general_video_20261228_053307_041851");
  const delivered = join(ws, "release", "城市通勤_20261228_053702.mp4");
  await mkdir(join(ws, "release"), { recursive: true });
  await writeFile(delivered, mp4);
  await writeFile(
    join(ws, "artifact_manifest.json"),
    JSON.stringify({ artifacts: [{ category: "final_video", path: delivered }] }),
  );
  await writeFile(
    join(ws, "storyboard.json"),
    JSON.stringify({ octop_creation_id: "job-general", locked_input: { sha256: "abc" } }),
  );
  const found = await reconcileProduction(root, { ...job, id: "job-general", status: "unknown" });
  assert.equal(found?.workspace, ws);
  assert.equal(found?.video, delivered);
});

test("reconcileProduction falls back to a valid MP4 under release when no manifest exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-reconcile-scan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "run");
  const delivered = join(ws, "release", "成片_20261228.mp4");
  await mkdir(join(ws, "release"), { recursive: true });
  await writeFile(delivered, mp4);
  await writeFile(join(ws, "release", "notes.mp4"), "not an mp4");
  await writeFile(
    join(ws, "storyboard.json"),
    JSON.stringify({ octop_creation_id: "job-scan", locked_input: { sha256: "abc" } }),
  );
  const found = await reconcileProduction(root, { ...job, id: "job-scan", status: "unknown" });
  assert.equal(found?.video, delivered);
});

test("reconcileProduction rejects a manifest video outside the workspace", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-reconcile-escape-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "run");
  const outside = join(root, "outside.mp4");
  await mkdir(join(ws, "release"), { recursive: true });
  await writeFile(outside, mp4);
  await writeFile(
    join(ws, "artifact_manifest.json"),
    JSON.stringify({ artifacts: [{ category: "final_video", path: outside }] }),
  );
  await writeFile(
    join(ws, "storyboard.json"),
    JSON.stringify({ octop_creation_id: "job-escape", locked_input: { sha256: "abc" } }),
  );
  assert.equal(
    await reconcileProduction(root, { ...job, id: "job-escape", status: "unknown" }),
    null,
  );
});

test("capsule_params.video_engine follows the server-issued video engine", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-engine-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const captured: Array<Record<string, unknown>> = [];
  const produce = creationProducer({
    root,
    packaged: false,
    token: "token",
    store: new LocalLibraryStore("https://example.test", "alice", root),
    output: async () => root,
    mediaConfig: async () => ({
      providerId: "newapi-default",
      imageEnabled: true,
      videoEnabled: true,
      imageModel: "image-01",
      videoModel: "MiniMax-H3-Lite",
      video: {
        model: "MiniMax-H3-Lite",
        engine: "gateway-minimax-h3",
        resolution: "480P",
        h3: {
          allowedModels: ["MiniMax-H3-Lite"],
          submitPath: "/v2/video_generation",
          queryPath: "/v2/query/video_generation/{task_id}",
        },
      },
    }),
    studio: {
      withCreationStudio: async (_token, _budget, run) =>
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
            if (tool === "produce_video") captured.push(args as Record<string, unknown>);
            return { ok: false, code: "MCP_TOOL_FAILED", message: "stop" };
          },
        ),
    },
  });
  assert.equal((await produce(job, turn, undefined, "5")).status, "unknown");
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0]?.capsule_params, {
    image_engine: "minimax-image-01",
    video_engine: "gateway-minimax-h3",
    video_resolution: "480P",
  });
});

test("capsule_params falls back to the legacy HL2.3 engine when the server omits video", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-engine-legacy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const captured: Array<Record<string, unknown>> = [];
  const produce = creationProducer({
    root,
    packaged: false,
    token: "token",
    store: new LocalLibraryStore("https://example.test", "alice", root),
    output: async () => root,
    mediaConfig: serverMediaConfig,
    studio: {
      withCreationStudio: async (_token, _budget, run) =>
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
            if (tool === "produce_video") captured.push(args as Record<string, unknown>);
            return { ok: false, code: "MCP_TOOL_FAILED", message: "stop" };
          },
        ),
    },
  });
  assert.equal((await produce(job, turn, undefined, "5")).status, "unknown");
  assert.deepEqual(captured[0]?.capsule_params, {
    image_engine: "minimax-image-01",
    video_engine: "gateway-minimax-hailuo-2.3",
  });
});
