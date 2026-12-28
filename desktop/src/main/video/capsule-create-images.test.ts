import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { creationProducer } from "./capsule-create-production";
import { decodeImagePayload, relayErrorDetail } from "./capsule-create-images";
import { creationRequest, type CreationDeps, type Production } from "./capsule-create";
import { detectCreationMode } from "./capsule-create-planner";
import type { BudgetQuote } from "../../shared/billing-contract";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
const imageConfig = async () => ({
  providerId: "newapi-default",
  imageEnabled: true,
  videoEnabled: false,
  imageModel: "image-01",
  videoModel: null,
});
const imageTurn = {
  text: "生成一张皮卡丘的图片",
  billing: { taskId: "t", callId: "c", status: "settled" },
  draft: {
    brief: "生成一张皮卡丘的图片",
    revision: 1,
    aspectRatio: "9:16" as const,
    mode: "image" as const,
    shots: [
      { id: "s1", seconds: 1, description: "黄色电气鼠在森林里", kind: "still" as const },
      { id: "s2", seconds: 1, description: "皮卡丘特写", kind: "still" as const },
    ],
  },
};

test("decodeImagePayload accepts OpenAI b64_json and MiniMax image_base64 shapes", () => {
  assert.equal(decodeImagePayload({ data: [{ b64_json: png.toString("base64") }] })?.ok, true);
  assert.equal(decodeImagePayload({ data: { image_base64: [png.toString("base64")] } })?.ok, true);
  assert.deepEqual(decodeImagePayload({ data: [{ b64_json: "not-an-image" }] }), { ok: false, reason: "invalid_image" });
  assert.deepEqual(decodeImagePayload({ error: { message: "bad" } }), { ok: false, reason: "provider_error" });
});

test("image mode calls only /images/generations, writes images and never calls the video studio", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-image-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  let studioAttempts = 0;
  const logs: string[] = [];
  const logger = { info: (line: string) => logs.push(line), warn: (line: string) => logs.push(line) };
  const job: Production = { id: "img-job", revision: 1, status: "running" };
  const producer = creationProducer({
    root,
    logger,
    packaged: false,
    token: "token",
    store: { read: async () => ({ asset: {}, data: Buffer.alloc(0) }) } as never,
    output: async () => root,
    mediaConfig: imageConfig,
    studio: {
      withCreationStudio: async () => {
        studioAttempts++;
        return null;
      },
    },
    imageRelay: async (path, body) => {
      calls.push({ path, body });
      return {
        ok: true,
        status: 200,
        contentType: "application/json",
        body: Buffer.from(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] })),
      };
    },
  });
  const done = await producer(job, imageTurn, undefined, "5");
  assert.equal(done.status, "completed");
  assert.equal(studioAttempts, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.path, "/images/generations");
  assert.equal(calls[0]?.body.aspect_ratio, "9:16");
  assert.equal(calls[0]?.body.model, "image-01");
  assert.equal(calls[0]?.body.prompt, "黄色电气鼠在森林里");
  // The server relay requires OCTOP-APP-1 call meta on every image request.
  assert.equal(calls[0]?.body.task_id, "img-job");
  assert.equal(typeof calls[0]?.body.call_id, "string");
  assert.ok(String(calls[0]?.body.call_id).length >= 8);
  assert.notEqual(calls[0]?.body.call_id, calls[1]?.body.call_id);
  assert.equal(done.images?.length, 2);
  const files = await readdir(join(root, "runs", "img-job", "images"));
  assert.deepEqual(files.sort(), ["s1.png", "s2.png"]);
  const manifest = JSON.parse(await readFile(join(root, "runs", "img-job", "images.json"), "utf8"));
  assert.equal(manifest.octop_creation_id, "img-job");
  assert.equal(manifest.shots.length, 2);
  assert.ok(logs.some((line) => line.includes("production completed job=img-job revision=1 mode=image")));
});

test("image mode blocks when the server has no image model and does not call anything", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-image-block-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let relayCalls = 0;
  const blocked = await creationProducer({
    root,
    packaged: false,
    token: "token",
    store: {} as never,
    output: async () => root,
    mediaConfig: async () => ({ providerId: "p", imageEnabled: false, videoEnabled: false, imageModel: null, videoModel: null }),
    studio: { withCreationStudio: async () => null },
    imageRelay: async () => {
      relayCalls++;
      return { ok: false, code: "X", status: 503 };
    },
  })({ id: "img-block", revision: 1, status: "running" }, imageTurn, undefined, "5");
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.code, "STUDIO_MEDIA_GATEWAY_MISSING");
  assert.equal(relayCalls, 0);
});

test("image mode surfaces a relay HTTP rejection as a blocked job with the server code", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-image-reject-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const blocked = await creationProducer({
    root,
    packaged: false,
    token: "token",
    store: {} as never,
    output: async () => root,
    mediaConfig: imageConfig,
    studio: { withCreationStudio: async () => null },
    imageRelay: async () => ({
      ok: true,
      status: 402,
      contentType: "application/json",
      body: Buffer.from(JSON.stringify({ error: { code: "CREDIT_INSUFFICIENT", message: "no credits" } })),
    }),
  })({ id: "img-reject", revision: 1, status: "running" }, imageTurn, undefined, "5");
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.code, "CREDIT_INSUFFICIENT");
});

