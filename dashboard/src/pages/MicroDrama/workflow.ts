import type {
  DramaChecklistItem,
  DramaError,
  DramaProject,
  DramaReviewDecision,
  DramaReviewRecord,
  DramaReviewStage,
} from "../../utils/desktopBridge";
import type { DramaSpecTemplate } from "./types";
import {
  areFactsVerified,
  makeDramaError,
  storyboardMissingFields,
  unlockedCharacters,
  validateContract,
} from "./validation";

const REVISION_SENSITIVE_STATUSES = new Set([
  "review_pending",
  "approved",
  "queued",
  "rendering",
  "rendered",
  "final_review",
  "delivered",
  "rejected",
]);

export const REVIEW_STAGE_ORDER: DramaReviewStage[] = [
  "business",
  "script",
  "sample",
  "release",
];

export function hasRevisionSensitiveState(project: DramaProject): boolean {
  if (REVISION_SENSITIVE_STATUSES.has(project.status)) return true;
  return (project.reviews ?? []).some(
    (record) => !record.stale && record.revision === project.revision,
  );
}

function contentFingerprint(project: DramaProject): string {
  return JSON.stringify([
    project.outline,
    project.characters,
    project.scenes,
    project.policy_facts,
  ]);
}

/**
 * Apply an editor save. A content change after any sign-off bumps revision and
 * marks old review records stale so the old approval can never be reused.
 */
export function applyEditorSave(
  original: DramaProject,
  edited: DramaProject,
): DramaProject {
  const factsVerified = areFactsVerified(edited);
  const contentChanged =
    contentFingerprint(original) !== contentFingerprint(edited);
  let next: DramaProject = {
    ...edited,
    status: factsVerified ? edited.status : "fact_pending",
  };
  if (
    factsVerified &&
    (next.status === "fact_pending" || next.status === "draft")
  ) {
    next = { ...next, status: "script_pending" };
  }
  if (contentChanged && hasRevisionSensitiveState(original)) {
    const revision = original.revision + 1;
    next = {
      ...next,
      revision,
      status: factsVerified ? "script_pending" : "fact_pending",
      reviews: (original.reviews ?? []).map((record) => ({
        ...record,
        stale: true,
      })),
      confirmed_checklist: undefined,
    };
  }
  return next;
}

export function isReviewActive(
  record: DramaReviewRecord,
  project: DramaProject,
): boolean {
  return !record.stale && record.revision === project.revision;
}

function stageReviews(
  project: DramaProject,
  stage: DramaReviewStage,
): DramaReviewRecord[] {
  return (project.reviews ?? []).filter((record) => record.stage === stage);
}

export function activeLatestReview(
  project: DramaProject,
  stage: DramaReviewStage,
): DramaReviewRecord | null {
  const active = stageReviews(project, stage).filter((record) =>
    isReviewActive(record, project),
  );
  return active[active.length - 1] ?? null;
}

export function hasStageApproval(
  project: DramaProject,
  stage: DramaReviewStage,
): boolean {
  return stageReviews(project, stage).some(
    (record) =>
      isReviewActive(record, project) && record.decision === "approved",
  );
}

export function nextRound(
  project: DramaProject,
  stage: DramaReviewStage,
): number {
  return stageReviews(project, stage).length + 1;
}

export function sampleApproved(project: DramaProject): boolean {
  return hasStageApproval(project, "sample");
}

/** Sample approval gates batch production for the current revision. */
export function canBatch(project: DramaProject): boolean {
  if (!sampleApproved(project)) return false;
  return !["rejected", "failed", "cancelled"].includes(project.status);
}

function formatNullable(value: number | null): string {
  return value === null ? "null" : String(value);
}

export function buildConfirmedChecklist(
  project: DramaProject,
  template: DramaSpecTemplate,
  signer: string,
  now: string,
  labelFor?: (key: string) => string,
): DramaChecklistItem[] {
  const resolveLabel = (key: string) => labelFor?.(key) ?? key;
  const p0: Array<{
    key: string;
    labelKey: string;
    value: string;
    not_applicable?: boolean;
  }> = [
    {
      key: "aspect_ratio",
      labelKey: "microDrama.review.checklistKeys.aspect_ratio",
      value: `${project.aspect_ratio} · ${project.width}x${project.height} · ${project.fps}fps`,
    },
    {
      key: "duration_shots",
      labelKey: "microDrama.review.checklistKeys.duration_shots",
      value: `${project.duration_sec}s / ${project.scenes.length} shots`,
    },
    {
      key: "language_voice",
      labelKey: "microDrama.review.checklistKeys.language_voice",
      value: `${template.language} / ${project.characters
        .map((character) => character.voice_id)
        .join(", ")}`,
    },
    {
      key: "delivery_bitrate",
      labelKey: "microDrama.review.checklistKeys.delivery_bitrate",
      value: `${template.delivery_bitrate_kbps} kbps`,
    },
    {
      key: "pricing",
      labelKey: "microDrama.review.checklistKeys.pricing",
      value: `${template.currency} · episode=${formatNullable(
        template.quote_per_episode,
      )} · minute=${formatNullable(
        template.quote_per_minute,
      )} · extra-round=${formatNullable(template.over_round_fee)}`,
    },
    {
      key: "review_rounds",
      labelKey: "microDrama.review.checklistKeys.review_rounds",
      value: String(template.review_round_limit),
    },
    {
      key: "production_mode",
      labelKey: "microDrama.review.checklistKeys.production_mode",
      value: template.production_mode,
    },
  ];
  const p1 = template.p1_items.map((item) => ({
    key: `p1.${item.key}`,
    labelKey: `microDrama.project.p1Keys.${item.key}`,
    value: item.value,
    not_applicable: item.not_applicable,
  }));
  return [...p0, ...p1].map((item) => ({
    key: item.key,
    label: resolveLabel(item.labelKey),
    value: item.value,
    confirmed_by: signer,
    confirmed_at: now,
    not_applicable: item.not_applicable,
  }));
}

