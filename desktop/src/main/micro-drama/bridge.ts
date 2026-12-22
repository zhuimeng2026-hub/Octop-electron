/**
 * The `dramaV1` desktop bridge — B's implementation of the shared contract.
 *
 * A simulates the same bridge in the page; B implements it in the shell. Once
 * B's bridge passes independent acceptance and merges to develop, A switches
 * the page from its mock to this real bridge via `window.octopDesktop.dramaV1`.
 *
 * Two ownership rules:
 * - The public surface matches A's `DramaV1Bridge` exactly: five method-style
 *   calls (`save/load/submit/getJob/cancel`), each resolving to a
 *   `DramaResponse<T>` — success payload OR `{error:{code,message,retryable,
 *   trace_id}}`. The methods NEVER reject; a failure is always the envelope.
 * - There is no token parameter. The account is resolved inside the shell
 *   from the registered device session (see `DramaBridgeDeps.account`), so a
 *   page cannot claim another account and no key is ever handed to the page.
 */

import type { BillingLedger } from "./billing";
import {
  cloneProject,
  DramaError,
  dedupKey,
  isDramaError,
  validateProject,
  type DramaJobResult,
  type DramaProject,
  type DramaResponse,
} from "./contract";
import { deliver, reworkScene, type DeliveryPackage, type DeliverySpec, type LicenseRegistry } from "./delivery";
import { DramaScheduler, jobResult } from "./scheduler";
import { DramaStore, type DramaJobRecord } from "./store";

/** Structural slice of dependencies; lets the bridge be unit tested without Electron. */
export interface DramaBridgeDeps {
  store: DramaStore;
  billing: BillingLedger;
  /**
   * Resolve the current account id inside the shell. Called with no argument —
   * the page supplies no token. Implementations should use the registered
   * device session and fall back to a deterministic local account offline.
   */
  account(): Promise<string>;
  /** Portable output root for delivery files. */
  outputDir(): string;
  deliverySpec(): DeliverySpec;
  licenseRegistry(): LicenseRegistry;
  onUpdated?: (job: DramaJobRecord) => void;
}

/** The A-owned method-style bridge shape, mirrored here so B's surface is exact. */
export interface DramaV1Methods {
  save(project: DramaProject): Promise<DramaResponse<DramaProject>>;
  load(key: { project_id: string; episode_id: string }): Promise<DramaResponse<DramaProject>>;
  submit(project: DramaProject): Promise<DramaResponse<DramaJobResult>>;
  getJob(key: { job_id: string }): Promise<DramaResponse<DramaJobResult>>;
  cancel(key: { job_id: string }): Promise<DramaResponse<DramaJobResult>>;
}

/** One scheduler per account — the single render slot is process-wide, but jobs are account-scoped. */
export class DramaBridge {
  private readonly schedulers = new Map<string, DramaScheduler>();
  private readonly deps: DramaBridgeDeps;

  constructor(deps: DramaBridgeDeps) {
    this.deps = deps;
  }

  /** The object mounted as `window.octopDesktop.dramaV1`. */
  get methods(): DramaV1Methods {
    return {
      save: (project) => this.guard(() => this.saveFor(undefined, project)),
      load: (key) => this.guard(() => this.loadFor(undefined, key)),
      submit: (project) => this.guard(() => this.submitFor(undefined, project)),
      getJob: (key) => this.guard(() => this.getJobFor(undefined, key)),
      cancel: (key) => this.guard(() => this.cancelFor(undefined, key)),
    };
  }

  /** Wrap a core call so it never rejects: failures become the error envelope. */
  private async guard<T>(fn: () => Promise<T>): Promise<DramaResponse<T>> {
    try {
      return await fn();
    } catch (error) {
      const drama = error instanceof DramaError
        ? error
        : new DramaError("RENDER_FAILED", "internal drama error", true);
      return { error: drama.toBody() };
    }
  }

  /** Resolve the account once per call, inside the shell. */
  private async account(): Promise<string> {
    return this.deps.account();
  }

  private schedulerFor(account: string): DramaScheduler {
    let s = this.schedulers.get(account);
    if (!s) {
      s = new DramaScheduler({
        store: this.deps.store,
        billing: this.deps.billing,
        account,
        onUpdated: this.deps.onUpdated,
      });
      this.schedulers.set(account, s);
    }
    return s;
  }

  // ---- Core logic. Kept account-explicit for testability; `_token` is unused
  // and only present so the internal signatures stay symmetrical with A's
  // original draft. The shell account always wins. ----

  async saveFor(_token: string | undefined, project: DramaProject): Promise<DramaProject> {
    const problems = validateProject(project);
    if (problems.length) throw new DramaError("INVALID_CONTRACT", problems.join("; "), false);
    const account = await this.account();
    const version = await this.deps.store.saveProject(account, project);
    return version.project;
  }

