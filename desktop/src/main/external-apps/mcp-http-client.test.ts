import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";

import { McpHttpClient, parseSseResponse } from "./mcp-http-client";

interface CallLog {
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

let server: Server;
let port: number;
const calls: CallLog[] = [];
let sseMode = false;

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      calls.push({ headers: req.headers, body: parsed });
      const method = parsed.method;
      res.setHeader("Mcp-Session-Id", "session-abc");
      if (sseMode) {
        res.setHeader("Content-Type", "text/event-stream");
        res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: resultFor(method) })}\n\n`);
        res.end();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: resultFor(method) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
});

function resultFor(method: unknown): unknown {
  if (method === "initialize") return { protocolVersion: "2025-06-18", capabilities: {} };
  if (method === "tools/list") {
    return { tools: [{ name: "alpha", inputSchema: {} }, { name: "beta", inputSchema: {} }] };
  }
  if (method === "tools/call") return { isError: false, content: [{ type: "text", text: "ok" }] };
  return {};
}

function client(): McpHttpClient {
  return new McpHttpClient({
    url: `http://127.0.0.1:${port}/mcp`,
    headers: { Authorization: "Bearer ${OCTOP_MCP_TOKEN}" },
  }, { OCTOP_MCP_TOKEN: "env-token" });
}

test("initialize, tools/list and tools/call all work over streamable_http", async () => {
  calls.length = 0;
  sseMode = false;
  const http = client();
  const init = await http.initialize();
  assert.equal(init.ok, true);
  if (init.ok) assert.equal(init.protocolVersion, "2025-06-18");
  await http.notifyInitialized();
  const tools = await http.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["alpha", "beta"]);
  const result = await http.callTool("alpha", { x: 1 });
  assert.equal(result.ok, true);

  // The right Accept header on every call, and runtime placeholder resolution.
  assert.ok(calls.length >= 3);
  for (const call of calls) {
    assert.equal(call.headers.accept, "application/json, text/event-stream");
    assert.equal(call.headers.authorization, "Bearer env-token");
    assert.equal(call.body.method !== undefined, true);
  }
});

test("Mcp-Session-Id from the first response is echoed on later requests", async () => {
  calls.length = 0;
  const http = client();
  await http.initialize();
  const tools = await http.listTools();
  assert.equal(tools.length, 2);
  // The initialize response carried the header; subsequent requests must echo it.
  assert.equal(calls[0]?.headers["mcp-session-id"], undefined);
  for (const call of calls.slice(1)) {
    assert.equal(call.headers["mcp-session-id"], "session-abc");
  }
});

test("the same flow parses an SSE response", async () => {
  calls.length = 0;
  sseMode = true;
  try {
    const http = client();
    assert.equal((await http.initialize()).ok, true);
    assert.deepEqual((await http.listTools()).map((t) => t.name), ["alpha", "beta"]);
    assert.equal((await http.callTool("beta", {})).ok, true);
  } finally {
    sseMode = false;
  }
});

test("a non-loopback http URL is refused before any request", async () => {
  const http = new McpHttpClient({
    url: "http://example.com/mcp",
    headers: {},
  });
  const outcome = await http.initialize();
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.equal(outcome.error.code, "MCP_HTTP_FORBIDDEN");
});

test("parseSseResponse returns the first JSON-RPC envelope", () => {
  const parsed = parseSseResponse(
    ": keepalive\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"ok\":true}}\n\n",
  );
  assert.deepEqual(parsed, { jsonrpc: "2.0", id: 1, result: { ok: true } });
});
