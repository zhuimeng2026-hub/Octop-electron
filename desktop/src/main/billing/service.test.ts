import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BillingService } from "./service";

const BASE = "https://octop.example/videogen";
const FULL = ["app_scope_v1", "relay_v1", "credits_v1", "reserve_v1"];
const BASE_CAPS = ["app_scope_v1", "relay_v1", "credits_v1"];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function quoteBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    control: "ok",
    status: "sufficient",
    quote_id: "quote-1",
    model: "gpt-4o-mini",
    effective_max_tokens: 1024,
    pricing_version: 2,
    quota_per_credit: 100,
    estimated_quota: 500,
    estimated_credits: "5",
    available_quota: 10000,
    available_credits: "100",
    wallet_credits: "100",
    app_limit_remaining_credits: "50",
    held_credits: "0",
    shortfall_quota: null,
    shortfall_credits: null,
    shortfall_scope: null,
    sufficient: true,
    as_of: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

async function makeService(options: {
  capabilities?: string[];
  completion?: (init?: RequestInit) => Response | Promise<Response>;
  quote?: Record<string, unknown>;
  callStatus?: { status: number; body: unknown };
  resolveUserId?: (token: string) => Promise<string | null>;
  pendingFilePath?: (dir: string) => string;
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), "octop-billing-svc-"));
  const pendingFilePath = options.pendingFilePath ? options.pendingFilePath(dir) : join(dir, "pending-calls.json");
  const completed: Array<Record<string, unknown>> = [];
  const requestedUrls: string[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.endsWith("/api/credits/balance")) {
      return json({
        check_id: "check-1", reason: "ok", mode: "reserve", status: "ok",
        wallet_credits: "100", app_limit_remaining: "50", available_credits: "100",
        gateway_available_credits: "100", held_credits: "0", shadow_available_credits: null,
        as_of: "2026-01-01T00:00:00Z",
      });
    }
    if (url.endsWith("/api/auth/app-session")) {
      return json({ app_id: "octop_electron", app_token: "ticket-1", expires_in: 600, capabilities: options.capabilities ?? FULL });
    }
    if (url.endsWith("/api/llm/config")) {
      return json({ app_id: "octop_electron", provider_name: "newapi", model: "gpt-4o-mini", protocol: "openai", max_tokens: 2048, timeout_ms: 30000, input_modalities: ["text"], vision_models: [] });
    }
    if (url.endsWith("/api/credits/budget/quote")) {
      return json(options.quote ?? quoteBody());
    }
    if (url.endsWith("/api/llm/v1/chat/completions")) {
      completed.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (options.completion) return options.completion(init);
      return json({ call_id: "call-1", billing_status: "settled", choices: [{ message: { content: "done" }, finish_reason: "stop" }] });
    }
    if (url.includes("/api/credits/calls/")) {
      const status = options.callStatus ?? { status: 200, body: { task_id: "task-1", call_id: "call-1", status: "settled", net_credits: "5" } };
      return json(status.body, status.status);
    }
    return json({}, 404);
  };
  const service = new BillingService({
    baseUrl: () => BASE,
    clientVersion: () => "1.0.0",
    installationId: async () => "install-1",
    pendingFilePath,
    fetchImpl,
    resolveUserId: options.resolveUserId ?? (async () => "user-1"),
    logger: { info: () => {}, warn: () => {} },
  });
  await service.init();
  return { service, dir, pendingFilePath, completed, requestedUrls };
}

