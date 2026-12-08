import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { estimateCost, matchShot, planCapsuleEdit, type CapsuleSnapshot } from "./capsule-agent";

const snapshot: CapsuleSnapshot = {
  revision: "rev-1",
  duration_ms: 12000,
  shots: [
    { id: "scene_01", start_ms: 0, end_ms: 4000, label: "开场" },
    { id: "scene_02", start_ms: 4000, end_ms: 8000, label: "橘猫端面" },
    { id: "scene_03", start_ms: 8000, end_ms: 12000, label: "结尾" },
  ],
  dialogue: [
    { id: "scene_01", start_ms: 0, end_ms: 4000, text: "你好" },
    { id: "scene_02", start_ms: 4000, end_ms: 8000, text: "镜头里有一只猫" },
    { id: "scene_03", start_ms: 8000, end_ms: 12000, text: "再见" },
  ],
  captions: [],
  voices: [
    { id: "windows/zh-CN/Xiaoxiao", language: "zh" },
    { id: "cloud/en-US/Amy", language: "en" },
  ],
};

describe("capsule-agent", () => {
  it("A1: resolves the third shot by ordinal", () => {
    const plan = planCapsuleEdit({ intent: "把第三个镜头的角色变形修一下", snapshot });
    assert.equal(plan.status, "ready");
    assert.equal(plan.data?.proposal?.shot_id, "scene_03");
    assert.match(plan.data?.proposal?.shot_label ?? "", /00:08\.000/);
  });

  it("A2: no text hit asks for disambiguation instead of guessing", () => {
    const plan = planCapsuleEdit({ intent: "橘猫端面这段修改一下", snapshot });
    assert.equal(plan.status, "needs_disambiguation");
    assert.equal(plan.ok, false);
    assert.ok((plan.data?.candidates?.length ?? 0) > 0);
    assert.equal(plan.data?.proposal, undefined);
  });

  it("A3: multiple text hits ask for disambiguation", () => {
    const ambiguous: CapsuleSnapshot = {
      ...snapshot,
      shots: snapshot.shots.map((shot) => ({ ...shot, label: "橘猫镜头" })),
    };
    const plan = planCapsuleEdit({ intent: "橘猫镜头这段改一下", snapshot: ambiguous });
    assert.equal(plan.status, "needs_disambiguation");
    assert.equal(plan.data?.candidates?.length, 3);
  });

  it("A4: an explicit selected shot skips matching", () => {
    const plan = planCapsuleEdit({ intent: "橘猫端面", snapshot, selectedShotId: "scene_02" });
    assert.equal(plan.status, "ready");
    assert.equal(plan.data?.proposal?.shot_id, "scene_02");
  });

  it("A14: a whole-workspace intent produces no shot edit", () => {
    const plan = planCapsuleEdit({ intent: "整条片子节奏太慢", snapshot });
    assert.equal(plan.status, "ready");
    assert.equal(plan.data?.proposal?.scope, "workspace");
    assert.equal(plan.data?.proposal?.shot_id, undefined);
  });

  it("marks free system voices as unpaid and cloud voices as paid", () => {
    const free = estimateCost(
      { kind: "voice", voice_id: "windows/zh-CN/Xiaoxiao", language: "zh", paid: false, rationale: "" },
      snapshot,
    );
    assert.equal(free.paid, false);
    const paid = estimateCost(
      { kind: "voice", voice_id: "cloud/en-US/Amy", language: "en", paid: false, rationale: "" },
      snapshot,
    );
    assert.equal(paid.paid, true);
  });

  it("flags image_region as paid only when the capability is enabled", () => {
    const base = { kind: "image_region" as const, paid: false, rationale: "x" };
    assert.deepEqual(
      (({ paid, provider }) => ({ paid, provider }))(estimateCost(base, snapshot)),
      { paid: true, provider: "seedream" },
    );
    const disabled = estimateCost(base, {
      ...snapshot,
      capabilities: { image_region: { enabled: false, reason: "ARK_API_KEY missing" } },
    });
    assert.equal(disabled.paid, false);
    assert.match(disabled.rationale, /ARK_API_KEY missing/);
  });

  it("rejects an invalid selected shot id instead of silently choosing one", () => {
    const matched = matchShot("第三个镜头", snapshot.shots, "not-a-shot", snapshot);
    assert.equal(matched.shot, undefined);
    assert.equal(matched.candidates?.length, 3);
  });
});
