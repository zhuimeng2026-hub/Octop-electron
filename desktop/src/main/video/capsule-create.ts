import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { BillingCallInfo, LlmMessage } from "../../shared/billing-contract";
import type { CapsuleLibraryContext, CreationMode, Draft } from "../../shared/capsule-conversation";
import type { LlmCompleter } from "../external-apps/llm-completion";
import { writeFileAtomic } from "../storage/atomic-write";
import {
  DEFAULT_VIDEO_DURATION,
  creationMessages,
  detectCreationMode,
  draftMode,
  parseCreationPlanDetailed,
  type VideoDurationSpec,
} from "./capsule-create-planner";

export type Selection = { productId: string; assetIds: string[]; mainImageId: string };
type Ack = { taskId: string; callId: string; quoteId: string; pricingVersion: number; ackQuota: number };
type Prep =
  | { state: "ready"; complete: LlmCompleter; finalBilling: () => BillingCallInfo }
  | { state: "quote_required" | "fallback"; billing: BillingCallInfo };
type Turn = { text: string; draft: Draft; sceneId?: string; billing: BillingCallInfo };
type Pending = {
  text: string;
  ratio: Draft["aspectRatio"];
  mode: CreationMode;
  sceneId?: string;
  ack: Ack;
  messages: LlmMessage[];
  until: number;
};
export type Production = {
  id: string;
  revision: number;
  status: "running" | "unknown" | "completed" | "blocked";
  workspace?: string;
  video?: string;
  /** Absolute paths of verified still images (image mode only). */
  images?: string[];
  code?: string;
};
type Project = {
  id: string;
  turns: Turn[];
  selection?: Selection;
  pending?: Pending;
  uncertain?: Ack;
  jobs: Production[];
};
export type CreateLogger = {
  info(message: string): void;
  warn(message: string): void;
};