test("quote binds to completion and clamps max_tokens to the quote", async () => {
  const h = await makeService();
  try {
    const quoted = await h.service.quote("jwt-1", {
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 4096,
    });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    assert.equal(quoted.model, "gpt-4o-mini");
    assert.ok(quoted.taskId && quoted.callId);
    assert.equal(quoted.quote.submittable, true);

    const ack = {
      quoteId: quoted.quote.quoteId,
      pricingVersion: quoted.quote.pricingVersion as number,
      ackQuota: quoted.quote.estimatedQuota as number,
    };
    const result = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 1024,
      budget: ack,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcome.kind, "result");
    assert.equal(h.completed.length, 1);
    const body = h.completed[0]!;
    assert.equal(body.budget_quote_id, "quote-1");
    assert.equal(body.budget_pricing_version, 2);
    assert.equal(body.budget_ack_quota, 500);
    assert.equal(body.max_tokens, 1024);
    assert.equal(body.task_id, quoted.taskId);
    assert.equal(body.call_id, quoted.callId);
    assert.equal(h.service.pendingCalls().list().length, 0);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("changed messages or an acknowledgement mismatch require reconfirmation", async () => {
  const h = await makeService();
  try {
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    const budget = {
      quoteId: quoted.quote.quoteId,
      pricingVersion: quoted.quote.pricingVersion as number,
      ackQuota: quoted.quote.estimatedQuota as number,
    };
    const changed = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "different" }],
      budget,
    });
    assert.equal(changed.ok, false);
    if (!changed.ok) assert.equal(changed.code, "CREDIT_BUDGET_RECONFIRM");

    const wrongAck = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      budget: { ...budget, ackQuota: 499 },
    });
    assert.equal(wrongAck.ok, false);
    if (!wrongAck.ok) assert.equal(wrongAck.code, "CREDIT_BUDGET_RECONFIRM");
    assert.equal(h.completed.length, 0);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("without reserve capability the paid completion closes", async () => {
  const h = await makeService({ capabilities: BASE_CAPS });
  try {
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    const result = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      budget: {
        quoteId: quoted.quote.quoteId,
        pricingVersion: quoted.quote.pricingVersion as number,
        ackQuota: quoted.quote.estimatedQuota as number,
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "RESERVE_UNSUPPORTED");
      assert.equal(result.billingUncertain, false);
    }
    assert.equal(h.completed.length, 0);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("a check-mode unbound quote completes with base capabilities", async () => {
  const h = await makeService({
    capabilities: BASE_CAPS,
    quote: quoteBody({
      control: "check",
      status: "unbound",
      sufficient: true,
      available_quota: null,
      available_credits: null,
      wallet_credits: null,
      app_limit_remaining_credits: null,
      held_credits: null,
      shortfall_quota: 0,
      shortfall_credits: "0",
      shortfall_scope: "unknown",
    }),
  });
  try {
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    assert.equal(quoted.quote.submittable, true);
    assert.equal(quoted.quote.control, "check");
    const result = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      budget: {
        quoteId: quoted.quote.quoteId,
        pricingVersion: quoted.quote.pricingVersion as number,
        ackQuota: quoted.quote.estimatedQuota as number,
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.outcome.kind, "result");
    assert.equal(h.completed.length, 1);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("a pending outcome persists only the minimal tuple and status removes it", async () => {
  const h = await makeService({ completion: () => json({ call_id: "call-1", billing_status: "pending" }, 202) });
  try {
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "secret prompt" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    const result = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "secret prompt" }],
      budget: {
        quoteId: quoted.quote.quoteId,
        pricingVersion: quoted.quote.pricingVersion as number,
        ackQuota: quoted.quote.estimatedQuota as number,
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.outcome.kind, "status");
    const list = h.service.pendingCalls().list();
    assert.equal(list.length, 1);
    const tuple = list[0]!;
    assert.deepEqual(Object.keys(tuple).sort(), ["appId", "callId", "lastStatus", "startedAt", "taskId", "userId"].sort());
    assert.equal(tuple.userId, "user-1");
    assert.equal(tuple.lastStatus, "pending");
    const raw = await readFile(h.pendingFilePath, "utf8");
    assert.equal(raw.includes("secret prompt"), false);
    assert.equal(raw.includes("jwt-1"), false);

    const status = await h.service.getCallStatus("jwt-1", tuple.callId);
    assert.equal(status.ok, true);
    if (status.ok) assert.equal(status.call.status, "settled");
    assert.equal(h.service.pendingCalls().list().length, 0);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("cancelling an in-flight completion returns CANCELLED with an uncertain billing state", async () => {
  const h = await makeService({
    completion: (init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }
      }),
  });
  try {
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    const pending = h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      budget: {
        quoteId: quoted.quote.quoteId,
        pricingVersion: quoted.quote.pricingVersion as number,
        ackQuota: quoted.quote.estimatedQuota as number,
      },
    });
    // Let the request reach the completion endpoint.
    await new Promise((resolve) => setTimeout(resolve, 60));
    const cancelled = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      cancel: true,
    });
    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) {
      assert.equal(cancelled.code, "CANCELLED");
      assert.equal(cancelled.billingUncertain, true);
    }
    const settled = await pending;
    assert.equal(settled.ok, false);
    if (!settled.ok) {
      assert.equal(settled.code, "CANCELLED");
      assert.equal(settled.billingUncertain, true);
    }
    // The submitted call stays in the pending registry for read-only lookup.
    assert.equal(h.service.pendingCalls().list().length, 1);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("insufficient quotes are never submittable", async () => {
  const h = await makeService({
    quote: quoteBody({ status: "insufficient", sufficient: false, shortfall_quota: 700, shortfall_credits: "7", available_quota: 0, available_credits: "0" }),
  });
  try {
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (quoted.ok) {
      assert.equal(quoted.quote.submittable, false);
      assert.equal(quoted.quote.shortfallCredits, "7");
    }
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("pending tuples are isolated by verified owner and unknown owners are never queried or shown (V-R1)", async () => {
  const h = await makeService({
    resolveUserId: async (token) => (token === "jwt-a" ? "user-a" : token === "jwt-b" ? "user-b" : null),
    completion: () => json({ call_id: "call-pending", billing_status: "pending" }, 202),
    callStatus: { status: 200, body: { task_id: "task-a", call_id: "call-a", status: "pending", net_credits: null } },
  });
  try {
    const quoted = await h.service.quote("jwt-a", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    const submitted = await h.service.complete("jwt-a", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      budget: {
        quoteId: quoted.quote.quoteId,
        pricingVersion: quoted.quote.pricingVersion as number,
        ackQuota: quoted.quote.estimatedQuota as number,
      },
    });
    assert.equal(submitted.ok, true);
    const aCallId = quoted.callId;
    // An old registry entry with no verified owner must stay invisible too.
    await h.service.pendingCalls().record({
      userId: null,
      appId: "octop_electron",
      taskId: "task-unknown",
      callId: "call-unknown-owner",
      startedAt: Date.now(),
      lastStatus: "submitted",
    });

    // Account B: no A call id in the balance pending list, and no read-only
    // lookup for A's call or the unowned entry.
    h.requestedUrls.length = 0;
    const balanceB = await h.service.getBalance("jwt-b");
    assert.equal(balanceB.ok, true);
    if (balanceB.ok) {
      assert.deepEqual(balanceB.pending.map((item) => item.callId), []);
    }
    assert.equal(h.requestedUrls.some((url) => url.includes(aCallId)), false);
    assert.equal(h.requestedUrls.some((url) => url.includes("call-unknown-owner")), false);

    // Unfiltered internal listing still holds A's tuple and the unowned one.
    assert.equal(h.service.pendingCalls().list().length, 2);
    assert.equal(h.service.pendingCalls().listFor("user-b").length, 0);

    // Switching back to A restores the original call_id (still pending).
    const balanceA = await h.service.getBalance("jwt-a");
    assert.equal(balanceA.ok, true);
    if (balanceA.ok) {
      assert.deepEqual(balanceA.pending.map((item) => item.callId), [aCallId]);
      assert.equal(balanceA.pending[0]?.userId, "user-a");
      assert.equal(balanceA.pending[0]?.appId, "octop_electron");
    }
    assert.equal(h.requestedUrls.some((url) => url.includes("/api/credits/calls/" + aCallId)), true);
    assert.equal(h.requestedUrls.some((url) => url.includes("call-unknown-owner")), false);

    // B querying A's call id must not receive A's local tuple either.
    const statusB = await h.service.getCallStatus("jwt-b", aCallId);
    assert.equal(statusB.ok, true);
    if (statusB.ok) assert.equal(statusB.local, null);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("a failed pending registry write blocks the paid completion (V-R3)", async () => {
  const h = await makeService({
    pendingFilePath: (dir) => join(dir, "not-a-directory", "pending-calls.json"),
    completion: () => json({ call_id: "call-1", billing_status: "settled", choices: [{ message: { content: "done" }, finish_reason: "stop" }] }),
  });
  try {
    // The blocker is a regular file where the registry directory should be.
    await writeFile(join(h.dir, "not-a-directory"), "blocked", "utf8");
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    const result = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      budget: {
        quoteId: quoted.quote.quoteId,
        pricingVersion: quoted.quote.pricingVersion as number,
        ackQuota: quoted.quote.estimatedQuota as number,
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "PENDING_STORE_FAILED");
      assert.equal(result.billingUncertain, false);
    }
    assert.equal(h.completed.length, 0);
    assert.equal(h.service.pendingCalls().list().length, 0);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("paid completion requires a server-verified owner", async () => {
  const h = await makeService({ resolveUserId: async () => null });
  try {
    const quoted = await h.service.quote("jwt-1", { messages: [{ role: "user", content: "hello" }] });
    assert.equal(quoted.ok, true);
    if (!quoted.ok) return;
    const result = await h.service.complete("jwt-1", {
      taskId: quoted.taskId,
      callId: quoted.callId,
      messages: [{ role: "user", content: "hello" }],
      budget: {
        quoteId: quoted.quote.quoteId,
        pricingVersion: quoted.quote.pricingVersion as number,
        ackQuota: quoted.quote.estimatedQuota as number,
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "AUTH_FAILED");
    assert.equal(h.completed.length, 0);
  } finally {
    await rm(h.dir, { recursive: true, force: true });
  }
});