test("relayErrorDetail summarizes a FastAPI 422 body without leaking the prompt", () => {
  const body = Buffer.from(
    JSON.stringify({
      detail: [
        { loc: ["body", "task_id"], msg: "Field required", input: "secret prompt text" },
        { loc: ["body", "call_id"], msg: "Field required" },
      ],
    }),
  );
  const detail = relayErrorDetail(body);
  assert.match(detail, /body\.task_id:Field required/);
  assert.match(detail, /body\.call_id:Field required/);
  assert.equal(detail.includes("secret prompt text"), false);
});

test("creationRequest image mode quotes with mode, produces images and exports them without video", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-image-flow-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const billing = {
    taskId: "t",
    callId: "c",
    status: "payment_required",
    quote: { quoteId: "q", pricingVersion: 1, estimatedQuota: 1, submittable: true } as BudgetQuote,
  };
  let plannerMode: unknown;
  const exported: Array<{ id: string; index: number }> = [];
  const deps: CreationDeps = {
    root,
    library: async () => null,
    prepare: async (messages, ack) => {
      if (!ack) return { state: "quote_required", billing };
      const text = String(messages[1]?.content ?? "");
      plannerMode = /IMAGE-ONLY/.test(text) ? "image" : "video";
      return {
        state: "ready",
        finalBilling: () => billing,
        complete: async () => ({
          ok: true,
          content: JSON.stringify({ shots: [{ id: "s1", kind: "still", seconds: 1, description: "皮卡丘" }] }),
          billingStatus: "settled",
          finishReason: "stop",
        }),
      };
    },
    produce: creationProducer({
      root,
      packaged: false,
      token: "token",
      store: {} as never,
      output: async () => root,
      mediaConfig: imageConfig,
      studio: { withCreationStudio: async () => null },
      imageRelay: async () => ({
        ok: true,
        status: 200,
        contentType: "application/json",
        body: Buffer.from(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] })),
      }),
    }),
    exposeImage: async () => "octop://app/video/creation-image/" + "a".repeat(64),
    exportImage: async (job, index) => {
      exported.push({ id: job.id, index });
      return true;
    },
    exportVideo: async () => {
      throw new Error("video export must not be called in image mode");
    },
  };
  const quoted = await creationRequest(deps, {
    op: "quote",
    text: "生成一张皮卡丘的图片",
    aspectRatio: "9:16",
    expectedRevision: 0,
  });
  assert.ok("projectId" in quoted && quoted.projectId);
  const projectId = quoted.projectId;
  const confirmed = await creationRequest(deps, {
    op: "confirm",
    confirmed: true,
    projectId,
    quoteId: "q",
    expectedRevision: 0,
  });
  assert.equal(confirmed.ok, true);
  assert.equal(plannerMode, "image");
  const draft = "project" in confirmed ? confirmed.project?.turns[0]?.draft : undefined;
  assert.equal(draft?.mode, "image");
  assert.equal(draft?.shots[0]?.kind, "still");
  const produced = await creationRequest(deps, {
    op: "produce",
    projectId,
    expectedRevision: 1,
    confirmed: true,
    maxCredits: "5",
  });
  assert.equal(produced.ok, true);
  const job = "project" in produced ? produced.project?.jobs[0] : undefined;
  assert.equal(job?.status, "completed");
  assert.deepEqual(job?.imageUrls, ["octop://app/video/creation-image/" + "a".repeat(64)]);
  const exportedReply = await creationRequest(deps, { op: "export", projectId, jobId: job!.id });
  assert.deepEqual(exportedReply, { ok: true });
  assert.deepEqual(exported, [{ id: job!.id, index: 0 }]);
});

test("creationRequest keeps video mode for an explicit video brief", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-video-mode-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const billing = {
    taskId: "t",
    callId: "c",
    status: "payment_required",
    quote: { quoteId: "q", pricingVersion: 1, estimatedQuota: 1, submittable: true } as BudgetQuote,
  };
  let plannerMode: unknown;
  const deps: CreationDeps = {
    root,
    library: async () => null,
    prepare: async (messages, ack) =>
      ack
        ? {
            state: "ready",
            finalBilling: () => billing,
            complete: async () => {
              plannerMode = /IMAGE-ONLY/.test(String(messages[1]?.content ?? "")) ? "image" : "video";
              return {
                ok: true,
                content: JSON.stringify({ shots: [{ id: "s1", kind: "video", seconds: 6, description: "晨光" }] }),
                billingStatus: "settled",
                finishReason: "stop",
              };
            },
          }
        : { state: "quote_required", billing },
    produce: async (job) => ({ ...job, status: "blocked" }),
  };
  const first = await creationRequest(deps, { op: "quote", text: "做一段 6 秒视频", aspectRatio: "9:16", expectedRevision: 0 });
  assert.ok("projectId" in first && first.projectId);
  await creationRequest(deps, { op: "confirm", confirmed: true, projectId: first.projectId, quoteId: "q", expectedRevision: 0 });
  assert.equal(plannerMode, "video");
  assert.equal(detectCreationMode("做一段 6 秒视频"), "video");
  assert.equal(detectCreationMode("生成一张皮卡丘的图片"), "image");
});
