import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { LoopbackAdaptorManager } from "./loopback-adaptor";
import { BillingService } from "./service";

const BASE = "https://octop.example/videogen";
const FULL = ["app_scope_v1", "relay_v1", "credits_v1", "reserve_v1"];
const TASK_ID = "task-1";
const confirmedBudget = (maxCredits = "20") => ({ taskId: TASK_ID, maxCredits, confirmed: true as const });

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), "octop-adaptor-"));
  const relayCalls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const quoteCalls: Array<Record<string, unknown> | null> = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    if (url.endsWith("/api/auth/app-session")) {
      return json({ app_id: "octop_electron", app_token: "ticket-1", expires_in: 600, capabilities: FULL });
    }
    if (url.endsWith("/api/llm/config")) {
      return json({ app_id: "octop_electron", provider_name: "newapi", model: "gpt-4o-mini", protocol: "openai", max_tokens: 524288, timeout_ms: 30000, input_modalities: ["text"], vision_models: [] });
    }
    if (url.endsWith("/api/credits/budget/quote")) {
      quoteCalls.push(body);
      return json({
        control: "ok", status: "sufficient", quote_id: "quote-1", model: "gpt-4o-mini",
        effective_max_tokens: typeof body?.max_tokens === "number" ? body.max_tokens : 1024, pricing_version: 2, quota_per_credit: 100, estimated_quota: 500,
        estimated_credits: "5", available_quota: 10000, available_credits: "100", wallet_credits: "100",
        app_limit_remaining_credits: "50", held_credits: "0", shortfall_quota: null,
        shortfall_credits: null, shortfall_scope: null, sufficient: true, as_of: "2026-01-01T00:00:00Z",
      });
    }
    if (url.endsWith("/api/llm/v1/chat/completions")) {
      relayCalls.push({ url, body });
      return json({ call_id: body?.call_id, billing_status: "settled", choices: [{ message: { content: "relay-ok" }, finish_reason: "stop" }] });
    }
    return json({}, 404);
  };
  const service = new BillingService({
    baseUrl: () => BASE,
    clientVersion: () => "1.0.0",
    installationId: async () => "install-1",
    pendingFilePath: join(dir, "pending.json"),
    fetchImpl,
    resolveUserId: async () => "user-1",
  });
  await service.init();
  const adaptors = new LoopbackAdaptorManager({ service });
  return { dir, service, adaptors, relayCalls, quoteCalls };
}

