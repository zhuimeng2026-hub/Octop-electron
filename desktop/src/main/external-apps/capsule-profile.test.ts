import assert from "node:assert/strict";
import test from "node:test";

import { readCapsuleStudioProfile } from "./capsule-profile";

type Invoke = (
  id: string,
  options: { tool: string; payload?: Record<string, unknown>; timeoutMs?: number },
) => Promise<{ ok: boolean; code?: string; message?: string; data?: unknown }>;

function toolResult(payload: unknown): { ok: boolean; data: unknown } {
  return { ok: true, data: payload };
}

test("the studio's own report becomes recipes, capabilities and readiness", async () => {
  const invoke: Invoke = async (_id, options) => {
    if (options.tool === "check_environment") {
      return toolResult({
        ok: true,
        data: {
          runtime: {
            ffmpeg_ok: true,
            capsule_count: 2,
            planning_model_configured: true,
          },
        },
      });
    }
    if (options.tool === "list_providers") {
      return toolResult({
        ok: true,
        data: {
          capabilities: [
            { category: "image_generation", providers: ["seedream"], unlock: [] },
            { category: "video_generation", providers: [], unlock: [{ provider: "seedance" }] },
          ],
        },
      });
    }
    return toolResult({
      ok: true,
      data: {
        capsules: [
          {
            name: "x_lai_animal_fable",
            display_name: "动物寓言",
            summary: "一只会说话的猫讲寓言。",
            category: "story",
            when_to_use: "叙事类短片",
            when_not_to_use: "产品演示",
            required_inputs: ["topic"],
          },
          { name: "guofeng_history" },
        ],
      },
    });
  };

  const profile = await readCapsuleStudioProfile(invoke, "studio");

  assert.equal(profile.ok, true);
  assert.equal(profile.planningModelConfigured, true);
  assert.equal(profile.ffmpegOk, true);
  assert.equal(profile.recipeCount, 2);
  assert.equal(profile.recipes.length, 2);
  assert.equal(profile.recipes[0]?.name, "x_lai_animal_fable");
  assert.equal(profile.recipes[0]?.displayName, "动物寓言");
  assert.deepEqual(profile.recipes[0]?.requiredInputs, ["topic"]);
  assert.equal(profile.recipes[1]?.displayName, undefined);

  const image = profile.capabilities.find(
    (item) => item.category === "image_generation",
  );
  assert.deepEqual(image?.ready, ["seedream"]);
  const video = profile.capabilities.find(
    (item) => item.category === "video_generation",
  );
  assert.deepEqual(video?.unlock, ["seedance"]);
});

test("one missing tool still leaves the rest of the report usable", async () => {
  const invoke: Invoke = async (_id, options) => {
    if (options.tool === "list_capsules") {
      return { ok: false, code: "MCP_HANDSHAKE_FAILED", message: "boom" };
    }
    if (options.tool === "check_environment") {
      return toolResult({
        ok: true,
        data: { runtime: { ffmpeg_ok: false, planning_model_configured: false } },
      });
    }
    return toolResult({ ok: true, data: { capabilities: [] } });
  };

  const profile = await readCapsuleStudioProfile(invoke, "studio");

  assert.equal(profile.ok, false);
  assert.match(profile.error ?? "", /boom/);
  // The parts that did answer are still reported.
  assert.equal(profile.ffmpegOk, false);
  assert.equal(profile.planningModelConfigured, false);
});

test("a studio that answers with nothing is reported, not thrown", async () => {
  const invoke: Invoke = async () => ({ ok: true, data: {} });
  const profile = await readCapsuleStudioProfile(invoke, "studio");
  assert.equal(profile.recipes.length, 0);
  assert.equal(profile.capabilities.length, 0);
  assert.equal(profile.recipeCount, 0);
});