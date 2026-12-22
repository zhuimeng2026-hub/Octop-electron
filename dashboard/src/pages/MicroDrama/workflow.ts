import type { DramaProject } from "../../utils/desktopBridge";
import { areFactsVerified } from "./validation";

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
  if (factsVerified && (next.status === "fact_pending" || next.status === "draft")) {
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
