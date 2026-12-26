import assert from "node:assert/strict";
import { test } from "node:test";

import { registerBillingIpc } from "./billing-ipc";
import type { BillingService } from "./service";

const CHANNELS = {
  llmConfigGet: "octop:llm:config:get",
  creditsBalanceGet: "octop:credits:balance:get",
  creditsQuote: "octop:credits:quote",
  llmComplete: "octop:llm:complete",
  creditsCallGet: "octop:credits:call:get",
  creditsUsageList: "octop:credits:usage:list",
  appActivityReport: "octop:app:activity:report",
};

function setup(options: { trusted?: boolean; user?: string | null } = {}) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const called: string[] = [];
  const service = {
    getConfig: async () => { called.push("config"); return { ok: true, config: { model: "m" }, capabilities: ["app_scope_v1", "relay_v1", "credits_v1"], reserveCapable: true }; },
    getBalance: async () => { called.push("balance"); return { ok: true, balance: {}, capabilities: [] }; },
    quote: async (_t: string, request: { messages: unknown }) => { called.push("quote:" + JSON.stringify(request.messages)); return { ok: true, quote: {}, taskId: "t", callId: "c", model: "m" }; },
    complete: async () => { called.push("complete"); return { ok: true, outcome: { kind: "status", taskId: "t", callId: "c", billingStatus: "pending" } }; },
    getCallStatus: async (_t: string, callId: string) => { called.push("status:" + callId); return { ok: true, call: {}, local: null }; },
    listUsage: async () => { called.push("usage"); return { ok: true, items: [], nextCursor: null }; },
    reportActivity: async (_t: string, event: { eventId: string }) => { called.push("activity:" + event.eventId); return { ok: true, accepted: true }; },
  } as unknown as BillingService;
  registerBillingIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    {
      service,
      channels: CHANNELS,
      isTrustedSender: () => options.trusted !== false,
      verifyUser: async () => (options.user === undefined ? "user-1" : options.user),
    },
  );
  return { handlers, called };
}

test("all seven billing channels are registered", () => {
  const { handlers } = setup();
  assert.deepEqual([...handlers.keys()].sort(), Object.values(CHANNELS).sort());
});

test("an untrusted sender, missing token or unverified user is refused without calling the service", async () => {
  const untrusted = setup({ trusted: false });
  const handler = untrusted.handlers.get(CHANNELS.llmConfigGet)!;
  const a = (await handler({}, "jwt-1")) as { ok: boolean; code: string };
  assert.equal(a.ok, false);
  assert.equal(a.code, "UNTRUSTED_SENDER");
  assert.equal(untrusted.called.length, 0);

  const missing = setup();
  const b = (await missing.handlers.get(CHANNELS.llmConfigGet)!({}, "")) as { ok: boolean; code: string };
  assert.equal(b.ok, false);
  assert.equal(b.code, "AUTH_REQUIRED");

  const unverified = setup({ user: null });
  const c = (await unverified.handlers.get(CHANNELS.creditsBalanceGet)!({}, "jwt-1")) as { ok: boolean; code: string };
  assert.equal(c.ok, false);
  assert.equal(c.code, "AUTH_REQUIRED");
  assert.equal(unverified.called.length, 0);
});

test("payload validation rejects malformed requests before reaching the service", async () => {
  const { handlers, called } = setup();
  const quote = handlers.get(CHANNELS.creditsQuote)!;
  const bad = (await quote({}, "jwt-1", { messages: [] })) as { ok: boolean; code: string };
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "INVALID_REQUEST");
  const missing = (await quote({}, "jwt-1", {})) as { ok: boolean; code: string };
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "INVALID_REQUEST");
  assert.equal(called.length, 0);

  const complete = handlers.get(CHANNELS.llmComplete)!;
  const noMessages = (await complete({}, "jwt-1", { taskId: "t", callId: "c" })) as { ok: boolean; code: string };
  assert.equal(noMessages.ok, false);
  assert.equal(noMessages.code, "INVALID_REQUEST");

  const activity = handlers.get(CHANNELS.appActivityReport)!;
  const leaky = (await activity({}, "jwt-1", { eventId: "event-12345678", eventType: "app_open", prompt: "secret" })) as { ok: boolean; code?: string };
  // Extra fields are ignored; the event itself is valid and normalized.
  assert.equal(leaky.ok, true);
  assert.equal(called.some((entry) => entry.includes("secret")), false);
});

test("valid requests forward the JWT and cleaned payloads", async () => {
  const { handlers, called } = setup();
  const quote = handlers.get(CHANNELS.creditsQuote)!;
  const ok = (await quote({}, "jwt-1", { messages: [{ role: "user", content: "hi" }], taskId: "task-1" })) as { ok: boolean };
  assert.equal(ok.ok, true);
  assert.ok(called.some((entry) => entry.startsWith("quote:")));

  const complete = handlers.get(CHANNELS.llmComplete)!;
  const done = (await complete({}, "jwt-1", {
    taskId: "t",
    callId: "c",
    messages: [{ role: "user", content: "hi" }],
    budget: { quoteId: "q", pricingVersion: 1, ackQuota: 5 },
  })) as { ok: boolean };
  assert.equal(done.ok, true);
  assert.ok(called.includes("complete"));

  const status = handlers.get(CHANNELS.creditsCallGet)!;
  const s = (await status({}, "jwt-1", "call-1")) as { ok: boolean };
  assert.equal(s.ok, true);
  assert.ok(called.includes("status:call-1"));
});
