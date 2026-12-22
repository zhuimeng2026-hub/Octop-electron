import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type {
  ExternalAppConfig,
  ExternalAppErrorCode,
  ExternalAppInvokeResult,
  ExternalAppTool,
} from "../../shared/ipc-contract";
import { spawnExternal } from "./spawn";
import { buildChildEnv } from "../billing/child-env";
import { resolveCommand, resolveCwd } from "./validate";

/**
 * A very small MCP client over stdio.
 *
 * The wire format is newline-delimited JSON-RPC 2.0 — one JSON object per
 * line. That is all the shell needs: `initialize`, `tools/list` and
 * `tools/call`. The client is deliberately minimal instead of pulling in an
 * SDK, because the shell must not depend on a runtime the user's external
 * application may or may not have.
 */

/** Protocol revision the shell asks for. Kept at a widely supported one. */
export const CLIENT_PROTOCOL_VERSION = "2025-06-18";
export const CLIENT_NAME = "octop-desktop";
export const CLIENT_VERSION = "1";

/** How long the handshake may take before the server is considered dead. */
const HANDSHAKE_TIMEOUT_MS = 20_000;
/** How long a single tool call may run. */
const CALL_TIMEOUT_MS = 180_000;
/**
 * How long a call that renders media may run.
 *
 * A production tool spends minutes in ffmpeg and in the provider SDKs, so it
 * needs a bigger budget than the default one.
 */
export const LONG_CALL_TIMEOUT_MS = 3_600_000;

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface McpCallOutcome {
  ok: boolean;
  code: ExternalAppErrorCode | "";
  message: string;
  data?: unknown;
}

/**
 * A live MCP session over a child process' stdio.
 *
 * The process is started lazily by {@link McpClient.connect} and killed by
 * {@link close}. Every exchange is request/response over a shared pipe pair,
 * matched by the JSON-RPC id.
 */
export class McpSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: JsonRpcResponse) => void; reject: (error: Error) => void }
  >();
  private closed = false;
  /** stderr tail, kept for error reporting. */
  private stderrTail = "";

  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4000);
    });
    this.child.on("exit", (code) => this.onExit(code));
    this.child.on("error", (error) => this.failAll(error));
  }

  /** Send a request and wait for the matching response. */
  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<JsonRpcResponse> {
    if (this.closed) {
      return Promise.reject(new Error("MCP_SESSION_CLOSED"));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("MCP_TIMEOUT"));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.child.stdin.write(`${payload}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Notify the server without waiting for a response. */
  notify(method: string, params: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`,
      );
    } catch {
      // A failed notification must not break the caller's flow.
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) this.dispatch(line);
      index = this.buffer.indexOf("\n");
    }
  }

  private dispatch(line: string): void {
    let message: JsonRpcResponse;
    try {
      message = JSON.parse(line) as JsonRpcResponse;
    } catch {
      // Servers sometimes print banners on stdout; ignore unparsable lines.
      return;
    }
    if (typeof message.id !== "number") return;
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    waiter.resolve(message);
  }

  private onExit(code: number | null): void {
    this.closed = true;
    this.failAll(
      new Error(
        this.stderrTail.trim()
          ? `MCP server exited (${code ?? "?"}): ${this.stderrTail.trim().slice(-500)}`
          : `MCP server exited (${code ?? "?"})`,
      ),
    );
  }

  private failAll(error: Error): void {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      waiter.reject(error);
    }
    this.pending.clear();
  }

  /** Terminate the server process. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.stdin.end();
    } catch {
      // The pipe may already be gone.
    }
    try {
      this.child.kill();
    } catch {
      // The process may already have exited.
    }
    this.pending.clear();
  }

  /**
   * True while the session can still serve calls.
   *
   * A reused session has to be checked before use: the server process may
   * have exited on its own, and a call on a dead session would hang until
   * the timeout instead of failing fast.
   */
  get alive(): boolean {
    return !this.closed && this.child.exitCode === null && !this.child.killed;
  }
}

/**
 * Start an MCP server and complete the handshake.
 *
 * Returns the live session, or a failure carrying the reason. The caller owns
 * the session and must close it.
 */
