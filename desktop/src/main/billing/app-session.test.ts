import assert from "node:assert/strict";
import { test } from "node:test";

import { AppSessionManager, canUsePaidCalls, hasCapabilities } from "./app-session";

const BASE = "https://octop.example/videogen";

function ticketResponse(capabilities: string[], token = "ticket-1", appId = "octop_electron"): Response {
  return new Response(
    JSON.stringify({ app_id: appId, app_token: token, expires_in: 600, capabilities }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

test("getTicket is single-flight and sends the contract fields", async () => {
  let calls = 0;
  const seen: Array<Record<string, unknown>> = [];
  const manager = new AppSessionManager({
    baseUrl: () => BASE,
    clientVersion: () => "1.2.3",
    installationId: async () => "install-abc",
    fetchImpl: async (url, init) => {
      calls += 1;
      seen.push({
        url: String(url),
        auth: new Headers(init?.headers).get("Authorization"),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return ticketResponse(["app_scope_v1", "relay_v1", "credits_v1"]);
    },
  });
  const [a, b] = await Promise.all([manager.getTicket("jwt-1"), manager.getTicket("jwt-1")]);
  assert.equal(calls, 1);
  assert.equal(a.ticket, "ticket-1");
  assert.equal(b.ticket, "ticket-1");
  assert.equal(seen[0]?.url, BASE + "/api/auth/app-session");
  assert.equal(seen[0]?.auth, "Bearer jwt-1");
  const body = seen[0]?.body as Record<string, unknown>;
  assert.equal(body.app_id, "octop_electron");
  assert.equal(body.contract_version, "OCTOP-APP-1");
  assert.equal(body.client_version, "1.2.3");
  assert.equal(body.installation_id, "install-abc");
  assert.equal(hasCapabilities(a), true);
  assert.equal(canUsePaidCalls(a), false);
});

test("reserve capability enables paid calls and missing capabilities fail closed", () => {
  const ticket = { appId: "octop_electron", ticket: "t", capabilities: ["app_scope_v1", "relay_v1", "credits_v1", "reserve_v1"], expiresAt: Date.now() + 60_000 };
  assert.equal(canUsePaidCalls(ticket), true);
  assert.equal(hasCapabilities({ ...ticket, capabilities: ["app_scope_v1"] }), false);
  assert.equal(hasCapabilities({ ...ticket, capabilities: ["app_scope_v1", "relay_v1", "credits_v1", "unknown_future"] }), true);
});

test("forceRefresh requests a new ticket and account switch drops the old one", async () => {
  let calls = 0;
  const manager = new AppSessionManager({
    baseUrl: () => BASE,
    clientVersion: () => "1.2.3",
    installationId: async () => "install-abc",
    fetchImpl: async (_url, init) => {
      calls += 1;
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      return ticketResponse(["app_scope_v1", "relay_v1", "credits_v1", "reserve_v1"], calls + "-" + auth.slice(-1));
    },
  });
  const first = await manager.getTicket("jwt-a");
  const cached = await manager.getTicket("jwt-a");
  assert.equal(cached.ticket, first.ticket);
  assert.equal(calls, 1);
  const refreshed = await manager.getTicket("jwt-a", { forceRefresh: true });
  assert.equal(calls, 2);
  assert.notEqual(refreshed.ticket, first.ticket);
  const epochBefore = manager.currentEpoch();
  const secondUser = await manager.getTicket("jwt-b");
  assert.equal(calls, 3);
  assert.equal(secondUser.ticket.endsWith("b"), true);
  assert.ok(manager.currentEpoch() > epochBefore);
  assert.equal(manager.hasFreshTicket("jwt-a"), false);
});

test("a response for another app is rejected", async () => {
  const manager = new AppSessionManager({
    baseUrl: () => BASE,
    clientVersion: () => "1.2.3",
    installationId: async () => "install-abc",
    fetchImpl: async () => ticketResponse(["app_scope_v1", "relay_v1", "credits_v1"], "t", "other_app"),
  });
  await assert.rejects(() => manager.getTicket("jwt-1"), /./);
});
