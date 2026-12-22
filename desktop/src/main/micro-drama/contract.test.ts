import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DramaError,
  dedupKey,
  sceneInputVersion,
  validateProject,
} from "./contract";
import { DUAL_12S_SAMPLE, sixtySecondSample, standaloneSample } from "./fixture";

test("frozen 12s sample satisfies the contract", () => {
  assert.deepEqual(validateProject(DUAL_12S_SAMPLE), []);
  assert.equal(DUAL_12S_SAMPLE.scenes.reduce((n, s) => n + s.duration_sec, 0), 12);
  assert.equal(DUAL_12S_SAMPLE.status, "draft");
});

test("60s sample is ten 6-second scenes summing to 60", () => {
  const p = sixtySecondSample();
  assert.equal(p.scenes.length, 10);
  assert.deepEqual(validateProject(p), []);
  assert.equal(p.duration_sec, 60);
});

test("standalone sample has empty series_id", () => {
  const p = standaloneSample();
  assert.deepEqual(validateProject(p), []);
  assert.equal(p.series_id, "");
});

test("duration mismatch is rejected", () => {
  const bad = structuredClone(DUAL_12S_SAMPLE);
  bad.duration_sec = 30;
  const problems = validateProject(bad);
  assert.ok(problems.some((p) => p.includes("scene durations sum")));
});

test("unknown character reference is rejected", () => {
  const bad = structuredClone(DUAL_12S_SAMPLE);
  bad.scenes[0]!.dialogue[0]!.character_id = "ghost";
  assert.ok(validateProject(bad).some((p) => p.includes("unknown character")));
});

test("dedup key is stable and sensitive to every dimension", () => {
  const parts = {
    account: "alice", projectId: "p", episodeId: "e", sceneId: "s", step: "imageToVideo", inputVersion: "1",
  };
  const a = dedupKey(parts);
  assert.equal(a, dedupKey(parts));
  assert.notEqual(a, dedupKey({ ...parts, account: "bob" }));
  assert.notEqual(a, dedupKey({ ...parts, sceneId: "s2" }));
  assert.notEqual(a, dedupKey({ ...parts, inputVersion: "2" }));
});

test("sceneInputVersion changes when wording changes", () => {
  const scene = DUAL_12S_SAMPLE.scenes[0]!;
  const v1 = sceneInputVersion(scene, ["voice_a", "voice_b"]);
  const changed = structuredClone(scene);
  changed.dialogue[0]!.text = "不同的对白";
  assert.notEqual(v1, sceneInputVersion(changed, ["voice_a", "voice_b"]));
});

test("DramaError body carries stable code/message/retryable/trace_id", () => {
  const body = new DramaError("REVIEW_REQUIRED", "not approved", false, "tr_fixed").toBody();
  assert.deepEqual(body, {
    code: "REVIEW_REQUIRED", message: "not approved", retryable: false, trace_id: "tr_fixed",
  });
});