export async function startMcpSession(
  entry: ExternalAppConfig,
  envOverrides?: Record<string, string>,
  launch?: { command?: string; cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<{ session: McpSession } | { error: McpSessionError }> {
  const command = launch?.command ?? resolveCommand(entry);
  const cwd = launch?.cwd ?? resolveCwd(entry);
  // The overrides carry the server's model configuration into the tool, so
  // the tool does not need a copy of it on disk.
  const env = launch?.env ?? buildChildEnv(process.env, envOverrides);
  const child = spawnExternal(command, entry.args, { cwd, env });

  const session = new McpSession(child);

  try {
    const response = await session.request(
      "initialize",
      {
        protocolVersion: CLIENT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
      },
      HANDSHAKE_TIMEOUT_MS,
    );
    if (response.error) {
      session.close();
      return {
        error: new McpSessionError(
          "MCP_HANDSHAKE_FAILED",
          response.error.message ?? "MCP 握手失败",
        ),
      };
    }
    // The MCP lifecycle expects the initialized notification before requests.
    session.notify("notifications/initialized", {});
    return { session };
  } catch (error) {
    session.close();
    const message = error instanceof Error ? error.message : String(error);
    return {
      error: new McpSessionError(
        message === "MCP_TIMEOUT" ? "MCP_TIMEOUT" : "MCP_HANDSHAKE_FAILED",
        message === "MCP_TIMEOUT" ? "MCP 握手超时" : `MCP 握手失败：${message}`,
      ),
    };
  }
}

/** A failure with a code the shell and the sidebar both understand. */
export class McpSessionError extends Error {
  readonly code: ExternalAppErrorCode;

  constructor(code: ExternalAppErrorCode, message: string) {
    super(message);
    this.name = "McpSessionError";
    this.code = code;
  }
}

/** List the tools an MCP server exposes. */
export async function listMcpTools(
  session: McpSession,
): Promise<ExternalAppTool[]> {
  const response = await session.request(
    "tools/list",
    {},
    HANDSHAKE_TIMEOUT_MS,
  );
  if (response.error) {
    throw new McpSessionError(
      "MCP_TOOL_FAILED",
      response.error.message ?? "无法获取工具列表",
    );
  }
  const result = response.result as { tools?: unknown } | undefined;
  const tools = Array.isArray(result?.tools) ? result.tools : [];
  const mapped: ExternalAppTool[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;
    const raw = tool as Record<string, unknown>;
    const name = typeof raw.name === "string" ? raw.name : "";
    if (!name) continue;
    const schema = raw.inputSchema;
    mapped.push({
      name,
      description: typeof raw.description === "string" ? raw.description : null,
      inputSchema:
        schema && typeof schema === "object"
          ? (schema as Record<string, unknown>)
          : null,
    });
  }
  return mapped;
}

/**
 * The business-level failure an MCP tool reported inside a successful call.
 *
 * An MCP server may answer a tool call with `isError: false` and still report
 * that the work itself failed — the studio wraps every tool result in an
 * envelope like `{"ok": false, "error": "..."}`. That envelope is the tool's
 * own verdict, so the shell has to read it: treating the transport success as
 * a success makes the UI announce a finished render that never happened.
 */
export interface McpToolOutcome {
  /** Whether the tool reported success. */
  ok: boolean;
  /** The tool's own error message, when it reported one. */
  message?: string;
  /** The tool's own error code, when it reported one. */
  code?: string;
}

/**
 * Read the business-level verdict out of a tool result.
 *
 * Both shapes are accepted: the envelope as an object (`structuredContent`
 * or a JSON object inside the text content) and the flat form some servers
 * use (`{"ok": false, "error": "..."}`). A result without an `ok` field says
 * nothing about the work, so it counts as a success — the transport already
 * told us the call itself went through.
 */
export function readToolOutcome(payload: unknown): McpToolOutcome {
  if (!payload || typeof payload !== "object") return { ok: true };
  const raw = payload as Record<string, unknown>;
  if (typeof raw.ok !== "boolean") return { ok: true };
  const ok = raw.ok;
  if (ok) return { ok: true };
  const error = raw.error;
  if (error && typeof error === "object") {
    const detail = error as Record<string, unknown>;
    return {
      ok: false,
      message: typeof detail.message === "string" ? detail.message : undefined,
      code: typeof detail.code === "string" ? detail.code : undefined,
    };
  }
  const issues = raw.issues;
  if (Array.isArray(issues)) {
    for (const issue of issues) {
      if (issue && typeof issue === "object") {
        const detail = issue as Record<string, unknown>;
        if (typeof detail.message === "string" && detail.message.trim()) {
          return {
            ok: false,
            message: detail.message,
            code: typeof detail.code === "string" ? detail.code : undefined,
          };
        }
      }
    }
  }
  return {
    ok: false,
    message: typeof error === "string" ? error : undefined,
    code: typeof raw.code === "string" ? raw.code : undefined,
  };
}

/**
 * Parse the text blocks of a tool result as JSON.
 *
 * The studio puts its envelope in the text content and repeats it in
 * `structuredContent`, but a server that only fills the text blocks must
 * still be understood — so both are tried.
 */
function parseToolPayload(
  structured: unknown,
  text: string,
): Record<string, unknown> | null {
  if (structured && typeof structured === "object") {
    return structured as Record<string, unknown>;
  }
  if (!text.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Call one tool and normalize its result. */
export async function callMcpTool(
  session: McpSession,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs: number = CALL_TIMEOUT_MS,
): Promise<ExternalAppInvokeResult> {
  try {
    const response = await session.request(
      "tools/call",
      { name: tool, arguments: args },
      timeoutMs,
    );
    if (response.error) {
      return {
        ok: false,
        code: "MCP_TOOL_FAILED",
        message: response.error.message ?? "工具调用失败",
        stderr: safeStringify(response.error.data),
      };
    }
    const result = response.result as
      | { isError?: boolean; content?: unknown; structuredContent?: unknown }
      | undefined;
    const isError = result?.isError === true;
    const text = extractText(result?.content);
    const payload = parseToolPayload(result?.structuredContent, text);
    // A tool that reports `ok: false` inside its own envelope failed, even
    // though the transport call itself succeeded. Reporting that as a success
    // is what made a failed re-render look like a finished one.
    const outcome = readToolOutcome(payload);
    const failed = isError || !outcome.ok;
    const detail = outcome.message?.trim() || "";
    return {
      ok: !failed,
      code: failed ? "MCP_TOOL_FAILED" : "",
      message: failed
        ? detail || text || "工具返回错误"
        : "调用成功",
      stdout: text,
      data: result?.structuredContent ?? result,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      code: message === "MCP_TIMEOUT" ? "MCP_TIMEOUT" : "MCP_TOOL_FAILED",
      message:
        message === "MCP_TIMEOUT" ? "工具调用超时" : `工具调用失败：${message}`,
    };
  }
}

/** Flatten MCP content blocks into readable text. */
function extractText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const raw = block as Record<string, unknown>;
    if (typeof raw.text === "string") {
      parts.push(raw.text);
      continue;
    }
    if (raw.type === "image" && typeof raw.mimeType === "string") {
      parts.push(`[image ${raw.mimeType}]`);
    }
  }
  return parts.join("\n");
}

function safeStringify(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}


/** JSON-RPC params for the `initialize` request, shared by stdio and http. */
export function initializeParams(): Record<string, unknown> {
  return {
    protocolVersion: CLIENT_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
  };
}

/** Map a `tools/list` result into the shared tool shape. */
export function parseToolList(result: unknown): ExternalAppTool[] {
  const payload = result as { tools?: unknown } | undefined;
  const tools = Array.isArray(payload?.tools) ? payload.tools : [];
  const mapped: ExternalAppTool[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;
    const raw = tool as Record<string, unknown>;
    const name = typeof raw.name === "string" ? raw.name : "";
    if (!name) continue;
    const schema = raw.inputSchema;
    mapped.push({
      name,
      description: typeof raw.description === "string" ? raw.description : null,
      inputSchema:
        schema && typeof schema === "object"
          ? (schema as Record<string, unknown>)
          : null,
    });
  }
  return mapped;
}

/** Normalize a `tools/call` result (shared by stdio and http). */
export function normalizeToolResult(
  response: JsonRpcResponse,
): ExternalAppInvokeResult {
  if (response.error) {
    return {
      ok: false,
      code: "MCP_TOOL_FAILED",
      message: response.error.message ?? "工具调用失败",
      stderr: safeStringify(response.error.data),
    };
  }
  const result = response.result as
    | { isError?: boolean; content?: unknown; structuredContent?: unknown }
    | undefined;
  const isError = result?.isError === true;
  const text = extractText(result?.content);
  const payload = parseToolPayload(result?.structuredContent, text);
  const outcome = readToolOutcome(payload);
  const failed = isError || !outcome.ok;
  const detail = outcome.message?.trim() || "";
  return {
    ok: !failed,
    code: failed ? "MCP_TOOL_FAILED" : "",
    message: failed ? detail || text || "工具返回错误" : "调用成功",
    stdout: text,
    data: result?.structuredContent ?? result,
  };
}