export type CreationDeps = {
  root: string;
  library: (selection: Selection) => Promise<CapsuleLibraryContext | null>;
  prepare: (messages: LlmMessage[], ack: Ack | null) => Promise<Prep>;
  /** Active engine's single-clip image-to-video duration bounds. */
  videoSpec?: () => Promise<VideoDurationSpec>;
  exportVideo?: (job: Production) => Promise<boolean>;
  /** Save one generated still image (image mode). */
  exportImage?: (job: Production, index: number) => Promise<boolean>;
  /** Mint a renderer-loadable URL for one verified still image. */
  exposeImage?: (path: string) => Promise<string>;
  produce: (
    job: Production,
    turn: Turn,
    selection: Selection | undefined,
    credits: string,
    previous?: Production,
  ) => Promise<Production>;
  /** Verify an interrupted production against the actual studio output. */
  reconcile?: (
    job: Production,
    turn: Turn | undefined,
  ) => Promise<{ workspace: string; video: string } | null>;
  logger?: CreateLogger;
};
const busy = new Set<string>();
const fail = (code: string) => ({ ok: false as const, code });
// Authorization/billing failures the workbench can explain on its own. Other
// preparation failures keep the generic QUOTE_UNAVAILABLE so the UI still
// points at sign-in, balance and model settings.
const EXPLAINED_QUOTE_FAILURES = new Set([
  "APP_ACCESS_DENIED",
  "APP_ACCESS_EXPIRED",
  "CLIENT_UPGRADE_REQUIRED",
  "CREDIT_INSUFFICIENT",
  "APP_QUOTA_EXHAUSTED",
  "BILLING_UNAVAILABLE",
  "MODEL_CONFIG_UNAVAILABLE",
  "MODEL_CONFIG_INVALID",
]);
function quoteFailureCode(code: string | undefined): string {
  return code && EXPLAINED_QUOTE_FAILURES.has(code) ? code : "QUOTE_UNAVAILABLE";
}
const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
function only(x: Record<string, unknown>, keys: string[]) {
  return Object.keys(x).every((k) => keys.includes(k));
}
const validId = (x: unknown): x is string => typeof x === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
function validSelection(x: unknown): x is Selection {
  return (
    record(x) &&
    only(x, ["productId", "assetIds", "mainImageId"]) &&
    validId(x.productId) &&
    Array.isArray(x.assetIds) &&
    x.assetIds.length > 0 &&
    x.assetIds.length <= 200 &&
    Array.from(x.assetIds).every(validId) &&
    new Set(x.assetIds).size === x.assetIds.length &&
    validId(x.mainImageId) &&
    x.assetIds.includes(x.mainImageId)
  );
}
async function snapshot(project: Project, exposeImage?: (path: string) => Promise<string>) {
  const jobs = await Promise.all(
    project.jobs.map(async ({ id, revision, status, code, images }) => {
      const imageUrls = images?.length && exposeImage ? await Promise.all(images.map((path) => exposeImage(path))) : undefined;
      return {
        id,
        revision,
        status,
        code,
        ...(imageUrls?.length ? { imageUrls } : {}),
      };
    }),
  );
  return {
    id: project.id,
    turns: project.turns,
    selection: project.selection,
    uncertain: project.uncertain,
    jobs,
  };
}
const CREATION_OPS = new Set([
  "list",
  "read",
  "quote",
  "confirm",
  "produce",
  "export",
  "reconcile",
]);
export async function creationRequest(deps: CreationDeps, input: unknown) {
  if (!record(input)) return fail("INVALID_INPUT");
  const log = deps.logger;
  const op = typeof input.op === "string" && CREATION_OPS.has(input.op) ? input.op : "other";
  if (input.op === "list" && only(input, ["op"])) {
    const names = await readdir(deps.root).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    return {
      ok: true,
      projects: names.filter((n) => /^[a-f0-9-]{36}\.json$/.test(n)).map((n) => n.slice(0, -5)),
    };
  }
  const fresh = input.op === "quote" && input.projectId === undefined;
  const id = fresh ? randomUUID() : input.projectId;
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return fail("INVALID_INPUT");
  const path = join(deps.root, id + ".json");
  if (busy.has(path)) {
    log?.warn(`[capsule-create] request busy op=${op} project=${id.slice(0, 8)} code=BUSY`);
    return fail("BUSY");
  }
  busy.add(path);
  try {
    const project: Project = fresh ? { id, turns: [], jobs: [] } : JSON.parse(await readFile(path, "utf8"));
    const save = () => writeFileAtomic(path, JSON.stringify(project), { mode: 0o600 });
    const previous = project.turns.at(-1)?.draft;
    const rev = previous?.revision ?? 0;
    if (project.id !== id) return fail("INVALID_PROJECT");
    // A running marker read after a restart is never permission to resubmit.
    for (const job of project.jobs) {
      if (job.status === "running") {
        job.status = "unknown";
        log?.warn(
          `[capsule-create] job interrupted job=${job.id.slice(0, 8)} revision=${job.revision} project=${id.slice(0, 8)} status=running->unknown (process restarted while producing)`,
        );
      }
    }
    if (input.op === "read" && only(input, ["op", "projectId"]))
      return { ok: true, project: await snapshot(project, deps.exposeImage) };
    if (input.op === "export" && only(input, ["op", "projectId", "jobId"])) {
      const job = project.jobs.find((j) => j.id === input.jobId && j.status === "completed");
      if (!job) return fail("NO_VIDEO");
      if (job.images?.length) {
        if (!deps.exportImage) return fail("NO_VIDEO");
        for (let index = 0; index < job.images.length; index += 1) {
          if (!(await deps.exportImage(job, index))) return fail("EXPORT_CANCELLED");
        }
        return { ok: true };
      }
      if (!deps.exportVideo) return fail("NO_VIDEO");
      return (await deps.exportVideo(job)) ? { ok: true } : fail("EXPORT_CANCELLED");
    }
    if (input.op === "reconcile") {
      if (
        !only(input, ["op", "projectId", "action"]) ||
        (input.action !== "check" && input.action !== "abandon")
      )
        return fail("INVALID_INPUT");
      const unknownJobs = project.jobs.filter((j) => j.status === "unknown");
      if (!unknownJobs.length && !project.uncertain)
        return { ok: true, project: await snapshot(project, deps.exposeImage) };
      if (input.action === "check") {
        if (deps.reconcile) {
          for (const job of unknownJobs) {
            const turn = project.turns.find((t) => t.draft.revision === job.revision);
            try {
              const found = await deps.reconcile(job, turn);
              if (found) {
                job.status = "completed";
                job.workspace = found.workspace;
                job.video = found.video;
                delete job.code;
                log?.info(
                  `[capsule-create] reconcile recovered job=${job.id.slice(0, 8)} project=${id.slice(0, 8)} revision=${job.revision}`,
                );
              }
            } catch (error) {
              log?.warn(
                `[capsule-create] reconcile check failed job=${job.id.slice(0, 8)} error=${error instanceof Error ? error.name : "unknown"}`,
              );
            }
          }
          await save();
        }
        const pending = project.jobs.some((j) => j.status === "unknown") || !!project.uncertain;
        return pending
          ? { ok: false, code: "RECONCILE_REQUIRED", project: await snapshot(project, deps.exposeImage) }
          : { ok: true, project: await snapshot(project, deps.exposeImage) };
      }
      // Explicit user confirmation that an unknown paid outcome is abandoned:
      // never auto-resubmit, never charge again, just release the project lock.
      for (const job of unknownJobs) {
        job.status = "blocked";
        job.code = "RECONCILE_ABANDONED";
      }
      delete project.uncertain;
      await save();
      log?.warn(
        `[capsule-create] reconcile abandoned project=${id.slice(0, 8)} unknown_jobs=${unknownJobs.length} reason=user_confirmed`,
      );
      return { ok: true, project: await snapshot(project, deps.exposeImage) };
    }
    if (input.expectedRevision !== rev) return fail("STALE_REVISION");
    if (project.uncertain || project.jobs.some((j) => j.status === "unknown")) {
      log?.warn(
        `[capsule-create] request blocked op=${op} project=${id.slice(0, 8)} code=RECONCILE_REQUIRED reason=${project.uncertain ? "uncertain_billing" : "unknown_job"}`,
      );
      return fail("RECONCILE_REQUIRED");
    }
    if (input.op === "quote") {
      if (
        !only(input, [
          "op",
          "projectId",
          "expectedRevision",
          "text",
          "aspectRatio",
          "selection",
          "sceneId",
          "mode",
        ]) ||
        typeof input.text !== "string" ||
        !input.text.trim() ||
        input.text.length > 4000 ||
        (input.aspectRatio !== "9:16" && input.aspectRatio !== "16:9") ||
        (input.mode !== undefined && input.mode !== "video" && input.mode !== "image") ||
        (previous && previous.aspectRatio !== input.aspectRatio) ||
        (input.sceneId !== undefined &&
          (!validId(input.sceneId) || !previous?.shots.some((s) => s.id === input.sceneId)))
      )
        return fail("INVALID_INPUT");
      // Mode resolution: an explicit choice wins; an existing project keeps its
      // mode (a mid-project switch would invalidate the confirmed storyboard);
      // a fresh brief falls back to auto-detection.
      const requestedMode = input.mode as CreationMode | undefined;
      const mode: CreationMode = previous
        ? draftMode(previous)
        : requestedMode ?? detectCreationMode(input.text);
      if (previous && requestedMode !== undefined && requestedMode !== draftMode(previous))
        return fail("INVALID_INPUT");
      if (input.selection !== undefined) {
        if (!fresh || !validSelection(input.selection)) return fail("INVALID_SELECTION");
        project.selection = input.selection;
      }
      const context = project.selection ? await deps.library(project.selection) : undefined;
      if (context === null) return fail("ASSET_UNAVAILABLE");
      const spec = deps.videoSpec ? await deps.videoSpec() : DEFAULT_VIDEO_DURATION;
      const messages = creationMessages(
        input.text,
        input.aspectRatio,
        context,
        previous,
        input.sceneId,
        spec,
        mode,
      );
      if (JSON.stringify(messages).length > 100000) return fail("CONTEXT_TOO_LARGE");
      const prep = await deps.prepare(messages, null);
      if (prep.state !== "quote_required") {
        const code = quoteFailureCode("billing" in prep ? prep.billing.code : undefined);
        log?.warn(
          `[capsule-create] quote unavailable project=${id.slice(0, 8)} code=${code} reason=prepare_${prep.state} billing_code=${"billing" in prep ? prep.billing.code ?? "-" : "-"}`,
        );
        return fail(code);
      }
      const { taskId, callId, quote } = prep.billing;
      if (!taskId || !callId || !quote?.submittable || !quote.pricingVersion || quote.estimatedQuota === null) {
        log?.warn(
          `[capsule-create] quote unavailable project=${id.slice(0, 8)} code=QUOTE_UNAVAILABLE reason=quote_incomplete status=${quote?.status ?? "-"} submittable=${quote?.submittable === true}`,
        );
        return fail("QUOTE_UNAVAILABLE");
      }
      const ack = {
        taskId,
        callId,
        quoteId: quote.quoteId,
        pricingVersion: quote.pricingVersion,
        ackQuota: quote.estimatedQuota,
      };
      project.pending = {
        text: input.text,
        ratio: input.aspectRatio,
        mode,
        sceneId: input.sceneId,
        ack,
        messages,
        until: Date.now() + 300000,
      };
      await save();
      return { ok: true, projectId: id, billing: prep.billing, expiresAt: project.pending.until };
    }
    if (
      input.op === "confirm" &&
      only(input, ["op", "projectId", "expectedRevision", "quoteId", "confirmed"]) &&
      input.confirmed === true
    ) {
      const pending = project.pending;
      if (!pending || pending.ack.quoteId !== input.quoteId || pending.until <= Date.now())
        return fail("REQUOTE_REQUIRED");
      const ctx = project.selection ? await deps.library(project.selection) : undefined;
      const spec = deps.videoSpec ? await deps.videoSpec() : DEFAULT_VIDEO_DURATION;
      if (
        ctx === null ||
        JSON.stringify(
          creationMessages(pending.text, pending.ratio, ctx, previous, pending.sceneId, spec, pending.mode),
        ) !== JSON.stringify(pending.messages)
      )
        return fail("REQUOTE_REQUIRED");
      const prep = await deps.prepare(pending.messages, pending.ack);
      if (prep.state !== "ready") {
        const code = quoteFailureCode(prep.billing.code);
        log?.warn(
          `[capsule-create] plan unavailable project=${id.slice(0, 8)} code=${code} reason=prepare_${prep.state} billing_code=${prep.billing.code ?? "-"}`,
        );
        return fail(code);
      }
      delete project.pending;
      project.uncertain = pending.ack;
      await save();
      const result = await prep.complete({
        messages: pending.messages,
        maxTokens: 4096,
        purpose: "capsule-create",
      });
      const billing = prep.finalBilling();
      if (!result.ok && result.billingUncertain) {
        log?.warn(
          `[capsule-create] plan uncertain project=${id.slice(0, 8)} code=RECONCILE_REQUIRED billing_code=${result.code} billing_status=${billing.status}`,
        );
        return { ok: false, code: "RECONCILE_REQUIRED", billing };
      }
      delete project.uncertain;
      const parsed =
        result.ok && result.finishReason !== "length"
          ? parseCreationPlanDetailed(
              result.content,
              pending.text,
              pending.ratio,
              previous,
              pending.sceneId,
              spec,
              pending.mode,
            )
          : { ok: false as const, reason: "INVALID_JSON" as const, index: undefined };
      if (!parsed.ok) {
        const code = result.ok ? "INVALID_PLAN" : result.code;
        const snippet = result.ok
          ? result.content
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 2000)
              .replace(/[A-Za-z]:\\[^\s"']+/g, "[path]")
              .replace(/\/[^\s"']{4,}/g, "[path]")
          : "";
        log?.warn(
          `[capsule-create] plan failed project=${id.slice(0, 8)} code=${code} reason=${parsed.reason} at=${parsed.ok ? "-" : parsed.index ?? "-"} finish=${result.ok ? result.finishReason ?? "-" : "-"} billing_status=${billing.status} len=${result.ok ? result.content.length : 0} response=${snippet || "-"}`,
        );
        await save();
        return { ok: false, code, billing };
      }
      const draft = parsed.draft;
      project.turns.push({ text: pending.text, draft, sceneId: pending.sceneId, billing });
      await save();
      log?.info(
        `[capsule-create] plan ready project=${id.slice(0, 8)} revision=${draft.revision} mode=${draftMode(draft)} shots=${draft.shots.length} billing_status=${billing.status}`,
      );
      return { ok: true, project: await snapshot(project, deps.exposeImage) };
    }
    if (
      input.op === "produce" &&
      only(input, ["op", "projectId", "expectedRevision", "confirmed", "maxCredits"]) &&
      input.confirmed === true &&
      typeof input.maxCredits === "string" &&
      /^(0|[1-9]\d{0,15})(\.\d{1,6})?$/.test(input.maxCredits) &&
      Number(input.maxCredits) > 0
    ) {
      const turn = project.turns.at(-1);
      if (!turn || (project.pending && project.pending.until > Date.now()))
        return fail("CONFIRM_CURRENT_PLAN");
      if (project.jobs.some((j) => j.revision === rev && j.status === "completed"))
        return { ok: true, project: await snapshot(project, deps.exposeImage) };
      const parent = project.jobs.find((j) => j.revision === rev - 1 && j.status === "completed");
      if (turn.sceneId && !parent && rev > 1 && project.jobs.some((j) => j.status === "completed"))
        return fail("NO_MATCHING_PARENT");
      const job: Production = { id: randomUUID(), revision: rev, status: "running" };
      project.jobs.push(job);
      await save();
      log?.info(
        `[capsule-create] job start job=${job.id.slice(0, 8)} project=${id.slice(0, 8)} revision=${rev} mode=${draftMode(turn.draft)}/${turn.sceneId ? "repair" : "produce"} max_credits=${input.maxCredits}`,
      );
      const done = await deps.produce(job, turn, project.selection, input.maxCredits, parent);
      Object.assign(job, done);
      await save();
      const summary = `[capsule-create] job finished job=${job.id.slice(0, 8)} project=${id.slice(0, 8)} revision=${rev} status=${job.status} code=${job.code ?? "-"}`;
      if (job.status === "completed") log?.info(summary);
      else log?.warn(summary);
      return { ok: job.status === "completed", code: job.code, project: await snapshot(project, deps.exposeImage) };
    }
    return fail("INVALID_INPUT");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code === "ENOENT" ? "PROJECT_NOT_FOUND" : "CREATION_UNAVAILABLE";
    log?.warn(
      `[capsule-create] request error op=${op} project=${id.slice(0, 8)} code=${code} error=${e instanceof Error ? e.name : "unknown"} errno=${(e as NodeJS.ErrnoException).code ?? "-"}`,
    );
    return fail(code);
  } finally {
    busy.delete(path);
  }
}