  async loadFor(
    _token: string | undefined,
    key: { project_id: string; episode_id: string },
  ): Promise<DramaProject> {
    if (!key || !key.project_id || !key.episode_id) {
      throw new DramaError("INVALID_CONTRACT", "project_id/episode_id required", false);
    }
    const account = await this.account();
    const found = await this.deps.store.loadProject(account, key.project_id, key.episode_id);
    if (!found) throw new DramaError("INVALID_CONTRACT", "Project not found", false);
    return found;
  }

  /**
   * Submit an approved project to the render queue. Re-checks the SAVED version
   * and its approval state, not the object the page happens to pass.
   */
  async submitFor(_token: string | undefined, project: DramaProject): Promise<DramaJobResult> {
    const problems = validateProject(project);
    if (problems.length) throw new DramaError("INVALID_CONTRACT", problems.join("; "), false);
    const account = await this.account();

    // Authoritative copy is what was saved; a stale/missing revision is refused.
    const saved = await this.deps.store.loadProject(account, project.project_id, project.episode_id);
    if (!saved || saved.revision !== project.revision) {
      throw new DramaError("REVIEW_REQUIRED", "Submit must match the saved approved revision", false);
    }
    if (saved.status !== "approved") {
      throw new DramaError("REVIEW_REQUIRED", "project is not approved", false);
    }
    // A policy assertion that is not verified never reaches the renderer.
    if (saved.policy_facts?.some((f) => f.status !== "verified")) {
      throw new DramaError("FACT_UNVERIFIED", "a policy fact is not verified", false);
    }

    const scheduler = this.schedulerFor(account);
    const key = dedupKey({
      account,
      projectId: saved.project_id,
      episodeId: saved.episode_id,
      sceneId: "*",
      step: "submit",
      inputVersion: `${saved.revision}`,
    });
    const reserved = await this.deps.billing.reserve({
      dedupKey: key,
      account,
      projectId: saved.project_id,
      episodeId: saved.episode_id,
      sceneId: "*",
      step: "submit",
      inputVersion: `${saved.revision}`,
      supplierTaskId: null,
      amount: null,
      currency: "CNY",
      outputId: null,
    });
    if (!reserved.fresh) {
      throw new DramaError("DUPLICATE_CHARGE_GUARD", "this version was already submitted", false);
    }

    const toRender = cloneProject(saved);
    toRender.status = "queued";
    toRender.render.attempt += 1;
    const job = this.deps.store.newJob({
      account,
      project: toRender,
      provider: toRender.render.provider,
      dedupKey: key,
    });
    await scheduler.enqueue(job);
    return jobResult(job);
  }

  async getJobFor(_token: string | undefined, key: { job_id: string }): Promise<DramaJobResult> {
    if (!key || !key.job_id) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const account = await this.account();
    const job = await this.deps.store.loadJob(account, key.job_id);
    if (!job) throw new DramaError("INVALID_CONTRACT", "Job not found", false);
    return jobResult(job);
  }

  async cancelFor(_token: string | undefined, key: { job_id: string }): Promise<DramaJobResult> {
    if (!key || !key.job_id) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const account = await this.account();
    const scheduler = this.schedulerFor(account);
    return jobResult(await scheduler.cancel(key.job_id));
  }

  /** B-only extension (not in A's five methods): one-scene local rework. */
  async reworkFor(
    project: DramaProject,
    sceneId: string,
    rawDialogue: unknown,
  ): Promise<DramaProject> {
    if (!sceneId) throw new DramaError("INVALID_CONTRACT", "scene_id required", false);
    if (!Array.isArray(rawDialogue)) throw new DramaError("INVALID_CONTRACT", "dialogue must be an array", false);
    const dialogue = rawDialogue.map((d) => {
      const r = d && typeof d === "object" ? (d as Record<string, unknown>) : {};
      return { character_id: asString(r["character_id"]), text: asString(r["text"]) };
    });
    const next = reworkScene({ project, sceneId, dialogue });
    const account = await this.account();
    await this.deps.store.saveProject(account, next);
    return next;
  }

  /** B-only extension: export + QA a rendered job. */
  async deliveryFor(jobId: string): Promise<DeliveryPackage> {
    if (!jobId) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const account = await this.account();
    const job = await this.deps.store.loadJob(account, jobId);
    if (!job) throw new DramaError("INVALID_CONTRACT", "Job not found", false);
    return deliver({
      job,
      outputDir: this.deps.outputDir(),
      spec: this.deps.deliverySpec(),
      licenses: this.deps.licenseRegistry(),
    });
  }

  /** Recover interrupted jobs for the current account at startup. */
  async recover(): Promise<number> {
    return this.deps.store.recover(await this.account());
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// Re-export for callers that already import the envelope helpers from here.
export { isDramaError };