export interface ReviewActionInput {
  stage: DramaReviewStage;
  decision: DramaReviewDecision;
  comment: string;
  signed_by: string;
  scene_ids?: string[];
  template: DramaSpecTemplate;
  labelFor?: (key: string) => string;
}

export type ReviewActionResult =
  | { project: DramaProject }
  | { error: DramaError };

/**
 * Apply one staged sign-off. Rejecting or requesting changes records the
 * decision; partial rework always returns to script_pending, bumps revision
 * and marks earlier sign-offs stale.
 */
export function applyReviewAction(
  project: DramaProject,
  input: ReviewActionInput,
): ReviewActionResult {
  const { stage, decision, template } = input;
  const signer = (input.signed_by || template.signers[stage] || "").trim();
  if (!signer) {
    return makeDramaError("REVIEW_REQUIRED", "A signer is required", false);
  }
  const round = nextRound(project, stage);
  if (round > Math.max(1, template.review_round_limit)) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      `Review round limit (${template.review_round_limit}) reached for ${stage}`,
      false,
    );
  }
  if (decision === "approved") {
    if (hasStageApproval(project, stage)) {
      return makeDramaError(
        "REVIEW_REQUIRED",
        `${stage} is already approved for revision ${project.revision}`,
        false,
      );
    }
    if (stage === "business" && !areFactsVerified(project)) {
      return makeDramaError(
        "FACT_UNVERIFIED",
        "Policy facts must be verified before business sign-off",
        false,
      );
    }
    if (stage === "script") {
      if (!hasStageApproval(project, "business")) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "Business sign-off is required before script sign-off",
          false,
        );
      }
      const contractIssue = validateContract(project);
      if (contractIssue) return { error: contractIssue };
      if (unlockedCharacters(project).length > 0) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "Lock character reference image, costume and voice first",
          false,
        );
      }
      const missing = storyboardMissingFields(project);
      if (missing.length > 0) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          `Storyboard fields missing: ${missing.join(", ")}`,
          false,
        );
      }
    }
    if (stage === "sample") {
      if (!hasStageApproval(project, "script")) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "Script sign-off is required before sample sign-off",
          false,
        );
      }
      if (!areFactsVerified(project)) {
        return makeDramaError(
          "FACT_UNVERIFIED",
          "Policy facts must stay verified for sample sign-off",
          false,
        );
      }
      const contractIssue = validateContract(project);
      if (contractIssue) return { error: contractIssue };
    }
    if (stage === "release") {
      if (!hasStageApproval(project, "sample")) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "Sample sign-off is required before release sign-off",
          false,
        );
      }
      if (!["rendered", "final_review"].includes(project.status)) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "A rendered output is required before release sign-off",
          false,
        );
      }
      const contractIssue = validateContract(project);
      if (contractIssue) return { error: contractIssue };
    }
  }
  if (decision === "changes_requested" && stage !== "business") {
    const ids = input.scene_ids ?? [];
    if (ids.length === 0) {
      return makeDramaError(
        "REVIEW_REQUIRED",
        "Select at least one scene for partial rework",
        false,
      );
    }
    const sceneIds = new Set(project.scenes.map((scene) => scene.id));
    if (ids.some((id) => !sceneIds.has(id))) {
      return makeDramaError(
        "INVALID_CONTRACT",
        "Rework references an unknown scene",
        false,
      );
    }
  }

  const now = new Date().toISOString();
  const record: DramaReviewRecord = {
    id: `rev_${Date.now().toString(36)}${Math.floor(Math.random() * 46656)
      .toString(36)
      .padStart(3, "0")}`,
    stage,
    decision,
    revision: project.revision,
    round,
    comment: input.comment.trim(),
    signed_by: signer,
    signed_at: now,
    scene_ids:
      decision === "changes_requested" && stage !== "business"
        ? input.scene_ids
        : undefined,
  };
  const reviews = [...(project.reviews ?? []), record];
  const next: DramaProject = { ...project, reviews };

  if (decision === "approved") {
    if (stage === "business") {
      return { project: { ...next, status: "script_pending" } };
    }
    if (stage === "script") {
      return { project: { ...next, status: "review_pending" } };
    }
    if (stage === "sample") {
      return {
        project: {
          ...next,
          status: "approved",
          confirmed_checklist: buildConfirmedChecklist(
            project,
            template,
            signer,
            now,
            input.labelFor,
          ),
        },
      };
    }
    return { project: { ...next, status: "delivered" } };
  }

  if (decision === "rejected") {
    return { project: { ...next, status: "rejected" } };
  }

  if (stage === "business") {
    return { project: { ...next, status: "fact_pending" } };
  }

  const revision = project.revision + 1;
  const sceneIds = input.scene_ids ?? [];
  return {
    project: {
      ...next,
      revision,
      status: "script_pending",
      rework_scene_ids: sceneIds,
      reviews: reviews.map((item) => ({ ...item, stale: true })),
      confirmed_checklist: undefined,
      render: {
        ...project.render,
        job_id: null,
        status: undefined,
        progress: 0,
        output_id: null,
      },
    },
  };
}
