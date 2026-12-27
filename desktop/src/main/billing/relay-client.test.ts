import assert from "node:assert/strict";
import { test } from "node:test";

import { AppSessionManager } from "./app-session";
import { LlmRelayClient, parseBudgetQuote, parseLlmConfig, parseMediaConfig } from "./relay-client";

const BASE = "https://octop.example/videogen";
const FULL = ["app_scope_v1", "relay_v1", "credits_v1", "reserve_v1"];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function configBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    app_id: "octop_electron",
    provider_name: "newapi",
    model: "gpt-4o-mini",
    protocol: "openai",
    max_tokens: 2048,
    timeout_ms: 30000,
    input_modalities: ["text"],
    vision_models: [],
    ...extra,
  };
}

function quoteBody(): Record<string, unknown> {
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
  };
}

function harness(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  let appSessions = 0;
  const requests: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.endsWith("/api/auth/app-session")) {
      appSessions += 1;
      return json({ app_id: "octop_electron", app_token: "ticket-" + appSessions, expires_in: 600, capabilities: FULL });
    }
    requests.push({ url, method: init?.method ?? "GET", headers, body: init?.body ? JSON.parse(String(init.body)) : null });
    return handler(url, init);
  };
  const session = new AppSessionManager({
    baseUrl: () => BASE,
    clientVersion: () => "1.0.0",
    installationId: async () => "install-1",
    fetchImpl,
  });
  const client = new LlmRelayClient({ baseUrl: () => BASE, session, fetchImpl });
  return { client, requests, appSessionCount: () => appSessions };
}

test("parseLlmConfig rejects any credential field or wrong identity", () => {
  assert.ok(parseLlmConfig(configBody()));
  assert.equal(parseLlmConfig(configBody({ api_key: "sk-x" })), null);
  assert.equal(parseLlmConfig(configBody({ base_url: "https://x" })), null);
  assert.equal(parseLlmConfig(configBody({ app_id: "other" })), null);
  assert.equal(parseLlmConfig(configBody({ protocol: "anthropic" })), null);
});

test("getConfig sends both the JWT and the app ticket and never reads a key", async () => {
  const h = harness(() => json(configBody()));
  const result = await h.client.getConfig("jwt-1");
  assert.equal(result.config.model, "gpt-4o-mini");
  assert.equal(result.reserveCapable, true);
  const req = h.requests[0]!;
  assert.equal(req.url, BASE + "/api/llm/config");
  assert.equal(req.headers.get("Authorization"), "Bearer jwt-1");
  assert.equal(req.headers.get("X-Octop-App-Session"), "ticket-1");
});

test("a 401 AUTH_FAILED on a read-only call refreshes the ticket exactly once", async () => {
  let balanceCalls = 0;
  const h = harness((url) => {
    if (url.endsWith("/api/credits/balance")) {
      balanceCalls += 1;
      if (balanceCalls === 1) {
        return json({ error: { code: "AUTH_FAILED", message: "bad ticket" } }, 401);
      }
      return json({ status: "ok", reason: "ok", mode: "wallet", wallet_credits: "10.5", app_limit_remaining: "5", available_credits: "10.5", gateway_available_credits: "10.5", held_credits: "0", shadow_available_credits: "10.5", as_of: "2026-01-01T00:00:00Z", check_id: "c1" });
    }
    return json({}, 404);
  });
  const result = await h.client.getBalance("jwt-1");
  assert.equal(result.balance.walletCredits, "10.5");
  assert.equal(h.appSessionCount(), 2);
  assert.equal(balanceCalls, 2);
  assert.equal(h.requests[1]?.headers.get("X-Octop-App-Session"), "ticket-2");
});

test("APP_ACCESS_EXPIRED is not retried and does not refresh the ticket", async () => {
  const h = harness(() => json({ error: { code: "APP_ACCESS_EXPIRED", message: "expired" } }, 403));
  await assert.rejects(
    () => h.client.getConfig("jwt-1"),
    (err: unknown) => (err as { code?: string }).code === "APP_ACCESS_EXPIRED",
  );
  assert.equal(h.appSessionCount(), 1);
  assert.equal(h.requests.length, 1);
});

