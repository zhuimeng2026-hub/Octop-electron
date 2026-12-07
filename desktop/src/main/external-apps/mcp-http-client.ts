import type {
  ExternalAppErrorCode,
  ExternalAppInvokeResult,
  ExternalAppTool,
} from "../../shared/ipc-contract";
import {
  type JsonRpcResponse,
  initializeParams,
  normalizeToolResult,
  parseToolList,
} from "./mcp-client";
import {
  isAllowedTransportUrl,
  resolveHeaderPlaceholders,
} from "./extension-manifest";

/**
 * MCP `streamable_http` transport.
 *
 * POST JSON-RPC to the configured URL. The response is either a JSON object
 * or a Server-Sent Events stream; both are accepted. A `Mcp-Session-Id`
 * header, when present, is echoed on every following request.
 *
 * There is no retry: a tool call may have side effects, so replaying it after
 * a transport error could run it twice.
 */

const HANDSHAKE_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 180_000;

export interface HttpTransportConfig {
  url: string;
  headers: Record<string, string>;
}

export interface HttpMcpError {
  code: ExternalAppErrorCode;
  message: string;
}

/** A connection to one remote MCP server. Call {@link initialize} before use. */
export class McpHttpClient {
  private sessionId = "";
  private nextId = 1;
  private initialized = false;

  private readonly config: HttpTransportConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: HttpTransportConfig,
    env: NodeJS.ProcessEnv = process.env,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.config = config;
    this.env = env;
    this.fetchImpl = fetchImpl;
  }

  /** Complete the MCP lifecycle and report the server's protocol version. */
  async initialize(): Promise<
    { ok: true; protocolVersion: string } | { ok: false; error: HttpMcpError }
  > {
    if (!isAllowedTransportUrl(this.config.url)) {
      return {
        ok: false,
        error: {
          code: "MCP_HTTP_FORBIDDEN",
          message: `不安全的 MCP 地址：${this.config.url}（只允许 https 或本机 http）`,
        },
      };
    }
    const response = await this.request("initialize", initializeParams(), HANDSHAKE_TIMEOUT_MS);
    if (!response.ok) return response;
    const envelope = response.response;
    if (envelope.error) {
      return {
        ok: false,
        error: {
          code: "MCP_HANDSHAKE_FAILED",
          message: envelope.error.message ?? "MCP 握手失败",
        },
      };
    }
    this.initialized = true;
    const result = envelope.result as { protocolVersion?: unknown } | undefined;
    return {
      ok: true,
      protocolVersion:
        typeof result?.protocolVersion === "string" ? result.protocolVersion : "",
    };
  }

  /** List the tools the remote server exposes. */
  async listTools(): Promise<ExternalAppTool[]> {
    const response = await this.request("tools/list", {}, HANDSHAKE_TIMEOUT_MS);
    if (!response.ok) throw new Error(response.error.message);
    if (response.response.error) {
      throw new Error(response.response.error.message ?? "无法获取工具列表");
    }
    return parseToolList(response.response.result);
  }

  /** Call one tool; no automatic retry, by design. */
  async callTool(
    tool: string,
    args: Record<string, unknown>,
    timeoutMs: number = CALL_TIMEOUT_MS,
  ): Promise<ExternalAppInvokeResult> {
    let response: Awaited<ReturnType<McpHttpClient["request"]>>;
    try {
      response = await this.request(
        "tools/call",
        { name: tool, arguments: args },
        timeoutMs,
      );
    } catch (error) {
      return {
        ok: false,
        code: "MCP_HTTP_FAILED",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (!response.ok) {
      return { ok: false, code: response.error.code, message: response.error.message };
    }
    return normalizeToolResult(response.response);
  }

  /** Send the initialized notification after a successful handshake. */
  notifyInitialized(): Promise<void> {
    if (!this.initialized) return Promise.resolve();
    return this.post(
      { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
      HANDSHAKE_TIMEOUT_MS,
    ).then(() => undefined);
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<{ ok: true; response: JsonRpcResponse } | { ok: false; error: HttpMcpError }> {
    const id = this.nextId++;
    try {
      const response = await this.post(
        { jsonrpc: "2.0", id, method, params },
        timeoutMs,
      );
      return { ok: true, response };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "MCP_HTTP_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  /** One POST with the agreed Accept header and session id propagation. */
  private async post(payload: unknown, timeoutMs: number): Promise<JsonRpcResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...resolveHeaderPlaceholders(this.config.headers, this.env),
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    let httpResponse: Response;
    try {
      httpResponse = await this.fetchImpl(this.config.url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("MCP 远程调用超时");
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }

    const echoed = httpResponse.headers.get("mcp-session-id");
    if (echoed) this.sessionId = echoed;

    if (!httpResponse.ok) {
      const body = (await httpResponse.text().catch(() => "")).slice(0, 500);
      throw new Error(
        `MCP 远程传输失败（HTTP ${httpResponse.status}）：${body || httpResponse.statusText}`,
      );
    }

    const contentType = httpResponse.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      return parseSseResponse(await httpResponse.text());
    }
    const raw = (await httpResponse.text()).trim();
    if (!raw) return {};
    try {
      return JSON.parse(raw) as JsonRpcResponse;
    } catch {
      throw new Error("MCP 远程响应不是合法 JSON");
    }
  }
}

/**
 * Read a JSON-RPC response from an SSE stream.
 *
 * MCP servers emit `data: {...}` lines; the response for a request is the
 * first event whose payload carries the matching id. We return the first
 * parsable JSON-RPC envelope.
 */
export function parseSseResponse(text: string): JsonRpcResponse {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const value = line.slice(5).trim();
    if (!value || value === "[DONE]") continue;
    try {
      const parsed = JSON.parse(value) as JsonRpcResponse;
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // A keep-alive comment or partial event; keep looking.
    }
  }
  return {};
}
