import type {
  DramaChecklistItem,
  DramaDeliverResult,
  DramaDeliveryReceipt,
  DramaError,
  DramaJob,
  DramaJobStatus,
  DramaOutputRecord,
  DramaProject,
  DramaPurpose,
  DramaReviewDecision,
  DramaReviewRecord,
  DramaReviewStage,
} from "../../utils/desktopBridge";
import type { DramaSpecTemplate } from "./types";
import {
  areFactsVerified,
  hashString,
  makeDramaError,
  stableStringify,
  storyboardMissingFields,
  unlockedCharacters,
  validateContract,
  validatePolicyContent,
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
  "cancelled",
  "failed",
]);

const ACTIVE_JOB_STATUSES = new Set<DramaJobStatus>([
  "queued",
  "rendering",
  "paused",
  "reconciling",
]);

export const REVIEW_STAGE_ORDER: DramaReviewStage[] = [
  "business",
  "script",
  "sample",
  "release",
];

export function isJobActive(
  status: DramaJobStatus | undefined | null,
): boolean {
  return Boolean(status && ACTIVE_JOB_STATUSES.has(status));
}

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

function resetRender(project: DramaProject): DramaProject["render"] {
  return {
    ...project.render,
    job_id: null,
    status: undefined,
    progress: 0,
    output_id: null,
    failed_scene_ids: undefined,
  };
}

function isContentReady(project: DramaProject): boolean {
  return validatePolicyContent(project) === null;
}

/**
 * Apply an editor save. A content change after any sign-off bumps revision and
 * marks old review records stale so the old approval/sample can never be reused.
 * Policy facts or story provenance that fail validation keep the project in
 * fact_pending.
 */
export function applyEditorSave(
  original: DramaProject,
  edited: DramaProject,
): DramaProject {
  const ready = isContentReady(edited);
  const contentChanged =
    contentFingerprint(original) !== contentFingerprint(edited);
  let next: DramaProject = {
    ...edited,
    status: ready ? edited.status : "fact_pending",
  };
  if (
    ready &&
    (next.status === "fact_pending" ||
      next.status === "draft" ||
      next.status === "script_pending")
  ) {
    next = { ...next, status: "script_pending" };
  }
  if (contentChanged && hasRevisionSensitiveState(original)) {
    const revision = original.revision + 1;
    next = {
      ...next,
      revision,
      status: ready ? "script_pending" : "fact_pending",
      reviews: (original.reviews ?? []).map((record) => ({
        ...record,
        stale: true,
      })),
      confirmed_checklist: undefined,
      render: resetRender(original),
      outputs: original.outputs ?? edited.outputs ?? [],
      last_sample: undefined,
      sample_job_id: undefined,
      sample_revision: undefined,
      sample_output_id: undefined,
      delivery_receipt: undefined,
      purpose: undefined,
      rework_scene_ids: undefined,
    };
  }
  return next;
}

/** Latest rendered sample matching the current script revision and sample version. */
export function hasRenderedSample(project: DramaProject): boolean {
  const sample = project.last_sample;
  if (!sample) return false;
  if (sample.revision !== project.revision) return false;
  if (
    project.sample_version === undefined ||
    sample.sample_version !== project.sample_version
  ) {
    return false;
  }
  return Boolean(sample.job_id && sample.output_id);
}

