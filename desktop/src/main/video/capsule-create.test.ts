import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
