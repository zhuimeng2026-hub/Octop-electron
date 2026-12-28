import type {
  DramaError,
  DramaProject,
  DramaPurpose,
  DramaReviewDecision,
  DramaReviewStage,
  DramaV1Bridge,
} from "../../utils/desktopBridge";
import { isDramaError } from "../../utils/desktopBridge";
import { dramaStorageKey, DRAMA_BATCH_LEDGER_STORAGE_BASE } from "./account";
import type { DramaSpecTemplate } from "./types";
import { projectKey } from "./types";
import {
  applyJobResult,
  applyReviewAction,
  applyRevisionBump,
  isJobActive,
  prepareSubmitProject,
} from "./workflow";
import { hashString, stableStringify } from "./validation";

export type DramaBatchOperation =
  | "submit"
  | "review"
  | "rework"
  | "cancel"
  | "export";

export interface DramaBatchParams {
  purpose?: DramaPurpose;
  stage?: DramaReviewStage;
  decision?: DramaReviewDecision;
  comment?: string;
  signer?: string;
  scene_ids?: string[];
  reason?: string;
}

export interface DramaBatchItemResult {
  operation: DramaBatchOperation;
  idempotency_key: string;
  account_key: string;
  project_key: string;
  project_id: string;
  episode_id: string;
  revision: number;
  resulting_revision?: number;
  status: "succeeded" | "failed" | "skipped";
  state: string;
  retryable: boolean;
  reason?: string;
  error?: DramaError;
  completed_at: string;
  idempotent_replay?: boolean;
  export_payload?: unknown;
}

export interface DramaBatchSummary {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  all_succeeded: boolean;
  partial_failure: boolean;
}

export interface DramaBatchResult {
  operation: DramaBatchOperation;
  account_key: string;
  started_at: string;
  completed_at: string;
  results: DramaBatchItemResult[];
  summary: DramaBatchSummary;
}

export interface DramaBatchLedger {
  get(key: string): DramaBatchItemResult | undefined;
  set(key: string, result: DramaBatchItemResult): void;
}

export function batchLedgerStorageKey(accountKey: string): string {
  return dramaStorageKey(DRAMA_BATCH_LEDGER_STORAGE_BASE, accountKey);
}

export function createMemoryBatchLedger(): DramaBatchLedger {
  const entries = new Map<string, DramaBatchItemResult>();
  return {
    get: (key) => entries.get(key),
    set: (key, result) => {
      entries.set(key, result);
    },
  };
}