test("complete sends the quote acknowledgement fields and maps JSON results", async () => {
  const h = harness(() => json({
    call_id: "call-1",
    billing_status: "settled",
    choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
    usage: { input_tokens: 3, output_tokens: 2 },
  }));
  const outcome = await h.client.complete("jwt-1", {
    taskId: "task-1",
    callId: "call-1",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 1024,
    budgetAck: { quoteId: "quote-1", pricingVersion: 2, ackQuota: 500 },
  });
  assert.equal(outcome.kind, "result");
  const body = h.requests[0]?.body as Record<string, unknown>;
  assert.equal(body.budget_quote_id, "quote-1");
  assert.equal(body.budget_pricing_version, 2);
  assert.equal(body.budget_ack_quota, 500);
  assert.equal(body.task_id, "task-1");
  assert.equal(body.call_id, "call-1");
});

test("an unbound check-mode quote is submittable; disabled and insufficient are not", () => {
  const unbound = parseBudgetQuote({
    ...quoteBody(),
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
  });
  assert.ok(unbound);
  assert.equal(unbound.submittable, true);
  assert.equal(parseBudgetQuote({ ...quoteBody(), status: "disabled" })?.submittable, false);
  assert.equal(parseBudgetQuote({ ...quoteBody(), status: "insufficient", sufficient: false })?.submittable, false);
});

test("a 202 completion becomes a status outcome and never retries", async () => {
  const h = harness(() => json({ call_id: "call-1", billing_status: "pending" }, 202));
  const outcome = await h.client.complete("jwt-1", {
    taskId: "task-1",
    callId: "call-1",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  });
  assert.deepEqual(outcome, { kind: "status", taskId: "task-1", callId: "call-1", billingStatus: "pending" });
  assert.equal(h.requests.length, 1);
});

test("a completion network failure is an unknown outcome tied to the same call id", async () => {
  const h = harness(() => {
    throw new Error("network down");
  });
  const outcome = await h.client.complete("jwt-1", {
    taskId: "task-1",
    callId: "call-1",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  });
  assert.deepEqual(outcome, { kind: "unknown", taskId: "task-1", callId: "call-1", reason: "network", billingStatus: null });
  assert.equal(h.requests.length, 1);
});

