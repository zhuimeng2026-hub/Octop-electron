import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { creationRequest, type CreationDeps } from "./capsule-create";
import type { BudgetQuote } from "../../shared/billing-contract";

test("creation rejects remake data, restores revisions and never replays a confirmation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "create-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0,
    renders = 0;
  const billing = {
    taskId: "task",
    callId: "call",
    status: "payment_required",
    quote: { quoteId: "q", pricingVersion: 1, estimatedQuota: 5, submittable: true } as BudgetQuote,
  };
  const deps: CreationDeps = {
    root,
    library: async () => null,
    prepare: async (_, ack) =>
      ack
        ? {
            state: "ready",
            finalBilling: () => billing,
            complete: async () => {
              calls++;
              return {
                ok: true,
                content: JSON.stringify({ shots: [{ id: "s1", seconds: 5, description: "day" }] }),
                billingStatus: "settled",
                finishReason: "stop",
              };
            },
          }
        : { state: "quote_required", billing },
    produce: async (job) => {
      renders++;
      return { ...job, status: "completed" };
    },
  };
  const q = { op: "quote", text: "day", expectedRevision: 0, aspectRatio: "9:16" };
  assert.deepEqual(await creationRequest(deps, { ...q, breakdown: {} }), {
    ok: false,
    code: "INVALID_INPUT",
  });
  const result = await creationRequest(deps, q);
  assert.ok("projectId" in result && result.projectId);
  const projectId = result.projectId;
  assert.equal(calls, 0);
  const confirm = { op: "confirm", confirmed: true, projectId, quoteId: "q", expectedRevision: 0 };
  assert.equal((await creationRequest(deps, { ...confirm, quoteId: "other" })).ok, false);
  assert.equal((await creationRequest(deps, confirm)).ok, true);
  assert.equal((await creationRequest(deps, confirm)).ok, false);
  assert.equal(calls, 1);
  const read = { op: "read", projectId };
  assert.equal((await creationRequest({ ...deps, root: join(root, "other") }, read)).ok, false);
  const restored = await creationRequest({ ...deps }, read);
  assert.ok("project" in restored && restored.project?.turns[0]?.draft.revision === 1);
  const run = { projectId, op: "produce", expectedRevision: 1, confirmed: true, maxCredits: "10" };
  assert.equal((await creationRequest(deps, { ...run, workspace_dir: "other" })).ok, false);
  assert.equal((await creationRequest(deps, run)).ok, true);
  assert.equal((await creationRequest(deps, run)).ok, true);
  assert.equal(renders, 1);
});

test("unsettled planning survives restart and blocks a second charge", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-unknown-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const billing = {
    taskId: "t",
    callId: "c",
    status: "payment_required",
    quote: { quoteId: "q", pricingVersion: 1, estimatedQuota: 1, submittable: true } as BudgetQuote,
  };
  let attempts = 0;
  const deps: CreationDeps = {
    root,
    library: async () => null,
    produce: async () => {
      throw Error("unexpected");
    },
    prepare: async (_, ack) =>
      ack
        ? {
            state: "ready",
            finalBilling: () => billing,
            complete: async () => {
              attempts++;
              return { ok: false, code: "PENDING", message: "pending", billingUncertain: true };
            },
          }
        : { state: "quote_required", billing },
  };
  const quote = { op: "quote", expectedRevision: 0, text: "new", aspectRatio: "16:9" };
  const first = await creationRequest(deps, quote);
  assert.ok("projectId" in first && first.projectId);
  const projectId = first.projectId;
  const confirmed = { op: "confirm", confirmed: true, quoteId: "q", expectedRevision: 0, projectId };
  assert.equal((await creationRequest(deps, confirmed)).ok, false);
  assert.deepEqual(await creationRequest({ ...deps }, confirmed), { ok: false, code: "RECONCILE_REQUIRED" });
  assert.deepEqual(await creationRequest({ ...deps }, { ...quote, projectId }), {
    ok: false,
    code: "RECONCILE_REQUIRED",
  });
  assert.equal(attempts, 1);
});