export function isReviewActive(
  record: DramaReviewRecord,
  project: DramaProject,
): boolean {
  if (record.stale || record.revision !== project.revision) return false;
  if (record.stage === "sample" || record.stage === "release") {
    const sample = project.last_sample;
    if (!sample) return false;
    if (
      record.sample_version === undefined ||
      record.sample_version !== project.sample_version ||
      record.sample_version !== sample.sample_version
    ) {
      return false;
    }
    if (record.sample_job_id !== sample.job_id) return false;
    if (record.sample_output_id !== sample.output_id) return false;
  }
  return true;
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

/** Sample sign-off is only valid for a rendered sample of the current revision. */
export function sampleApproved(project: DramaProject): boolean {
  return hasRenderedSample(project) && hasStageApproval(project, "sample");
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
 * Apply one staged sign-off. Sample sign-off requires a rendered sample of the
 * current revision, and every sign-off binds revision, sample version, signer
 * and time. Rejecting or requesting changes records the decision; partial
 * rework always returns to script_pending, bumps revision and marks earlier
 * sign-offs stale.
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
    const policyIssue = validatePolicyContent(project);
    if (policyIssue) return { error: policyIssue };
    if (hasStageApproval(project, stage)) {
      return makeDramaError(
        "REVIEW_REQUIRED",
        `${stage} is already approved for revision ${project.revision}`,
        false,
      );
    }
    if (stage === "business") {
      if (["fact_pending", "draft"].includes(project.status)) {
        return makeDramaError(
          "FACT_UNVERIFIED",
          "Policy facts and story provenance must be valid before business sign-off",
          false,
        );
      }
      if (!areFactsVerified(project)) {
        return makeDramaError(
          "FACT_UNVERIFIED",
          "Policy facts must be verified before business sign-off",
          false,
        );
      }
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
      if (!hasRenderedSample(project)) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "A rendered sample for the current revision is required before sample sign-off",
          false,
        );
      }
      const contractIssue = validateContract(project);
      if (contractIssue) return { error: contractIssue };
    }
    if (stage === "release") {
      if (!sampleApproved(project)) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "A signed rendered sample is required before release sign-off",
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
      if (
        project.purpose !== "production" ||
        project.render.status !== "rendered" ||
        !project.render.output_id ||
        !project.render.job_id ||
        project.render.job_id === project.last_sample?.job_id
      ) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "A production render of the current revision is required before release sign-off",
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
  const sample = project.last_sample;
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
  if ((stage === "sample" || stage === "release") && sample) {
    record.sample_version = project.sample_version ?? sample.sample_version;
    record.sample_job_id = sample.job_id;
    record.sample_output_id = sample.output_id;
  }
  if (stage === "release") {
    record.output_id = project.render.output_id ?? undefined;
  }
  const reviews = [
    ...(project.reviews ?? []).map((item) =>
      item.stage === stage && isReviewActive(item, project)
        ? { ...item, stale: true }
        : item,
    ),
    record,
  ];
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
    return { project: { ...next, status: "final_review" } };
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
      status: isContentReady(project) ? "script_pending" : "fact_pending",
      rework_scene_ids: sceneIds,
      reviews: reviews.map((item) => ({ ...item, stale: true })),
      confirmed_checklist: undefined,
      render: resetRender(project),
      last_sample: undefined,
      sample_job_id: undefined,
      sample_revision: undefined,
      sample_output_id: undefined,
      delivery_receipt: undefined,
      purpose: undefined,
    },
  };
}

export type PrepareSubmitResult =
  | { project: DramaProject }
  | { error: DramaError };

/**
 * Validate and prepare a submission. Sample submission requires script
 * sign-off; production requires a signed rendered sample and links its
 * sample_job_id/sample_version. Regenerating either purpose invalidates the
 * old sign-offs that depended on the previous output.
 */