test("adaptor env carries a task ticket on loopback, never an upstream key", async () => {
  const h = await harness();
  try {
    const adaptor = await h.adaptors.openForEntry("entry-1", {
      token: "jwt-1",
      model: "gpt-4o-mini",
      maxTokens: 2048,
      purpose: "capsule",
      taskId: TASK_ID,
      budget: confirmedBudget(),
    });
    assert.match(adaptor.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1\/[0-9a-f]{48}$/);
    assert.equal(adaptor.env.CREW_BASE_URL, adaptor.baseUrl);
    assert.equal(adaptor.env.CREW_API_KEY, adaptor.token);
    assert.equal(adaptor.env.CREW_MODEL_NAME, "gpt-4o-mini");
    assert.equal(JSON.stringify(adaptor.env).includes("sk-"), false);
  } finally {
    await h.adaptors.closeAll();
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("adaptor authenticated chat reaches quote then completion and returns OpenAI JSON", async () => {
  const h = await harness();
  try {
    const adaptor = await h.adaptors.openForEntry("entry-1", {
      token: "jwt-1",
      model: "gpt-4o-mini",
      maxTokens: 1024,
      purpose: "capsule",
      taskId: TASK_ID,
      budget: confirmedBudget(),
    });
    const unauthorized = await fetch(adaptor.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
      body: JSON.stringify({ model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(unauthorized.status, 401);

    const wrongModel = await fetch(adaptor.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + adaptor.token },
      body: JSON.stringify({ model: "other-model", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(wrongModel.status, 400);

    const response = await fetch(adaptor.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + adaptor.token },
      body: JSON.stringify({ model: "gpt-4o-mini", max_tokens: 4096, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    assert.equal(payload.choices[0]?.message.content, "relay-ok");
    assert.equal(h.relayCalls.length, 1);
    const body = h.relayCalls[0]!.body!;
    assert.equal(body.budget_quote_id, "quote-1");
    assert.equal(body.budget_ack_quota, 500);
    assert.equal(body.max_tokens, 1024);
    assert.equal(adaptor.requestCount(), 1);
  } finally {
    await h.adaptors.closeAll();
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("a tool request without max_tokens uses a bounded default output cap", async () => {
  const h = await harness();
  try {
    const adaptor = await h.adaptors.openForEntry("entry-1", {
      token: "jwt-1",
      model: "gpt-4o-mini",
      maxTokens: 524288,
      purpose: "capsule",
      taskId: TASK_ID,
      budget: confirmedBudget("5"),
    });
    const response = await fetch(adaptor.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + adaptor.token },
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(response.status, 200);
    assert.equal(h.quoteCalls[0]?.max_tokens, 4096);
    assert.equal(h.relayCalls[0]?.body?.max_tokens, 4096);
  } finally {
    await h.adaptors.closeAll();
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("adaptor enforces its request cap and closes on owner revoke", async () => {
  const h = await harness();
  try {
    const adaptor = await h.adaptors.openForEntry("entry-1", {
      token: "jwt-1",
      model: "gpt-4o-mini",
      purpose: "capsule",
      taskId: TASK_ID,
      budget: confirmedBudget(),
      maxRequests: 1,
    });
    const call = async () => {
      const response = await fetch(adaptor.baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + adaptor.token },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      await response.text();
      return response;
    };
    assert.equal((await call()).status, 200);
    // Reaching the request cap retires the adaptor, so no further call can
    // reach the relay through it.
    await assert.rejects(async () => {
      await call();
    });
    assert.equal(h.adaptors.activeCount(), 0);

    const second = await h.adaptors.openForEntry("entry-1", {
      token: "jwt-1",
      model: "gpt-4o-mini",
      purpose: "capsule",
      taskId: TASK_ID,
      budget: confirmedBudget(),
    });
    await h.adaptors.closeByOwner("entry-1");
    await assert.rejects(async () => {
      const response = await fetch(second.baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + second.token },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      await response.text();
    });
    assert.equal(h.adaptors.activeCount(), 0);
  } finally {
    await h.adaptors.closeAll();
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("task budget ceiling blocks the next call before any relay completion (V-R2)", async () => {
  const h = await harness();
  try {
    const adaptor = await h.adaptors.openForEntry("entry-1", {
      token: "jwt-1",
      model: "gpt-4o-mini",
      maxTokens: 1024,
      purpose: "capsule",
      taskId: TASK_ID,
      budget: confirmedBudget("8"),
    });
    const call = () =>
      fetch(adaptor.baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + adaptor.token },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
    const first = await call();
    assert.equal(first.status, 200);
    await first.text();
    assert.equal(h.relayCalls.length, 1);

    // 5 committed + 5 quoted > 8 confirmed: refused before completion.
    const second = await call();
    assert.equal(second.status, 402);
    const failure = (await second.json()) as { error?: { code?: string } };
    assert.equal(failure.error?.code, "TASK_BUDGET_EXCEEDED");
    assert.equal(h.relayCalls.length, 1);

    const view = await h.service.authorizeTaskBudget("jwt-1", confirmedBudget("8"));
    assert.equal(view.ok, true);
    if (view.ok) {
      assert.equal(view.budget.committedCredits, "5");
      assert.equal(view.budget.remainingCredits, "3");
    }
  } finally {
    await h.adaptors.closeAll();
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("a confirmed budget below the first quote sends no completion (V-R2)", async () => {
  const h = await harness();
  try {
    const adaptor = await h.adaptors.openForEntry("entry-1", {
      token: "jwt-1",
      model: "gpt-4o-mini",
      purpose: "capsule",
      taskId: TASK_ID,
      budget: confirmedBudget("2"),
    });
    const response = await fetch(adaptor.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + adaptor.token },
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(response.status, 402);
    const failure = (await response.json()) as { error?: { code?: string } };
    assert.equal(failure.error?.code, "TASK_BUDGET_EXCEEDED");
    assert.equal(h.relayCalls.length, 0);
  } finally {
    await h.adaptors.closeAll();
    await rm(h.dir, { recursive: true, force: true });
  }
});

test("no confirmed task budget keeps the paid tool adaptor closed (V-R2)", async () => {
  const h = await harness();
  try {
    await assert.rejects(
      h.adaptors.openForEntry("entry-1", {
        token: "jwt-1",
        model: "gpt-4o-mini",
        purpose: "capsule",
        taskId: TASK_ID,
        budget: { taskId: TASK_ID, maxCredits: "0", confirmed: true },
      }),
      /task budget/,
    );
    assert.equal(h.adaptors.activeCount(), 0);
    assert.equal(h.relayCalls.length, 0);

    const invalid = await h.service.authorizeTaskBudget("jwt-1", { taskId: TASK_ID, maxCredits: "20" });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.code, "TASK_BUDGET_REQUIRED");
  } finally {
    await h.adaptors.closeAll();
    await rm(h.dir, { recursive: true, force: true });
  }
});
