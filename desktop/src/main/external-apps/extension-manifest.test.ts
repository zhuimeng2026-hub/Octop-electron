import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isAllowedTransportUrl,
  MANIFEST_FILE_NAME,
  parseExtensionManifest,
  resolveHeaderPlaceholders,
} from "./extension-manifest";

const STDIO = {
  schemaVersion: 1,
  id: "my-tool",
  name: { zh: "我的工具", en: "My Tool" },
  description: { zh: "干什么用的", en: "What it does" },
  version: "1.2.0",
  icon: "my-tool",
  kind: "mcp",
  transport: { type: "stdio", command: ".venv/Scripts/python.exe", args: ["scripts/mcp_server.py"] },
  workingDirectory: ".",
  capabilities: { tools: true, resources: false, prompts: false },
};

test("manifest file name is the agreed one", () => {
  assert.equal(MANIFEST_FILE_NAME, "octop-extension.json");
});

test("a legal stdio manifest parses successfully", () => {
  const result = parseExtensionManifest(STDIO);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.manifest.id, "my-tool");
  assert.equal(result.manifest.kind, "mcp");
  assert.equal(result.manifest.transport.type, "stdio");
  assert.equal(result.manifest.workingDirectory, ".");
  assert.equal(result.manifest.capabilities.tools, true);
  assert.equal(result.manifest.capabilities.resources, false);
  assert.equal(result.manifest.description?.en, "What it does");
});

test("optional fields fall back to safe defaults", () => {
  const result = parseExtensionManifest({
    schemaVersion: 1,
    id: "minimal",
    name: { en: "Minimal" },
    kind: "mcp",
    transport: { type: "stdio", command: "python" },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.manifest.transport, { type: "stdio", command: "python", args: [] });
  assert.equal(result.manifest.workingDirectory, ".");
  assert.deepEqual(result.manifest.capabilities, { tools: false, resources: false, prompts: false });
});

test("an unknown schemaVersion is rejected, not guessed", () => {
  const result = parseExtensionManifest({ ...STDIO, schemaVersion: 999 });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "MANIFEST_VERSION_UNSUPPORTED");
});

test("an illegal id is rejected", () => {
  for (const id of ["A", "a", "-bad", "has_underscore", "空间"]) {
    const result = parseExtensionManifest({ ...STDIO, id });
    assert.equal(result.ok, false, `id=${id} must be rejected`);
    if (!result.ok) assert.equal(result.code, "MANIFEST_INVALID");
  }
});

test("a non-mcp kind is rejected", () => {
  const result = parseExtensionManifest({ ...STDIO, kind: "cli" });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "MANIFEST_INVALID");
});

test("stdio without command is rejected", () => {
  const result = parseExtensionManifest({
    ...STDIO,
    transport: { type: "stdio", args: [] },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "MANIFEST_INVALID");
});

test("streamable_http without url is rejected", () => {
  const result = parseExtensionManifest({
    ...STDIO,
    transport: { type: "streamable_http" },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "MANIFEST_INVALID");
});

test("a non-https external URL is rejected, loopback http is allowed", () => {
  const external = parseExtensionManifest({
    ...STDIO,
    transport: { type: "streamable_http", url: "http://example.com/mcp" },
  });
  assert.equal(external.ok, false);
  if (!external.ok) assert.equal(external.code, "MCP_HTTP_FORBIDDEN");

  for (const url of ["http://localhost:8000/mcp", "http://127.0.0.1:8000/mcp", "http://[::1]:8000/mcp", "https://example.com/mcp"]) {
    assert.equal(isAllowedTransportUrl(url), true, `${url} must be allowed`);
    const parsed = parseExtensionManifest({
      ...STDIO,
      transport: { type: "streamable_http", url },
    });
    assert.equal(parsed.ok, true, `${url} must parse`);
  }
});

test("an unsupported transport type is rejected", () => {
  const result = parseExtensionManifest({
    ...STDIO,
    transport: { type: "websocket", url: "wss://example.com" },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "TRANSPORT_UNSUPPORTED");
});

test("header placeholders are resolved from the environment, not persisted", () => {
  const result = parseExtensionManifest({
    ...STDIO,
    transport: {
      type: "streamable_http",
      url: "https://example.com/mcp",
      headers: { Authorization: "Bearer ${OCTOP_MCP_TOKEN}", "X-Missing": "${NO_SUCH_VAR}" },
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const transport = result.manifest.transport;
  assert.equal(transport.type, "streamable_http");
  if (transport.type !== "streamable_http") return;
  // The stored manifest keeps the placeholder verbatim.
  assert.equal(transport.headers.Authorization, "Bearer ${OCTOP_MCP_TOKEN}");
  const resolved = resolveHeaderPlaceholders(transport.headers, {
    OCTOP_MCP_TOKEN: "secret-from-env",
  });
  assert.equal(resolved.Authorization, "Bearer secret-from-env");
  assert.equal(resolved["X-Missing"], "");
});