export function prepareSubmitProject(
  project: DramaProject,
  purpose: DramaPurpose,
): PrepareSubmitResult {
  const contractIssue = validateContract(project);
  if (contractIssue) return { error: contractIssue };
  const policyIssue = validatePolicyContent(project);
  if (policyIssue) return { error: policyIssue };
  if (
    isJobActive(project.render.status) ||
    project.status === "queued" ||
    project.status === "rendering"
  ) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      "A render job is already active for this revision",
      false,
    );
  }
  if (purpose === "sample") {
    if (!hasStageApproval(project, "script")) {
      return makeDramaError(
        "REVIEW_REQUIRED",
        "Script sign-off is required before sample generation",
        false,
      );
    }
    const sampleVersion =
      Math.max(
        project.sample_version ?? 0,
        project.last_sample?.sample_version ?? 0,
      ) + 1;
    return {
      project: {
        ...project,
        purpose: "sample",
        status: "review_pending",
        sample_version: sampleVersion,
        last_sample: undefined,
        sample_job_id: undefined,
        sample_revision: undefined,
        sample_output_id: undefined,
        confirmed_checklist: undefined,
        delivery_receipt: undefined,
        render: resetRender(project),
        reviews: (project.reviews ?? []).map((record) =>
          record.stage === "sample" || record.stage === "release"
            ? { ...record, stale: true }
            : record,
        ),
      },
    };
  }
  if (!hasRenderedSample(project)) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      "Generate and pass a rendered sample before production",
      false,
    );
  }
  if (!sampleApproved(project)) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      "Sample sign-off is required before production",
      false,
    );
  }
  const sample = project.last_sample!;
  return {
    project: {
      ...project,
      purpose: "production",
      status: "approved",
      sample_job_id: sample.job_id,
      sample_version: sample.sample_version,
      sample_revision: project.revision,
      sample_output_id: sample.output_id,
      delivery_receipt: undefined,
      render: resetRender(project),
      reviews: (project.reviews ?? []).map((record) =>
        record.stage === "release" ? { ...record, stale: true } : record,
      ),
    },
  };
}

/**
 * Create a new revision (batch revise/edit cycle) and invalidate every prior
 * sign-off, sample binding and delivery receipt while keeping output audit.
 */
export function applyRevisionBump(
  project: DramaProject,
  sceneIds?: string[],
): PrepareSubmitResult {
  if (
    isJobActive(project.render.status) ||
    ["queued", "rendering"].includes(project.status)
  ) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      "Cancel the active render before creating a new revision",
      true,
    );
  }
  const ready = isContentReady(project);
  return {
    project: {
      ...project,
      revision: project.revision + 1,
      status: ready ? "script_pending" : "fact_pending",
      reviews: (project.reviews ?? []).map((record) => ({
        ...record,
        stale: true,
      })),
      confirmed_checklist: undefined,
      render: resetRender(project),
      rework_scene_ids: sceneIds,
      last_sample: undefined,
      sample_job_id: undefined,
      sample_revision: undefined,
      sample_output_id: undefined,
      delivery_receipt: undefined,
      purpose: undefined,
    },
  };
}

/** Late job callbacks for another job or revision must never overwrite state. */
export function isJobResultForProject(
  project: DramaProject,
  job: DramaJob,
): boolean {
  if (!project.render.job_id || project.render.job_id !== job.job_id) {
    return false;
  }
  return job.revision === project.revision;
}

/** Apply a job snapshot to its matching project, keeping job/output audit. */
export function applyJobResult(
  project: DramaProject,
  job: DramaJob,
  now: string = new Date().toISOString(),
): DramaProject {
  if (!isJobResultForProject(project, job)) return project;
  const purpose: DramaPurpose = job.purpose ?? project.purpose ?? "sample";
  let status: DramaProject["status"] = project.status;
  if (job.status === "queued") status = "queued";
  else if (
    job.status === "rendering" ||
    job.status === "paused" ||
    job.status === "reconciling"
  ) {
    status = "rendering";
  } else if (job.status === "rendered") status = "rendered";
  else if (job.status === "failed") status = "failed";
  else if (job.status === "cancelled") status = "cancelled";

  let next: DramaProject = {
    ...project,
    status,
    render: {
      ...project.render,
      status: job.status,
      progress: job.progress,
      output_id: job.output_id,
      failed_scene_ids: job.failed_scene_ids,
      mode: job.mode,
    },
  };

  if (
    job.status === "rendered" &&
    job.output_id &&
    purpose === "sample" &&
    job.revision === project.revision
  ) {
    const sampleVersion = job.sample_version ?? project.sample_version ?? 1;
    next = {
      ...next,
      sample_version: sampleVersion,
      last_sample: {
        job_id: job.job_id,
        revision: job.revision,
        sample_version: sampleVersion,
        output_id: job.output_id,
        produced_at: now,
      },
      sample_revision: job.revision,
      sample_output_id: job.output_id,
    };
  }

  if (
    job.status === "rendered" ||
    job.status === "failed" ||
    job.status === "cancelled"
  ) {
    const existing = (project.outputs ?? []).find(
      (record) => record.job_id === job.job_id,
    );
    const record: DramaOutputRecord = {
      job_id: job.job_id,
      output_id: job.output_id,
      revision: job.revision,
      purpose,
      sample_version: job.sample_version ?? project.sample_version,
      status: job.status,
      created_at: existing?.created_at ?? now,
      updated_at: now,
      failed_scene_ids: job.failed_scene_ids,
      error:
        job.status === "failed"
          ? job.failed_scene_ids && job.failed_scene_ids.length > 0
            ? `failed scenes: ${job.failed_scene_ids.join(", ")}`
            : "render failed"
          : undefined,
    };
    const outputs = [
      ...(project.outputs ?? []).filter((item) => item.job_id !== job.job_id),
      record,
    ];
    next = { ...next, outputs };
  }

  return next;
}

