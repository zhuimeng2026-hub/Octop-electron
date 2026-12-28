/**
 * Agreed fixtures for T-008 — the fixed JSON samples both machines code against.
 *
 * B drives production and recovery from these samples without waiting for the
 * page. No paid call is ever made from a fixture: the provider is a fake that
 * records what it would have charged and returns a deterministic result.
 */

import {
  cloneProject,
  specVersion,
  type ConfirmedChecklist,
  type DramaProject,
  type DramaReviewRecord,
} from "./contract";

/** The exact 12-second two-character sample frozen in `docs/todo.md`. */
export const DUAL_12S_SAMPLE: DramaProject = {
  project_id: "prj_demo_001",
  series_id: "ser_demo_001",
  episode_id: "ep_001",
  kind: "episode",
  title: "政策服务一分钟",
  aspect_ratio: "9:16",
  duration_sec: 12,
  characters: [
    { id: "c1", name: "小周", voice_id: "voice_a" },
    { id: "c2", name: "李老师", voice_id: "voice_b" },
  ],
  scenes: [
    {
      id: "s1",
      duration_sec: 12,
      location: "服务大厅",
      dialogue: [
        { character_id: "c1", text: "我想了解办理条件。" },
        { character_id: "c2", text: "我们先核对一下材料。" },
      ],
    },
  ],
  status: "draft",
  render: { provider: "minimax", job_id: null, attempt: 0 },
  cost: { currency: "CNY", quoted: null, actual: null },
  revision: 1,
  width: 1080,
  height: 1920,
  fps: 25,
};

/** Approved copy of the 12s sample, with script sign-off (sample purpose). */
export function approvedDualSample(): DramaProject {
  const p = cloneProject(DUAL_12S_SAMPLE);
  p.status = "approved";
  p.purpose = "sample";
  p.spec_version = specVersion(p);
  p.reviews = [scriptSignOff(p.revision)];
  return p;
}

/** Script sign-off bound to a revision (R2 A4). */
export function scriptSignOff(revision: number): DramaReviewRecord {
  return {
    id: `rev_script_r${revision}`,
    stage: "script",
    decision: "approved",
    revision,
    round: 1,
    comment: "fixture script sign-off",
    signed_by: "fixture-reviewer",
    signed_at: "2026-12-22T00:00:00.000Z",
    target_revision: revision,
  };
}

/** Sample sign-off bound to a concrete sample job and its final output. */
export function sampleSignOff(revision: number, sampleJobId: string, sampleOutputId: string): DramaReviewRecord {
  return {
    id: `rev_sample_r${revision}`,
    stage: "sample",
    decision: "approved",
    revision,
    round: 1,
    comment: "fixture sample sign-off",
    signed_by: "fixture-reviewer",
    signed_at: "2026-12-22T00:00:00.000Z",
    target_revision: revision,
    sample_job_id: sampleJobId,
    sample_output_id: sampleOutputId,
  };
}

/** Release sign-off bound to the final sample and revision (R2 A4/B8). */
export function releaseSignOff(revision: number, sampleJobId: string, sampleOutputId: string): DramaReviewRecord {
  return {
    id: `rev_release_r${revision}`,
    stage: "release",
    decision: "approved",
    revision,
    round: 1,
    comment: "fixture release sign-off",
    signed_by: "fixture-reviewer",
    signed_at: "2026-12-22T00:00:00.000Z",
    target_revision: revision,
    sample_job_id: sampleJobId,
    sample_output_id: sampleOutputId,
    output_id: sampleOutputId,
  };
}

/**
 * R2 joint-contract case: the original 12s scene split into two distinct
 * 6-second scenes so the second scene can fail independently.
 */
export function splitSecondSceneSample(): DramaProject {
  const p = cloneProject(DUAL_12S_SAMPLE);
  p.scenes = [
    {
      id: "s1",
      duration_sec: 6,
      location: "服务大厅",
      dialogue: [{ character_id: "c1", text: "我想了解办理条件。" }],
    },
    {
      id: "s2",
      duration_sec: 6,
      location: "咨询窗口",
      dialogue: [{ character_id: "c2", text: "我们先核对一下材料。" }],
    },
  ];
  p.status = "approved";
  p.purpose = "sample";
  p.spec_version = specVersion(p);
  p.reviews = [scriptSignOff(p.revision)];
  return p;
}

/** Same-series production project bound to a signed sample job. */
export function productionSample(sampleJobId: string, sampleOutputId: string, revision = 1): DramaProject {
  const p = approvedDualSample();
  p.revision = revision;
  p.episode_id = "ep_002";
  p.status = "approved";
  p.purpose = "production";
  p.sample_job_id = sampleJobId;
  p.reviews = [scriptSignOff(revision), sampleSignOff(revision, sampleJobId, sampleOutputId)];
  return p;
}

/** The confirmed checklist the simulator attaches when a sample passes. */
export function sampleChecklist(project: DramaProject): ConfirmedChecklist {
  return {
    aspectRatio: project.aspect_ratio,
    durationSec: project.duration_sec,
    sceneCount: project.scenes.length,
    language: "zh-Putonghua",
    deliverySpec: { width: project.width, height: project.height, fps: project.fps },
    confirmed: [
      "aspect_ratio_and_first_frame",
      "duration_and_scene_count",
      "language_and_voice",
      "delivery_resolution_and_bitrate",
      "pricing_and_rework_fees",
      "review_nodes_and_signatories",
    ],
    reviews: [{ role: "internal-sample", decision: "approve", at: Date.now(), version: project.revision }],
  };
}

/**
 * The 60-second, 10-scene vertical sample (internal trial value): ten 6-second
 * shots whose durations sum to the 60-second total. Built from the same two
 * characters so the series character library is exercised.
 */
export function sixtySecondSample(): DramaProject {
  const base = cloneProject(DUAL_12S_SAMPLE);
  base.title = "政策服务一分钟 · 样片";
  base.duration_sec = 60;
  base.scenes = Array.from({ length: 10 }, (_, i) => {
    const n = i + 1;
    return {
      id: `s${n}`,
      duration_sec: 6,
      location: i % 2 === 0 ? "服务大厅" : "咨询窗口",
      dialogue: [
        { character_id: "c1", text: `第${n}个问题：我想了解办理条件。` },
        { character_id: "c2", text: `第${n}个答复：我们先核对一下材料。` },
      ],
    };
  });
  base.status = "review_pending";
  return base;
}

/** Standalone short sample: empty series_id, per-title review. */
export function standaloneSample(): DramaProject {
  const p = cloneProject(DUAL_12S_SAMPLE);
  p.kind = "standalone";
  p.series_id = "";
  p.title = "政策小知识";
  return p;
}
