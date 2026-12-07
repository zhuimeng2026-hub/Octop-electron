import assert from "node:assert/strict";
import { test } from "node:test";

import { BackendTransport, backendWarmUrl, type BackendRequestInit } from "./backend-transport";

/**
 * The backend transport decides whether an API request rides the system
 * proxy. That choice is the difference between a 50 ms request and a 2 s one
 * on a machine whose proxy is ON, so the fallback rules are pinned here:
 *
 * - the direct path is tried first and a warm-up probe picks it;
 * - a network-level failure on the direct path falls back to the system
 *   proxy instead of surfacing an error to the Dashboard;
 * - a failure on the system-proxy path re-tries the direct one, so a network
 *   that changed (proxy switched off) is picked up without a restart.
 */

function okResponse(): Response {
  return new Response("{}", { status: 200 });
}

interface Recorder {
  calls: string[];
  transport: BackendTransport;
}

function build(
  direct: (url: string, init: BackendRequestInit) => Promise<Response>,
  system: (url: string, init: BackendRequestInit) => Promise<Response>,
  logs: string[] = [],
): Recorder {
  const calls: string[] = [];
  const transport = new BackendTransport({
    directFetch: (url, init) => {
      calls.push(`direct:${url}`);
      return direct(url, init);
    },
    systemFetch: (url, init) => {
      calls.push(`system:${url}`);
      return system(url, init);
    },
    log: (line) => logs.push(line),
  });
  return { calls, transport };
}

const GET: BackendRequestInit = { method: "GET", headers: {} };

test("warm url points at the public setup endpoint of the backend", () => {
  assert.equal(
    backendWarmUrl("https://ocbot.aixifs.com/videogen"),
    "https://ocbot.aixifs.com/videogen/api/setup/status",
  );
  assert.equal(
    backendWarmUrl("https://ocbot.aixifs.com/videogen/"),
    "https://ocbot.aixifs.com/videogen/api/setup/status",
  );
});

test("a successful probe selects the direct path", async () => {
  const { transport, calls } = build(
    async () => okResponse(),
    async () => okResponse(),
  );
  await transport.warm("https://backend.example/v");
  assert.equal(transport.currentRoute, "direct");
  assert.deepEqual(calls, ["direct:https://backend.example/v/api/setup/status"]);
});

test("a failing probe selects the system proxy without throwing", async () => {
  const { transport, calls } = build(
    async () => {
      throw new Error("connect ECONNREFUSED");
    },
    async () => okResponse(),
  );
  await transport.warm("https://backend.example/v");
  assert.equal(transport.currentRoute, "system-proxy");
  assert.equal(calls.length, 1);
});

test("an HTTP error status still counts as a working path", async () => {
  const { transport } = build(
    async () => new Response("nope", { status: 503 }),
    async () => okResponse(),
  );
  await transport.warm("https://backend.example/v");
  assert.equal(transport.currentRoute, "direct");
});

test("a request goes out on the direct path after a successful probe", async () => {
  const { transport, calls } = build(
    async () => okResponse(),
    async () => okResponse(),
  );
  await transport.warm("https://backend.example/v");
  await transport.fetch("https://backend.example/v/api/auth/me", GET);
  assert.deepEqual(calls, [
    "direct:https://backend.example/v/api/setup/status",
    "direct:https://backend.example/v/api/auth/me",
  ]);
});

test("a direct failure falls back to the system proxy and sticks to it", async () => {
  let directCalls = 0;
  const { transport, calls } = build(
    async () => {
      directCalls += 1;
      throw new Error("ERR_NAME_NOT_RESOLVED");
    },
    async () => okResponse(),
  );
  await transport.fetch("https://backend.example/v/api/auth/me", GET);
  assert.equal(transport.currentRoute, "system-proxy");
  await transport.fetch("https://backend.example/v/api/auth/me", GET);
  assert.deepEqual(calls, [
    "direct:https://backend.example/v/api/auth/me",
    "system:https://backend.example/v/api/auth/me",
    "system:https://backend.example/v/api/auth/me",
  ]);
  assert.equal(directCalls, 1);
});

test("a system-proxy failure re-tries the direct path", async () => {
  let directHealthy = false;
  const { transport, calls } = build(
    async () => {
      if (!directHealthy) throw new Error("direct down");
      return okResponse();
    },
    async () => {
      throw new Error("ERR_PROXY_CONNECTION_FAILED");
    },
  );
  // The probe fails, so the transport lands on the system proxy.
  await transport.warm("https://backend.example/v");
  assert.equal(transport.currentRoute, "system-proxy");

  // The proxy breaks too, but the direct path works again — the transport
  // must notice instead of staying stuck on the broken route.
  directHealthy = true;
  const res = await transport.fetch("https://backend.example/v/api/a", GET);
  assert.equal(res.status, 200);
  assert.equal(transport.currentRoute, "direct");
  assert.deepEqual(calls, [
    "direct:https://backend.example/v/api/setup/status",
    "system:https://backend.example/v/api/a",
    "direct:https://backend.example/v/api/a",
  ]);
});

test("both paths failing after a system-proxy probe surfaces the proxy error", async () => {
  const { transport } = build(
    async () => {
      throw new Error("direct down");
    },
    async () => {
      throw new Error("proxy down");
    },
  );
  await transport.warm("https://backend.example/v");
  assert.equal(transport.currentRoute, "system-proxy");
  await assert.rejects(
    () => transport.fetch("https://backend.example/v/api/a", GET),
    /proxy down/,
  );
  assert.equal(transport.currentRoute, "unknown");
});

test("both paths failing surfaces the original error", async () => {
  const { transport } = build(
    async () => {
      throw new Error("direct down");
    },
    async () => {
      throw new Error("proxy down");
    },
  );
  await assert.rejects(
    () => transport.fetch("https://backend.example/v/api/a", GET),
    /direct down/,
  );
  assert.equal(transport.currentRoute, "unknown");
});
