import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPlanPrompt,
  extractJsonObject,
  normalizeModelPlan,
  planCapsuleEditWithModel,
} from "./capsule-agent-llm";
import type { CapsuleSnapshot } from "./capsule-agent";

const snapshot: CapsuleSnapshot = {
  revision: "rev-1",
  duration_ms: 9000,
  shots: [
    { id: "shot_001", start_ms: 0, end_ms: 3000, label: "橘猫特写" },
    { id: "shot_002", start_ms: 3000, end_ms: 6000, label: "摊位全景" },
    { id: "shot_003", start_ms: 6000, end_ms: 9000, label: "夜色街道" },
  ],
  dialogue: [
    { id: "shot_001", start_ms: 0, end_ms: 3000, text: "今天也营业。" },
    { id: "shot_002", start_ms: 3000, end_ms: 6000, text: "" },
  ],
  captions: [{ id: "shot_001", start_ms: 0, end_ms: 3000, text: "今天也营业" }],
  capabilities: { image_region: { enabled: true } },
  voices: [{ id: "windows/Xiaoxiao", language: "zh" }],
};

function reply(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

test("the JSON object is pulled out of prose and code fences", () => {
  const bare = extractJsonObject('{"kind":"video"}');
  assert.deepEqual(bare, { kind: "video" });

  const fenced = extractJsonObject(
    'Here you go:\n```json\n{"kind":"video","prompt":"a"}\n```\nHope that helps.',
  );
  assert.deepEqual(fenced, { kind: "video", prompt: "a" });

  // A brace inside a string must not end the object early.
  const tricky = extractJsonObject('{"kind":"video","prompt":"a } b"}');
  assert.deepEqual(tricky, { kind: "video", prompt: "a } b" });

  assert.equal(extractJsonObject("no object here"), null);
});

test("the prompt carries the shots, the voices and the request", () => {
  const prompt = buildPlanPrompt({ intent: "修一下第三个镜头的角色", snapshot });
  assert.match(prompt, /shot_003/);
  assert.match(prompt, /windows\/Xiaoxiao/);
  assert.match(prompt, /修一下第三个镜头的角色/);
  // The user's own files are not part of the question.
  assert.doesNotMatch(prompt, /assets/);
});

test("the prompt carries what the workspace can do", () => {
  const prompt = buildPlanPrompt({
    intent: "修一下第三个镜头的角色",
    snapshot: {
      ...snapshot,
      capabilities: {
        image_region: { enabled: false, reason: "没有配置改图供应商" },
        video: { enabled: true },
      },
    },
  });
  assert.match(prompt, /image_region: unavailable/);
  assert.match(prompt, /没有配置改图供应商/);
  assert.match(prompt, /video: available/);
  // The model is told not to plan what the workspace cannot run.
  assert.match(prompt, /Never propose a kind the workspace cannot run/);
});

test("a kind the workspace cannot run is named instead of planned", () => {
  const normalized = normalizeModelPlan(
    { kind: "image_region", shot_id: "shot_003", prompt: "修一下手" },
    {
      ...snapshot,
      capabilities: {
        image_region: { enabled: false, reason: "没有配置改图供应商" },
      },
    },
  );
  assert.equal(normalized.proposal, undefined);
  assert.equal(normalized.capabilityMissing?.kind, "image_region");
  assert.match(normalized.capabilityMissing?.reason ?? "", /没有配置改图供应商/);
});

test("the prompt tells the model what is already confirmed", () => {
  const prompt = buildPlanPrompt({
    intent: "修一下第三个镜头的角色",
    snapshot: {
      ...snapshot,
      candidates: [{ id: "preview-1", kind: "image_region", shot_id: "shot_001" }],
    },
  });
  assert.match(prompt, /preview-1/);
  assert.match(prompt, /image_region/);
});

test("a model reply becomes a proposal the studio can execute", async () => {
  const result = await planCapsuleEditWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "把第三个镜头的角色变形修一下", snapshot },
    {
      fetchImpl: async () =>
        reply(
          JSON.stringify({
            kind: "image_region",
            shot_id: "shot_003",
            prompt: "修复角色变形",
            rect: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
            rationale: "第三镜的角色手部变形，需要重绘。",
          }),
        ) as never,
    },
  );

  assert.ok(result);
  assert.equal(result.ok, true);
  assert.equal(result.status, "ready");
  const proposal = result.data?.proposal;
  assert.equal(proposal?.kind, "image_region");
  assert.equal(proposal?.shot_id, "shot_003");
  assert.equal(proposal?.prompt, "修复角色变形");
  assert.deepEqual(proposal?.rect, { x: 0.2, y: 0.2, width: 0.5, height: 0.5 });
  assert.equal(result.data?.source, "model");
});

