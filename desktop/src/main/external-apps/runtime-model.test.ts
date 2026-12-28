import assert from "node:assert/strict";
import { test } from "node:test";

import type { LlmConfig } from "../../shared/billing-contract";
import {
  ELECTRON_APP_ID,
  isCapsuleCinemaEntry,
  isReaVideoEntry,
  planToolModel,
  supportsImageInput,
} from "./runtime-model";

const baseConfig: LlmConfig = {
  appId: "octop_electron",
  providerName: "newapi",
  model: "gpt-4o-mini",
  protocol: "openai",
  maxTokens: 4096,
  timeoutMs: 30000,
  inputModalities: ["text"],
  visionModels: [],
};

test("electron app id is the octop app id", () => {
  assert.equal(ELECTRON_APP_ID, "octop_electron");
});

test("entry classification matches capsule and rea-video", () => {
  assert.equal(isCapsuleCinemaEntry({ name: "Capsule Cinema", path: "/apps/x" }), true);
  assert.equal(isCapsuleCinemaEntry({ name: "胶囊", path: "/apps/x" }), true);
  assert.equal(isCapsuleCinemaEntry({ name: "Other", path: "/apps/capsule-cinema" }), true);
  assert.equal(isCapsuleCinemaEntry({ name: "rea-video", path: "/apps/rea-video" }), false);
  assert.equal(isReaVideoEntry({ id: "managed-rea-video", name: "x", path: "/x" }), true);
  assert.equal(isReaVideoEntry({ name: "rea-video", path: "/x" }), true);
  assert.equal(isReaVideoEntry({ name: "x", path: "/apps/rea-video" }), true);
});

test("capsule planning accepts the configured model and output cap", () => {
  const plan = planToolModel("capsule", baseConfig);
  assert.deepEqual(plan, { purpose: "capsule", model: "gpt-4o-mini", maxTokens: 4096 });
});

test("rea-video requires image input support", () => {
  assert.equal(supportsImageInput(baseConfig), false);
  assert.equal(planToolModel("rea-video", baseConfig), null);
  assert.equal(supportsImageInput({ ...baseConfig, inputModalities: ["text", "image"] }), true);
  assert.deepEqual(
    planToolModel("rea-video", { ...baseConfig, inputModalities: ["text", "image"] }),
    { purpose: "rea-video", model: "gpt-4o-mini", maxTokens: 4096 },
  );
  assert.equal(supportsImageInput({ ...baseConfig, visionModels: ["gpt-4o-mini"] }), true);
});

test("missing or foreign configs never plan a model", () => {
  assert.equal(planToolModel("capsule", null), null);
  assert.equal(planToolModel("capsule", { ...baseConfig, appId: "other_app" }), null);
  assert.equal(planToolModel("capsule", { ...baseConfig, model: "  " }), null);
  assert.equal(planToolModel("capsule", { ...baseConfig, maxTokens: null })?.maxTokens, null);
});