test("restart turns a running job into unknown with a log and blocks further work", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-restart-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const logs: string[] = [];
  const logger = { info: (line: string) => logs.push(line), warn: (line: string) => logs.push(line) };
  const billing = {
    taskId: "t",
    callId: "c",
    status: "payment_required",
    quote: { quoteId: "q", pricingVersion: 1, estimatedQuota: 1, submittable: true } as BudgetQuote,
  };
  const deps: CreationDeps = {
    root,
    logger,
    library: async () => null,
    produce: async (job) => ({ ...job, status: "completed" }),
    prepare: async (_, ack) =>
      ack
        ? {
            state: "ready",
            finalBilling: () => billing,
            complete: async () => ({
              ok: true,
              content: JSON.stringify({ shots: [{ id: "s1", seconds: 5, description: "day" }] }),
              billingStatus: "settled",
              finishReason: "stop",
            }),
          }
        : { state: "quote_required", billing },
  };
  const quote = { op: "quote", expectedRevision: 0, text: "new", aspectRatio: "9:16" };
  const first = await creationRequest(deps, quote);
  assert.ok("projectId" in first && first.projectId);
  const projectId = first.projectId;
  const confirmed = { op: "confirm", confirmed: true, quoteId: "q", expectedRevision: 0, projectId };
  assert.equal((await creationRequest(deps, confirmed)).ok, true);
  const path = join(root, `${projectId}.json`);
  const project = JSON.parse(await readFile(path, "utf8"));
  project.jobs.push({ id: "12345678-abcd-job", revision: 1, status: "running" });
  await writeFile(path, JSON.stringify(project));
  const read = await creationRequest(deps, { op: "read", projectId });
  const snapshotProject = "project" in read ? read.project : undefined;
  assert.equal(snapshotProject?.jobs[0]?.status, "unknown");
  assert.ok(
    logs.some((line) =>
      line.includes(
        `job interrupted job=12345678 revision=1 project=${projectId.slice(0, 8)} status=running->unknown`,
      ),
    ),
  );
  const blocked = await creationRequest(deps, { ...quote, projectId, expectedRevision: 1 });
  assert.equal(blocked.code, "RECONCILE_REQUIRED");
  assert.ok(
    logs.some((line) =>
      line.includes(
        `request blocked op=quote project=${projectId.slice(0, 8)} code=RECONCILE_REQUIRED reason=unknown_job`,
      ),
    ),
  );
  const checked = await creationRequest(deps, { op: "reconcile", projectId, action: "check" });
  assert.equal(checked.code, "RECONCILE_REQUIRED");
  const reconciled = await creationRequest(
    {
      ...deps,
      reconcile: async (job) => ({ workspace: "/tmp/ws", video: "/tmp/ws/final.mp4" }),
    },
    { op: "reconcile", projectId, action: "check" },
  );
  assert.equal(reconciled.ok, true);
  const after = "project" in reconciled ? reconciled.project : undefined;
  assert.equal(after?.jobs[0]?.status, "completed");
  assert.equal((await creationRequest(deps, { ...quote, projectId, expectedRevision: 1 })).ok, true);
});

test("explicit abandon releases an unknown job without resubmitting paid work", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-abandon-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const billing = {
    taskId: "t",
    callId: "c",
    status: "payment_required",
    quote: { quoteId: "q", pricingVersion: 1, estimatedQuota: 1, submittable: true } as BudgetQuote,
  };
  let produces = 0;
  const deps: CreationDeps = {
    root,
    library: async () => null,
    produce: async (j) => {
      produces++;
      return { ...j, status: "unknown", code: "RECONCILE_REQUIRED" };
    },
    prepare: async (_, ack) =>
      ack
        ? {
            state: "ready",
            finalBilling: () => billing,
            complete: async () => ({
              ok: true,
              content: JSON.stringify({ shots: [{ id: "s1", seconds: 5, description: "day" }] }),
              billingStatus: "settled",
              finishReason: "stop",
            }),
          }
        : { state: "quote_required", billing },
  };
  const first = await creationRequest(deps, { op: "quote", expectedRevision: 0, text: "new", aspectRatio: "9:16" });
  assert.ok("projectId" in first && first.projectId);
  const projectId = first.projectId;
  assert.equal((await creationRequest(deps, { op: "confirm", confirmed: true, quoteId: "q", expectedRevision: 0, projectId })).ok, true);
  const run = { op: "produce", projectId, expectedRevision: 1, confirmed: true, maxCredits: "5" };
  assert.equal((await creationRequest(deps, run)).code, "RECONCILE_REQUIRED");
  assert.equal((await creationRequest(deps, { ...run, expectedRevision: 1 })).code, "RECONCILE_REQUIRED");
  assert.equal(produces, 1);
  const abandoned = await creationRequest(deps, { op: "reconcile", projectId, action: "abandon" });
  assert.equal(abandoned.ok, true);
  const after = "project" in abandoned ? abandoned.project : undefined;
  assert.equal(after?.jobs[0]?.status, "blocked");
  assert.equal(after?.jobs[0]?.code, "RECONCILE_ABANDONED");
  assert.equal((await creationRequest(deps, { op: "quote", expectedRevision: 1, text: "new", aspectRatio: "9:16", projectId })).ok, true);
  assert.equal(produces, 1);
});

test("quote and confirm pass explained billing failures through, others stay generic", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cc-quote-code-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const denied = {
    state: "fallback" as const,
    billing: { taskId: null, callId: null, status: "unavailable", code: "APP_ACCESS_DENIED" },
  };
  const billing = {
    taskId: "t",
    callId: "c",
    status: "payment_required",
    quote: { quoteId: "q", pricingVersion: 1, estimatedQuota: 1, submittable: true } as BudgetQuote,
  };
  const prepare: CreationDeps["prepare"] = async (_messages, ack) =>
    ack ? denied : { state: "quote_required", billing };
  const deps: CreationDeps = {
    root,
    library: async () => null,
    prepare,
    produce: async (job) => ({ ...job, status: "blocked" }),
  };
  const quote = { op: "quote", expectedRevision: 0, text: "brief", aspectRatio: "9:16" };
  const first = await creationRequest(deps, quote);
  assert.ok("projectId" in first && first.projectId);
  const projectId = first.projectId;
  assert.deepEqual(
    await creationRequest(deps, {
      op: "confirm",
      confirmed: true,
      projectId,
      quoteId: "q",
      expectedRevision: 0,
    }),
    { ok: false, code: "APP_ACCESS_DENIED" },
  );
  // An unexplained preparation failure keeps the generic quote error.
  const broken: CreationDeps = {
    ...deps,
    prepare: async () => ({
      state: "fallback",
      billing: { taskId: null, callId: null, status: "unavailable", code: "HTTP_502" },
    }),
  };
  assert.deepEqual(await creationRequest(broken, quote), { ok: false, code: "QUOTE_UNAVAILABLE" });
});