test("a rectangle that leaves the frame falls back to the whole frame", () => {
  const normalized = normalizeModelPlan(
    {
      kind: "image_region",
      shot_id: "shot_001",
      prompt: "x",
      rect: { x: 0.8, y: 0.1, width: 0.5, height: 0.5 },
    },
    snapshot,
  );
  assert.deepEqual(normalized.proposal?.rect, { x: 0, y: 0, width: 1, height: 1 });
});

test("a reply naming a shot the workspace does not have is not used", () => {
  const normalized = normalizeModelPlan(
    { kind: "image_region", shot_id: "shot_999", prompt: "x" },
    snapshot,
  );
  assert.equal(normalized.proposal, undefined);
  assert.equal(normalized.ambiguous, true);
});

test("a voice edit needs a voice the workspace actually has", () => {
  const good = normalizeModelPlan(
    {
      kind: "voice",
      voice_id: "windows/Xiaoxiao",
      language: "zh",
      dialogue: { shot_001: "今天也营业。" },
      rationale: "换成系统女声。",
    },
    snapshot,
  );
  assert.equal(good.proposal?.kind, "voice");
  assert.equal(good.proposal?.voice_id, "windows/Xiaoxiao");
  assert.equal(good.proposal?.burned_in, undefined);

  const wrongLanguage = normalizeModelPlan(
    {
      kind: "voice_captions",
      voice_id: "windows/Xiaoxiao",
      language: "en",
      dialogue: { shot_001: "Open today." },
    },
    snapshot,
  );
  assert.equal(wrongLanguage.proposal, undefined);
});

test("an unreachable model yields no plan, so the rules can take over", async () => {
  const result = await planCapsuleEditWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "修一下第三个镜头", snapshot },
    {
      fetchImpl: async () => {
        throw new Error("network down");
      },
    },
  );
  assert.equal(result, null);
});

test("a reply the studio could not execute yields no plan", async () => {
  const result = await planCapsuleEditWithModel(
    { baseUrl: "https://relay.example/v1", apiKey: "sk-secret", model: "m-1" },
    { intent: "修一下第三个镜头", snapshot },
    {
      fetchImpl: async () => reply("I am not sure what you mean.") as never,
    },
  );
  assert.equal(result, null);
});

test("the request carries the model, the token and the prompt", async () => {
  // A holder object rather than a plain variable: the assignment happens in a
  // callback, and TypeScript narrows a plain `let` to `null` after the
  // declaration, which makes every later read a type error.
  const seen: {
    value: { url: string; auth: string | null; body: Record<string, unknown> } | null;
  } = { value: null };
  await planCapsuleEditWithModel(
    { baseUrl: "https://relay.example/v1/", apiKey: "sk-secret", model: "m-1" },
    { intent: "换一下第二个镜头的运镜", snapshot },
    {
      fetchImpl: async (url: string | URL | Request, init?: RequestInit) => {
        seen.value = {
          url: String(url),
          auth: new Headers(init?.headers).get("Authorization"),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        };
        return reply(
          JSON.stringify({
            kind: "video",
            shot_id: "shot_002",
            prompt: "环绕运镜",
            mode: "text",
            rationale: "换成环绕运镜。",
          }),
        ) as never;
      },
    },
  );
  assert.ok(seen.value);
  assert.equal(seen.value.url, "https://relay.example/v1/chat/completions");
  assert.equal(seen.value.auth, "Bearer sk-secret");
  assert.equal(seen.value.body.model, "m-1");
});