test("SSE content and done events become a result; EOF without done is unknown", async () => {
  const sse = "event: thinking\ndata: {\"text\":\"hmm\"}\n\nevent: content\ndata: {\"text\":\"hello\"}\n\nevent: done\ndata: {\"call_id\":\"call-1\",\"billing_status\":\"settled\",\"finish_reason\":\"stop\"}\n\n";
  const h = harness(() => new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
  const outcome = await h.client.complete("jwt-1", {
    taskId: "task-1",
    callId: "call-1",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  });
  assert.equal(outcome.kind, "result");
  if (outcome.kind === "result") {
    assert.equal(outcome.content, "hello");
    assert.equal(outcome.thinking, "hmm");
    assert.equal(outcome.billingStatus, "settled");
  }

  const eof = harness(() => new Response("event: content\ndata: {\"text\":\"partial\"}\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } }));
  const cut = await eof.client.complete("jwt-1", {
    taskId: "task-1",
    callId: "call-1",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  });
  assert.equal(cut.kind, "unknown");
  if (cut.kind === "unknown") assert.equal(cut.reason, "stream_eof");
});

test("quote and usage map their response shapes", async () => {
  const h = harness((url) => {
    if (url.includes("/api/credits/budget/quote")) return json(quoteBody());
    if (url.includes("/api/credits/usage")) {
      return json({
        items: [{
          app_id: "octop_electron", task_id: "task-1", call_id: "call-1", model: "m",
          input_tokens: 3, output_tokens: 2, net_credits: "0.5", status: "settled",
          budget_state: "settled", reserved_credits: "0", created_at: "2026-01-01T00:00:00Z",
        }],
        next_cursor: "cursor-2",
      });
    }
    return json({}, 404);
  });
  const quote = await h.client.quote("jwt-1", {
    taskId: "task-1",
    callId: "call-1",
    model: "gpt-4o-mini",
    maxTokens: 1024,
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(quote.submittable, true);
  assert.equal(quote.estimatedCredits, "5");
  const page = await h.client.listUsage("jwt-1", { cursor: "cursor-1", limit: 20 });
  assert.equal(page.items.length, 1);
  assert.equal(page.nextCursor, "cursor-2");
  assert.match(h.requests[1]!.url, /cursor=cursor-1/);
});

test("activity reports only the allowed fields and treats 202 as success", async () => {
  const h = harness(() => new Response("", { status: 202 }));
  await h.client.reportActivity("jwt-1", {
    eventId: "event-12345678",
    eventType: "task_started",
    taskId: "task-1",
    occurredAt: "2026-01-01T00:00:00Z",
  });
  const body = h.requests[0]?.body as Record<string, unknown>;
  assert.deepEqual(body, {
    event_id: "event-12345678",
    event_type: "task_started",
    task_id: "task-1",
    occurred_at: "2026-01-01T00:00:00Z",
  });
  assert.equal(h.requests[0]?.url, BASE + "/api/apps/activity");
});

test("parseMediaConfig reads server-issued video config and tolerates legacy or malformed fields", () => {
  const base = {
    provider_id: "newapi-default",
    image_enabled: true,
    video_enabled: true,
    image_model: "image-01",
    video_model: "MiniMax-Hailuo-2.3",
  };
  const legacy = parseMediaConfig(base);
  assert.equal(legacy?.videoModel, "MiniMax-Hailuo-2.3");
  assert.equal(legacy?.video, null);

  const withVideo = parseMediaConfig({
    ...base,
    video_model: "MiniMax-H3-Max",
    video: {
      model: "MiniMax-H3-Max",
      engine: "gateway-minimax-h3",
      duration: { min: 5, max: 15 },
      h3: {
        allowed_models: ["MiniMax-H3-Max"],
        submit_path: "/v2/video_generation",
        query_path: "/v2/query/video_generation/{task_id}",
      },
    },
  });
  assert.equal(withVideo?.video?.model, "MiniMax-H3-Max");
  assert.equal(withVideo?.video?.engine, "gateway-minimax-h3");
  assert.deepEqual(withVideo?.video?.duration, { min: 5, max: 15 });

  const withDiscrete = parseMediaConfig({
    ...base,
    video: { model: "MiniMax-Hailuo-2.3", engine: "gateway-minimax-hailuo-2.3", duration: { min: 6, max: 10, allowed: [6, 10] } },
  });
  assert.deepEqual(withDiscrete?.video?.duration, { min: 6, max: 10, allowed: [6, 10] });
  assert.equal(
    parseMediaConfig({ ...base, video: { model: "x", engine: "e", duration: { min: 10, max: 6 } } })?.video?.duration,
    undefined,
  );
  assert.deepEqual(withVideo?.video?.h3?.allowedModels, ["MiniMax-H3-Max"]);
  assert.equal(withVideo?.video?.h3?.submitPath, "/v2/video_generation");
  assert.equal(withVideo?.video?.h3?.queryPath, "/v2/query/video_generation/{task_id}");

  // Missing engine or unexpected credential fields in the video block are rejected.
  assert.equal(parseMediaConfig({ ...base, video: { model: "x" } })?.video, null);
  assert.equal(parseMediaConfig({ ...base, video: { model: "x", engine: "e", api_key: "sk-x" } }), null);
  assert.equal(
    parseMediaConfig({ ...base, video: { model: "x", engine: "e", h3: { token: "secret" } } }),
    null,
  );
  // Unsafe paths are dropped instead of being trusted for the loopback whitelist.
  const unsafe = parseMediaConfig({
    ...base,
    video: {
      model: "MiniMax-H3-Max",
      engine: "gateway-minimax-h3",
      h3: { allowed_models: ["MiniMax-H3-Max"], submit_path: "v2/video_generation", query_path: "/v2/q?x={task_id}" },
    },
  });
  assert.equal(unsafe?.video?.h3, null);

  // Older servers prefixed the relay mount; normalization keeps env and forwarding mount-relative.
  const prefixedPaths = parseMediaConfig({
    ...base,
    video: {
      model: "MiniMax-H3-Max",
      engine: "gateway-minimax-h3",
      h3: {
        allowed_models: ["MiniMax-H3-Max"],
        submit_path: "/api/llm/media/v2/video_generation",
        query_path: "/api/llm/media/v2/query/video_generation/{task_id}",
      },
    },
  });
  assert.equal(prefixedPaths?.video?.h3?.submitPath, "/v2/video_generation");
  assert.equal(prefixedPaths?.video?.h3?.queryPath, "/v2/query/video_generation/{task_id}");
});