export function createDeliveryReceipt(
  project: DramaProject,
  deliverResult: DramaDeliverResult,
  jobId: string,
  revision: number,
  now: string = new Date().toISOString(),
): { receipt: DramaDeliveryReceipt } | { error: DramaError } {
  if (revision !== project.revision) {
    return makeDramaError(
      "DELIVERY_FAILED",
      "Delivery revision is stale",
      false,
    );
  }
  if (project.render.job_id !== jobId) {
    return makeDramaError(
      "DELIVERY_FAILED",
      "Delivery job does not match the current render",
      false,
    );
  }
  if (project.render.status !== "rendered" || !project.render.output_id) {
    return makeDramaError(
      "DELIVERY_FAILED",
      "A rendered output is required before delivery",
      false,
    );
  }
  if (!hasRenderedSample(project)) {
    return makeDramaError(
      "DELIVERY_FAILED",
      "No rendered sample is bound to this revision",
      false,
    );
  }
  if (!hasStageApproval(project, "release")) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      "Release sign-off is required before delivery",
      false,
    );
  }
  if (!sampleApproved(project)) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      "Active sample sign-off is required before delivery",
      false,
    );
  }
  const files = (deliverResult.files ?? []).filter(
    (file) => file.trim().length > 0,
  );
  if (!deliverResult.manifest_id?.trim()) {
    return makeDramaError(
      "DELIVERY_FAILED",
      "Delivery manifest id is missing",
      false,
    );
  }
  if (files.length === 0) {
    return makeDramaError(
      "DELIVERY_FAILED",
      "Delivery manifest returned no files",
      false,
    );
  }
  const activeApproved = (project.reviews ?? []).filter(
    (record) =>
      isReviewActive(record, project) && record.decision === "approved",
  );
  const stages = new Set(activeApproved.map((record) => record.stage));
  const missing = REVIEW_STAGE_ORDER.filter((stage) => !stages.has(stage));
  if (missing.length > 0) {
    return makeDramaError(
      "REVIEW_REQUIRED",
      `Active sign-offs missing for delivery: ${missing.join(", ")}`,
      false,
    );
  }
  const sample = project.last_sample!;
  const outputId = project.render.output_id;
  const reviewRecordIds = activeApproved.map((record) => record.id);
  const payload = {
    manifest_id: deliverResult.manifest_id,
    files,
    job_id: jobId,
    output_id: outputId,
    revision,
    sample_job_id: sample.job_id,
    sample_version: sample.sample_version,
    sample_output_id: sample.output_id,
    review_record_ids: reviewRecordIds,
  };
  return {
    receipt: {
      ...payload,
      delivered_at: now,
      receipt_hash: hashString(stableStringify(payload)),
    },
  };
}

export function applyDelivered(
  project: DramaProject,
  receipt: DramaDeliveryReceipt,
): DramaProject {
  return { ...project, delivery_receipt: receipt, status: "delivered" };
}
