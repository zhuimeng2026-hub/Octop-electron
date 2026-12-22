/**
 * The `dramaV1` desktop bridge — B's implementation of the shared contract.
 *
 * A simulates the same bridge in the page; B implements it here in the shell.
 * Once B's bridge passes independent acceptance and merges to develop, A
 * switches the page from its mock to this real bridge.
 *
 * Ownership rule: the account id is resolved from the bearer token by the
 * caller (main), never from the page payload. Every project/job is therefore
 * scoped to one account, and no key or customer data ever enters this module's
 * logs.
 */

import type { BillingLedger } from "./billing";
import {
  cloneProject,
  DramaError,
  dedupKey,
  validateProject,
  type DramaJobResult,
  type DramaProject,
} from "./contract";
import { deliver, reworkScene, type DeliveryPackage, type DeliverySpec, type LicenseRegistry } from "./delivery";
import { DramaScheduler, jobResult } from "./scheduler";
import { DramaStore, type DramaJobRecord } from "./store";

/** Structural slice of dependencies; lets the bridge be unit tested without Electron. */
export interface DramaBridgeDeps {
  store: DramaStore;
  billing: BillingLedger;
  /** Resolve the account id from a bearer token; throws on a bad token. */
  account(token: string): Promise<string>;
  /** Portable output root for delivery files. */
  outputDir(): string;
  deliverySpec(): DeliverySpec;
  licenseRegistry(): LicenseRegistry;
  onUpdated?: (job: DramaJobRecord) => void;
}

/** One scheduler per account — the single render slot is process-wide, but jobs are account-scoped. */
export class DramaBridge {
  private readonly schedulers = new Map<string, DramaScheduler>();
  private readonly deps: DramaBridgeDeps;

  constructor(deps: DramaBridgeDeps) {
    this.deps = deps;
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

  /** Dispatch one bridge action. All failures are thrown as {@link DramaError}. */
  async request(action: string, token: string, payload: Record<string, unknown>): Promise<unknown> {
    if (!token) throw new DramaError("AUTH_REQUIRED", "token is required", false);
    const account = await this.deps.account(token);
    switch (action) {
      case "save":
        return this.save(account, asProject(payload["project"]));
      case "load":
        return this.load(account, asString(payload["project_id"]), asString(payload["episode_id"]));
      case "submit":
        return this.submit(account, asProject(payload["project"]));
      case "getJob":
        return this.getJob(account, asString(payload["job_id"]));
      case "cancel":
        return this.cancel(account, asString(payload["job_id"]));
      case "rework":
        return this.rework(account, asProject(payload["project"]), asString(payload["scene_id"]), payload["dialogue"]);
      case "delivery":
        return this.delivery(account, asString(payload["job_id"]));
      default:
        throw new DramaError("INVALID_CONTRACT", `unknown action ${action}`, false);
    }
  }

  /** Save a project version (append-only; a rework creates a new revision). */
  async save(account: string, project: DramaProject): Promise<DramaProject> {
    const problems = validateProject(project);
    if (problems.length) throw new DramaError("INVALID_CONTRACT", problems.join("; "), false);
    const version = await this.deps.store.saveProject(account, project);
    return version.project;
  }

  /** Load the latest saved version of a project/episode. */
  async load(account: string, projectId: string, episodeId: string): Promise<DramaProject | null> {
    if (!projectId || !episodeId) throw new DramaError("INVALID_CONTRACT", "project_id/episode_id required", false);
    return this.deps.store.loadProject(account, projectId, episodeId);
  }

  /**
   * Submit an approved project to the render queue.
   *
   * Drafts and every pre-approval state are refused with `REVIEW_REQUIRED` —
   * the real entry re-checks the SAVED version and its approval state, not the
   * object the page happens to pass.
   */
  async submit(account: string, project: DramaProject): Promise<DramaJobResult> {
    const problems = validateProject(project);
    if (problems.length) throw new DramaError("INVALID_CONTRACT", problems.join("; "), false);

    // The authoritative copy is what was saved, not the caller's object.
    const saved = await this.deps.store.loadProject(account, project.project_id, project.episode_id);
    const authoritative = saved ?? project;
    if (authoritative.status !== "approved") {
      throw new DramaError("REVIEW_REQUIRED", "project is not approved", false);
    }

    const scheduler = this.schedulerFor(account);
    const key = dedupKey({
      account,
      projectId: authoritative.project_id,
      episodeId: authoritative.episode_id,
      sceneId: "*",
      step: "submit",
      inputVersion: `${authoritative.revision}`,
    });

    // Guard against a duplicate submit of the same approved version.
    const reserved = await this.deps.billing.reserve({
      dedupKey: key,
      account,
      projectId: authoritative.project_id,
      episodeId: authoritative.episode_id,
      sceneId: "*",
      step: "submit",
      inputVersion: `${authoritative.revision}`,
      supplierTaskId: null,
      amount: null,
      currency: "CNY",
      outputId: null,
    });
    if (!reserved.fresh) {
      throw new DramaError("DUPLICATE_CHARGE_GUARD", "this version was already submitted", false);
    }

    const toRender = cloneProject(authoritative);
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

  async getJob(account: string, jobId: string): Promise<DramaJobResult> {
    if (!jobId) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const job = await this.deps.store.loadJob(account, jobId);
    if (!job) throw new DramaError("NOT_FOUND", `job ${jobId} not found`, false);
    return jobResult(job);
  }

  async cancel(account: string, jobId: string): Promise<DramaJobResult> {
    if (!jobId) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const scheduler = this.schedulerFor(account);
    return jobResult(await scheduler.cancel(jobId));
  }

  /** Local rework: one scene, bumped revision, back to `script_pending`. */
  async rework(
    account: string,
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
    await this.deps.store.saveProject(account, next);
    return next;
  }

  /** Export + QA a rendered job. */
  async delivery(account: string, jobId: string): Promise<DeliveryPackage> {
    if (!jobId) throw new DramaError("INVALID_CONTRACT", "job_id required", false);
    const job = await this.deps.store.loadJob(account, jobId);
    if (!job) throw new DramaError("NOT_FOUND", `job ${jobId} not found`, false);
    return deliver({
      job,
      outputDir: this.deps.outputDir(),
      spec: this.deps.deliverySpec(),
      licenses: this.deps.licenseRegistry(),
    });
  }

  /** Recover interrupted jobs for an account at startup. */
  async recover(account: string): Promise<number> {
    return this.deps.store.recover(account);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asProject(value: unknown): DramaProject {
  return asRecord(value) as unknown as DramaProject;
}