export function createStorageBatchLedger(
  accountKey: string,
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): DramaBatchLedger {
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return createMemoryBatchLedger();
  const key = batchLedgerStorageKey(accountKey);
  const read = (): Record<string, DramaBatchItemResult> => {
    try {
      const raw = target.getItem(key);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, DramaBatchItemResult>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };
  return {
    get: (entryKey) => read()[entryKey],
    set: (entryKey, result) => {
      try {
        const all = read();
        all[entryKey] = result;
        target.setItem(key, JSON.stringify(all));
      } catch {
        // Storage can be unavailable; this operation still returns its result.
      }
    },
  };
}

export function batchIdempotencyKey(
  operation: DramaBatchOperation,
  accountKey: string,
  project: Pick<DramaProject, "project_id" | "episode_id" | "revision">,
  params: DramaBatchParams,
): string {
  return hashString(
    stableStringify({
      operation,
      accountKey,
      project_id: project.project_id,
      episode_id: project.episode_id,
      revision: project.revision,
      params,
    }),
  );
}

export interface UpdateProjectResult {
  ok: boolean;
  reason?: string;
}

export interface DramaBatchRunOptions {
  operation: DramaBatchOperation;
  accountKey: string;
  projects: DramaProject[];
  template: DramaSpecTemplate;
  bridge?: DramaV1Bridge;
  params: DramaBatchParams;
  ledger: DramaBatchLedger;
  now?: () => string;
  getCurrentAccountKey?: () => string;
  getCurrentProject?: (key: string) => DramaProject | null;
  updateProject: (
    next: DramaProject,
    baseRevision: number,
  ) => UpdateProjectResult;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function summarize(results: DramaBatchItemResult[]): DramaBatchSummary {
  const succeeded = results.filter(
    (item) => item.status === "succeeded",
  ).length;
  const failed = results.filter((item) => item.status === "failed").length;
  const skipped = results.filter((item) => item.status === "skipped").length;
  const total = results.length;
  return {
    total,
    succeeded,
    failed,
    skipped,
    all_succeeded: total > 0 && succeeded === total,
    partial_failure: succeeded > 0 && failed + skipped > 0,
  };
}

/** Run one batch operation item-by-item. Partial failure is never collapsed. */
export async function runDramaBatch(
  options: DramaBatchRunOptions,
): Promise<DramaBatchResult> {
  const now = options.now ?? (() => new Date().toISOString());
  const startedAt = now();
  const results: DramaBatchItemResult[] = [];

  for (const snapshot of options.projects) {
    const key = projectKey(snapshot);
    const idempotencyKey = batchIdempotencyKey(
      options.operation,
      options.accountKey,
      snapshot,
      options.params,
    );
    const base = {
      operation: options.operation,
      idempotency_key: idempotencyKey,
      account_key: options.accountKey,
      project_key: key,
      project_id: snapshot.project_id,
      episode_id: snapshot.episode_id,
      revision: snapshot.revision,
      completed_at: now(),
    };
    const cached = options.ledger.get(idempotencyKey);
    if (cached) {
      results.push({ ...cached, idempotent_replay: true });
      continue;
    }
    const fail = (
      state: string,
      reason: string,
      retryable: boolean,
      error?: DramaError,
    ): DramaBatchItemResult => ({
      ...base,
      status: "failed",
      state,
      retryable,
      reason,
      error,
      completed_at: now(),
    });
    const succeed = (
      state: string,
      resultingRevision?: number,
      exportPayload?: unknown,
    ): DramaBatchItemResult => ({
      ...base,
      status: "succeeded",
      state,
      retryable: false,
      resulting_revision: resultingRevision ?? snapshot.revision,
      export_payload: exportPayload,
      completed_at: now(),
    });

    if (
      options.getCurrentAccountKey &&
      options.getCurrentAccountKey() !== options.accountKey
    ) {
      results.push(
        fail("account_changed", "Account changed before this item ran", true),
      );
      continue;
    }
    const current = options.getCurrentProject
      ? options.getCurrentProject(key)
      : snapshot;
    if (!current) {
      results.push(fail("project_missing", "Project not found", false));
      continue;
    }
    if (current.revision !== snapshot.revision) {
      results.push(
        fail(
          "revision_changed",
          `Project revision changed from r${snapshot.revision} to r${current.revision}`,
          true,
        ),
      );
      continue;
    }

    let item: DramaBatchItemResult;
    try {
      if (options.operation === "submit") {
        const purpose = options.params.purpose ?? "sample";
        const prepared = prepareSubmitProject(current, purpose);
        if ("error" in prepared) {
          item = fail(
            current.status,
            prepared.error.message,
            prepared.error.retryable,
            prepared.error,
          );
        } else if (!options.bridge) {
          item = fail(current.status, "Bridge is unavailable", false);
        } else {
          const saved = await options.bridge.save(prepared.project);
          if (isDramaError(saved)) {
            item = fail(
              current.status,
              saved.error.message,
              saved.error.retryable,
              saved.error,
            );
          } else {
            const submitted = await options.bridge.submit(prepared.project);
            if (isDramaError(submitted)) {
              item = fail(
                current.status,
                submitted.error.message,
                submitted.error.retryable,
                submitted.error,
              );
            } else {
              const updated: DramaProject = {
                ...prepared.project,
                status: "queued",
                render: {
                  ...prepared.project.render,
                  job_id: submitted.job_id,
                  attempt: prepared.project.render.attempt + 1,
                  status: submitted.status,
                  progress: submitted.progress,
                  output_id: submitted.output_id,
                  failed_scene_ids: submitted.failed_scene_ids,
                  mode: submitted.mode,
                },
              };
              const applied = options.updateProject(updated, snapshot.revision);
              if (!applied.ok) {
                item = fail(
                  "revision_changed",
                  applied.reason ?? "Project revision changed before write",
                  true,
                );
              } else {
                item = succeed("queued");
              }
            }
          }
        }
      } else if (options.operation === "review") {
        const stage = options.params.stage;
        const decision = options.params.decision;
        if (!stage || !decision) {
          item = fail(current.status, "Stage and decision are required", false);
        } else {
          const signer =
            options.params.signer ?? options.template.signers[stage] ?? "";
          const sceneIds =
            decision === "changes_requested" && stage !== "business"
              ? options.params.scene_ids && options.params.scene_ids.length > 0
                ? options.params.scene_ids
                : current.scenes.map((scene) => scene.id)
              : options.params.scene_ids;
          const result = applyReviewAction(current, {
            stage,
            decision,
            comment: options.params.comment ?? "",
            signed_by: signer,
            scene_ids: sceneIds,
            template: options.template,
          });
          if ("error" in result) {
            item = fail(
              current.status,
              result.error.message,
              result.error.retryable,
              result.error,
            );
          } else {
            const applied = options.updateProject(
              result.project,
              snapshot.revision,
            );
            item = applied.ok
              ? succeed(result.project.status, result.project.revision)
              : fail(
                  current.status,
                  applied.reason ?? "Project revision changed before write",
                  true,
                );
          }
        }
      } else if (options.operation === "rework") {
        const result = applyRevisionBump(current, options.params.scene_ids);
        if ("error" in result) {
          item = fail(
            current.status,
            result.error.message,
            result.error.retryable,
            result.error,
          );
        } else {
          const applied = options.updateProject(
            result.project,
            snapshot.revision,
          );
          item = applied.ok
            ? succeed(result.project.status, result.project.revision)
            : fail(
                current.status,
                applied.reason ?? "Project revision changed before write",
                true,
              );
        }
      } else if (options.operation === "cancel") {
        const jobId = current.render.job_id;
        if (
          !jobId ||
          !isJobActive(current.render.status) ||
          !["queued", "rendering"].includes(current.status)
        ) {
          item = fail(current.status, "No active render job to cancel", false);
        } else if (!options.bridge) {
          item = fail(current.status, "Bridge is unavailable", false);
        } else {
          const cancelled = await options.bridge.cancel({ job_id: jobId });
          if (isDramaError(cancelled)) {
            item = fail(
              current.status,
              cancelled.error.message,
              cancelled.error.retryable,
              cancelled.error,
            );
          } else if (cancelled.revision !== current.revision) {
            item = fail(
              current.status,
              "Cancelled job revision does not match the current project",
              true,
            );
          } else {
            const updated = applyJobResult(current, cancelled);
            const applied = options.updateProject(updated, snapshot.revision);
            item = applied.ok
              ? succeed(cancelled.status, current.revision)
              : fail(
                  current.status,
                  applied.reason ?? "Project revision changed before write",
                  true,
                );
          }
        }
      } else {
        item = succeed("exported", current.revision, {
          exported_at: now(),
          account_key: options.accountKey,
          project: clone(current),
          review_records: clone(current.reviews ?? []),
          outputs: clone(current.outputs ?? []),
          delivery_receipt: current.delivery_receipt
            ? clone(current.delivery_receipt)
            : null,
        });
      }
    } catch (error) {
      item = fail(
        current.status,
        error instanceof Error ? error.message : "Unexpected batch error",
        true,
      );
    }
    if (item.status === "succeeded") options.ledger.set(idempotencyKey, item);
    results.push(item);
  }

  return {
    operation: options.operation,
    account_key: options.accountKey,
    started_at: startedAt,
    completed_at: now(),
    results,
    summary: summarize(results),
  };
}

export function serializeBatchExport(result: DramaBatchResult): string {
  return JSON.stringify(result, null, 2);
}
