import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  OCTOP_ERROR_CODES,
  isValidCallId,
  normalizeMaxTokens,
  normalizeMessages,
  type LlmMessage,
  type MediaRelayConfig,
  type TaskBudgetAck,
} from "../../shared/billing-contract";
import { tokenDigest } from "./app-session";
import { safeLogId, type BillingLogger, type BillingService } from "./service";

export type AdaptorPurpose = "capsule" | "rea-video" | "custom";

export interface LoopbackAdaptorRequest {
  /** User JWT of the account that owns the tool process. */
  token: string;
  /** Model id validated against `GET /api/llm/config`. */
  model: string;
  /** Per-call output cap; also bounded by the config limit on the server. */
  maxTokens?: number | null;
  purpose: AdaptorPurpose;
  /** Task the adaptor belongs to (stable across all its model calls). */
  taskId: string;
  /** Explicit user-confirmed cumulative credit ceiling for this task (V-R2). */
  budget: TaskBudgetAck;
  /** App-visible media models fetched from the server (never credentials). */
  media?: MediaRelayConfig | null;
  /** Hard cap on requests this adaptor will accept. */
  maxRequests?: number;
  idleTimeoutMs?: number;
}

export interface LoopbackAdaptor {
  id: string;
  baseUrl: string;
  /** Task-scoped random ticket; never an upstream credential. */
  token: string;
  env: Record<string, string>;
  requestCount: () => number;
  close: () => Promise<void>;
}

interface AdaptorEntry {
  id: string;
  relayToken: string;
  server: Server;
  digest: string;
  jwt: string;
  model: string;
  maxTokens: number | null;
  purpose: AdaptorPurpose;
  taskId: string;
  /** Server-verified opaque owner that confirmed the task budget. */
  userId: string;
  maxRequests: number;
  count: number;
  media: MediaRelayConfig | null;
  closed: boolean;
  timer: NodeJS.Timeout | null;
  idleTimeoutMs: number;
  port: number;
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_REQUESTS = 32;
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_OUTPUT_TOKENS = 4096;
const LOOPBACK_REMOTE = new Set(["127.0.0.1", "::ffff:127.0.0.1", "::1"]);
const MEDIA_POST_PATHS = new Set(["/images/generations", "/videos"]);
const MEDIA_GET_RE = /^\/videos\/[A-Za-z0-9._:-]{1,128}(?:\/content)?$/;
const TASK_ID_PATTERN = "[A-Za-z0-9._:-]{1,128}";

function h3SubmitPath(media: MediaRelayConfig | null): string | null {
  const path = media?.video?.h3?.submitPath ?? "";
  return path.startsWith("/") && !path.includes("?") && !path.includes("//") ? path : null;
}

function h3QueryRe(media: MediaRelayConfig | null): RegExp | null {
  const template = media?.video?.h3?.queryPath ?? "";
  if (!template.startsWith("/") || template.includes("?") || template.includes("//")) return null;
  if (!template.includes("{task_id}")) return null;
  const pattern = template
    .split("{task_id}")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(TASK_ID_PATTERN);
  return new RegExp(`^${pattern}$`);
}

function isMediaPostPath(media: MediaRelayConfig | null, path: string): boolean {
  return MEDIA_POST_PATHS.has(path) || path === h3SubmitPath(media);
}

function isMediaGetPath(media: MediaRelayConfig | null, path: string): boolean {
  if (MEDIA_GET_RE.test(path)) return true;
  const query = h3QueryRe(media);
  return query !== null && query.test(path);
}

function adaptorEnv(
  purpose: AdaptorPurpose,
  baseUrl: string,
  token: string,
  model: string,
  media?: MediaRelayConfig | null,
): Record<string, string> {
  if (purpose === "capsule") {
    const env: Record<string, string> = {
      CREW_BASE_URL: baseUrl,
      CREW_API_KEY: token,
      CREW_MODEL_NAME: model,
    };
    // Media traffic uses the same task ticket, pointed at the server-backed
    // media paths of this loopback adaptor. Models come from the server.
    if (media?.imageEnabled && media.videoEnabled && media.imageModel && media.videoModel) {
      env.MINIMAX_IMAGE_USE_GATEWAY = "1";
      env.MINIMAX_IMAGE_BASE_URL = baseUrl;
      env.MINIMAX_IMAGE_MODEL = media.imageModel;
      env.MINIMAX_API_KEY = token;
      env.NEW_API_BASE = baseUrl;
      env.NEW_API_TOKEN = token;
      env.NEW_API_MINIMAX_VIDEO_MODEL = media.videoModel;
      // Server-issued video parameters only (no local defaults): the selected
      // engine receives the model/path values the server actually sent.
      const video = media.video ?? null;
      if (video?.engine === "gateway-seedance2.0") {
        env.NEW_API_SEEDANCE_VIDEO_MODEL = video.model;
      } else if (video?.engine === "gateway-minimax-h3") {
        env.NEW_API_H3_VIDEO_MODEL = video.model;
        if (video.h3?.allowedModels.length) env.NEW_API_H3_ALLOWED_MODELS = video.h3.allowedModels.join(",");
        if (video.h3?.submitPath) env.NEW_API_H3_SUBMIT_PATH = video.h3.submitPath;
        if (video.h3?.queryPath) env.NEW_API_H3_QUERY_PATH = video.h3.queryPath;
      } else if (video?.engine === "gateway-minimax-hailuo-2.3") {
        env.NEW_API_MINIMAX_VIDEO_MODEL = video.model;
      }
      env.CAPSULE_CINEMA_DEFAULT_IMAGE_ENGINE = "minimax-image-01";
    }
    return env;
  }
  if (purpose === "rea-video") {
    return { REA_VLM_BASE_URL: baseUrl, REA_VLM_API_KEY: token, REA_VLM_MODEL: model };
  }
  return {
    OCTOP_LLM_RELAY_BASE_URL: baseUrl,
    OCTOP_LLM_RELAY_TOKEN: token,
    OCTOP_LLM_RELAY_MODEL: model,
    OCTOP_LLM_RELAY_PURPOSE: purpose,
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendAdaptorError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, type: "octop_billing_error", message } });
}

type BodyRead = { ok: true; value: unknown } | { ok: false; status: number; code: string };

function readJsonBody(req: IncomingMessage): Promise<BodyRead> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (result: BodyRead): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish({ ok: false, status: 413, code: "PAYLOAD_TOO_LARGE" });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => finish({ ok: false, status: 400, code: "INVALID_REQUEST" }));
    req.on("end", () => {
      if (settled) return;
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        finish({ ok: true, value });
      } catch {
        finish({ ok: false, status: 400, code: "INVALID_REQUEST" });
      }
    });
  });
}

function errorStatusForCode(code: string): number {
  switch (code) {
    case OCTOP_ERROR_CODES.creditInsufficient:
    case OCTOP_ERROR_CODES.appQuotaExhausted:
    case OCTOP_ERROR_CODES.taskBudgetExceeded:
      return 402;
    case OCTOP_ERROR_CODES.rateLimited:
      return 429;
    case OCTOP_ERROR_CODES.invalidRequest:
    case OCTOP_ERROR_CODES.configInvalid:
      return 400;
    case OCTOP_ERROR_CODES.authRequired:
    case OCTOP_ERROR_CODES.authFailed:
      return 401;
    case OCTOP_ERROR_CODES.accessDenied:
    case OCTOP_ERROR_CODES.accessExpired:
    case OCTOP_ERROR_CODES.reserveUnsupported:
    case OCTOP_ERROR_CODES.taskBudgetRequired:
      return 403;
    default:
      return 503;
  }
}

/**
 * Task-scoped OpenAI-compatible loopback adaptor.
 *
 * Tools that can only speak the OpenAI chat API receive a 127.0.0.1 URL with
 * a random per-task ticket. Every request is validated against the model from
 * `/api/llm/config`, priced with a quote, completed through the relay, and
 * counted against a hard request limit. The server never exposes an upstream
 * provider key and closes on task end, account change or idle timeout.
 */
export class LoopbackAdaptorManager {
  private readonly service: BillingService;
  private readonly logger: BillingLogger;
  private readonly adaptors = new Map<string, AdaptorEntry>();
  private readonly byOwnerKey = new Map<string, string>();

  constructor(options: { service: BillingService; logger?: BillingLogger }) {
    this.service = options.service;
    this.logger = options.logger ?? { info: () => {}, warn: () => {} };
  }

  /**
   * Reuse the active adaptor for a tool entry when it still matches the account
   * and model, otherwise replace it.
   */
  async openForEntry(ownerKey: string, request: LoopbackAdaptorRequest): Promise<LoopbackAdaptor> {
    const existingId = this.byOwnerKey.get(ownerKey);
    if (existingId) {
      const existing = this.adaptors.get(existingId);
      if (
        existing &&
        !existing.closed &&
        existing.digest === tokenDigest(request.token) &&
        existing.model === request.model &&
        existing.purpose === request.purpose &&
        existing.taskId === request.taskId
      ) {
        // Same task re-confirmed (e.g. a revised ceiling): update the ledger
        // authorization without restarting the tool session. A rejected
        // re-confirmation closes the old adaptor instead of continuing with
        // a stale ceiling.
        const reauthorized = await this.service.authorizeTaskBudget(request.token, request.budget);
        if (!reauthorized.ok) {
          await this.close(existingId);
          throw new Error(`task budget unavailable: ${reauthorized.code}`);
        }
        return this.describe(existing);
      }
      await this.close(existingId);
    }
    const adaptor = await this.open(request);
    this.byOwnerKey.set(ownerKey, adaptor.id);
    return adaptor;
  }

  async closeByOwner(ownerKey: string): Promise<void> {
    const id = this.byOwnerKey.get(ownerKey);
    this.byOwnerKey.delete(ownerKey);
    if (id) await this.close(id);
  }

  /** Close adaptors owned by an account (logout / account switch / JWT rotation). */
  async closeByToken(token: string): Promise<void> {
    const digest = tokenDigest(token);
    const ids = [...this.adaptors.values()].filter((entry) => entry.digest === digest).map((entry) => entry.id);
    await Promise.all(ids.map((id) => this.close(id)));
  }

  async closeAll(): Promise<void> {
    const ids = [...this.adaptors.keys()];
    this.byOwnerKey.clear();
    await Promise.all(ids.map((id) => this.close(id)));
  }

  activeCount(): number {
    return this.adaptors.size;
  }

  async open(request: LoopbackAdaptorRequest): Promise<LoopbackAdaptor> {
    if (typeof request.token !== "string" || !request.token.trim()) throw new Error("token required");
    if (typeof request.model !== "string" || !request.model.trim()) throw new Error("model required");
    if (!isValidCallId(request.taskId)) throw new Error("task id required");
    if (!request.budget || request.budget.confirmed !== true || request.budget.taskId !== request.taskId) {
      throw new Error("task budget confirmation required");
    }
    // V-R2: no paid tool adaptor without an explicit, owner-verified task budget.
    const authorized = await this.service.authorizeTaskBudget(request.token, request.budget);
    if (!authorized.ok) {
      throw new Error(`task budget unavailable: ${authorized.code}`);
    }
    const relayToken = randomBytes(24).toString("hex");
    const entry: AdaptorEntry = {
      id: randomUUID(),
      relayToken,
      server: createServer(),
      digest: tokenDigest(request.token),
      jwt: request.token,
      model: request.model.trim(),
      maxTokens:
        typeof request.maxTokens === "number" && Number.isInteger(request.maxTokens) && request.maxTokens > 0
          ? request.maxTokens
          : null,
      purpose: request.purpose,
      taskId: request.taskId,
      userId: authorized.userId,
      maxRequests:
        typeof request.maxRequests === "number" && Number.isInteger(request.maxRequests) && request.maxRequests > 0
          ? request.maxRequests
          : DEFAULT_MAX_REQUESTS,
      count: 0,
      media:
        request.purpose === "capsule" &&
        request.media?.imageEnabled === true &&
        request.media.videoEnabled === true &&
        request.media.imageModel &&
        request.media.videoModel
          ? request.media
          : null,
      closed: false,
      timer: null,
      idleTimeoutMs:
        typeof request.idleTimeoutMs === "number" && request.idleTimeoutMs > 0
          ? request.idleTimeoutMs
          : DEFAULT_IDLE_TIMEOUT_MS,
      port: 0,
    };
    entry.server = createServer((req, res) => {
      void this.handle(entry, req, res).catch((error: unknown) => {
        const detail =
          error instanceof Error
            ? `${error.name}: ${error.message}`.replace(/\s+/g, " ").slice(0, 200)
            : "unknown";
        this.logger.warn(
          `[billing] adaptor internal error purpose=${entry.purpose} task=${safeLogId(entry.taskId)} error=${detail}`,
        );
        sendAdaptorError(res, 500, "ADAPTOR_INTERNAL", "relay adaptor failed");
      });
    });
    await new Promise<void>((resolve, reject) => {
      entry.server.once("error", reject);
      entry.server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = entry.server.address() as AddressInfo | null;
    if (!address || typeof address === "string") {
      entry.server.close();
      throw new Error("adaptor listen failed");
    }
    entry.port = address.port;
    this.adaptors.set(entry.id, entry);
    this.armIdleTimer(entry);
    this.logger.info(`[billing] adaptor open purpose=${entry.purpose} id=${safeLogId(entry.id)} max_requests=${entry.maxRequests}`);
    return this.describe(entry);
  }

  private describe(entry: AdaptorEntry): LoopbackAdaptor {
    const baseUrl = `http://127.0.0.1:${entry.port}/v1/${entry.relayToken}`;
    return {
      id: entry.id,
      baseUrl,
      token: entry.relayToken,
      env: adaptorEnv(entry.purpose, baseUrl, entry.relayToken, entry.model, entry.media),
      requestCount: () => entry.count,
      close: () => this.close(entry.id),
    };
  }

  private armIdleTimer(entry: AdaptorEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      void this.close(entry.id);
    }, entry.idleTimeoutMs);
    entry.timer.unref?.();
  }

  async close(id: string): Promise<void> {
    const entry = this.adaptors.get(id);
    if (!entry) return;
    this.logger.info(
      `[billing] adaptor close purpose=${entry.purpose} task=${safeLogId(entry.taskId)} requests=${entry.count}/${entry.maxRequests}`,
    );
    entry.closed = true;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    this.adaptors.delete(id);
    for (const [owner, adaptorId] of this.byOwnerKey) {
      if (adaptorId === id) this.byOwnerKey.delete(owner);
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        entry.server.close(() => finish());
        entry.server.closeAllConnections?.();
      } catch {
        finish();
      }
      setTimeout(finish, 1_000).unref?.();
    });
  }

  private reject(entry: AdaptorEntry, res: ServerResponse, status: number, code: string, message: string): void {
    this.logger.warn(
      `[billing] adaptor rejected purpose=${entry.purpose} task=${safeLogId(entry.taskId)} code=${code} status=${status}`,
    );
    sendAdaptorError(res, status, code, message);
  }

  /** Server-backed media generation/polling through the task-scoped ticket. */
  private async handleMedia(
    entry: AdaptorEntry,
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): Promise<void> {
    if (!entry.media) {
      this.reject(entry, res, 404, "MEDIA_RELAY_UNAVAILABLE", "media relay is not configured");
      return;
    }
    const expectsPost = isMediaPostPath(entry.media, path);
    if (req.method !== (expectsPost ? "POST" : "GET")) {
      res.setHeader("Allow", expectsPost ? "POST" : "GET");
      this.reject(entry, res, 405, "METHOD_NOT_ALLOWED", expectsPost ? "POST only" : "GET only");
      return;
    }
    if (req.headers.authorization !== `Bearer ${entry.relayToken}`) {
      this.reject(entry, res, 401, "AUTHENTICATION_REQUIRED", "missing task ticket");
      return;
    }
    if (new URL(req.url ?? "/", "http://127.0.0.1").search) {
      this.reject(entry, res, 400, "INVALID_REQUEST", "query parameters are not accepted");
      return;
    }
    if (entry.count >= entry.maxRequests) {
      this.reject(entry, res, 429, "ADAPTOR_LIMIT_REACHED", "task relay request limit reached");
      return;
    }
    let body: Record<string, unknown> | undefined;
    if (expectsPost) {
      const read = await readJsonBody(req);
      if (!read.ok) {
        this.reject(entry, res, read.status, read.code, "invalid request body");
        return;
      }
      if (!read.value || typeof read.value !== "object" || Array.isArray(read.value)) {
        this.reject(entry, res, 400, "INVALID_REQUEST", "object body required");
        return;
      }
      body = read.value as Record<string, unknown>;
      const allowedModel = path === "/images/generations" ? entry.media.imageModel : entry.media.videoModel;
      if (body.model !== undefined && body.model !== null && body.model !== "" && body.model !== allowedModel) {
        this.reject(entry, res, 400, "MODEL_NOT_ALLOWED", "model is not allowed for this app");
        return;
      }
      if (path !== "/images/generations" && !MEDIA_POST_PATHS.has(path)) {
        const metadata = body.metadata;
        const metaModel =
          metadata && typeof metadata === "object" && !Array.isArray(metadata)
            ? (metadata as Record<string, unknown>).model
            : undefined;
        if (metaModel !== undefined && metaModel !== null && metaModel !== "" && metaModel !== allowedModel) {
          this.reject(entry, res, 400, "MODEL_NOT_ALLOWED", "model is not allowed for this app");
          return;
        }
      }
    }
    const callId = randomUUID();
    entry.count += 1;
    this.armIdleTimer(entry);
    this.logger.info(
      `[billing] adaptor media purpose=${entry.purpose} task=${safeLogId(entry.taskId)} call=${safeLogId(callId)} path=${path} requests=${entry.count}/${entry.maxRequests}`,
    );
    const forwarded = await this.service.forwardMedia(
      entry.jwt,
      expectsPost ? "POST" : "GET",
      path,
      expectsPost ? { ...body, task_id: entry.taskId, call_id: callId } : undefined,
    );
    if (!forwarded.ok) {
      sendAdaptorError(res, errorStatusForCode(forwarded.code), forwarded.code, "media relay failed");
      this.maybeRetire(entry, res);
      return;
    }
    res.writeHead(forwarded.status, {
      "Content-Type": forwarded.contentType,
      "Content-Length": String(forwarded.body.byteLength),
      "Cache-Control": "no-store",
    });
    res.end(forwarded.body);
    this.maybeRetire(entry, res);
  }

  private async handle(entry: AdaptorEntry, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const elapsed = (): number => Date.now() - startedAt;
    const remote = req.socket.remoteAddress ?? "";
    if (!LOOPBACK_REMOTE.has(remote)) {
      this.reject(entry, res, 403, "FORBIDDEN", "loopback only");
      return;
    }
    if (entry.closed) {
      this.reject(entry, res, 403, "ADAPTOR_CLOSED", "adaptor closed");
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      this.reject(entry, res, 400, "INVALID_REQUEST", "invalid path");
      return;
    }
    const prefix = `/v1/${entry.relayToken}/`;
    const remainder = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "";
    if (!url.pathname.startsWith(prefix)) {
      this.reject(entry, res, 404, "NOT_FOUND", "unknown path");
      return;
    }
    // Studio image/video tools prepend /v1 to their paths; normalize before
    // matching both server-backed media routes and the chat completion route.
    const mediaPath = remainder.startsWith("v1/")
      ? "/" + remainder.slice(3)
      : remainder.startsWith("/")
        ? remainder
        : "/" + remainder;
    if (isMediaPostPath(entry.media, mediaPath) || isMediaGetPath(entry.media, mediaPath)) {
      await this.handleMedia(entry, req, res, mediaPath);
      return;
    }
    if (remainder !== "chat/completions" && remainder !== "v1/chat/completions") {
      this.reject(entry, res, 404, "NOT_FOUND", "unknown path");
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      this.reject(entry, res, 405, "METHOD_NOT_ALLOWED", "POST only");
      return;
    }
    const authorization = req.headers.authorization;
    if (authorization !== `Bearer ${entry.relayToken}`) {
      this.reject(entry, res, 401, "AUTHENTICATION_REQUIRED", "missing task ticket");
      return;
    }
    if (url.search) {
      this.reject(entry, res, 400, "INVALID_REQUEST", "query parameters are not accepted");
      return;
    }
    if (entry.count >= entry.maxRequests) {
      this.reject(entry, res, 429, "ADAPTOR_LIMIT_REACHED", "task relay request limit reached");
      return;
    }
    const read = await readJsonBody(req);
    if (!read.ok) {
      this.reject(entry, res, read.status, read.code, "invalid request body");
      return;
    }
    if (!read.value || typeof read.value !== "object" || Array.isArray(read.value)) {
      this.reject(entry, res, 400, "INVALID_REQUEST", "object body required");
      return;
    }
    const body = read.value as Record<string, unknown>;
    const messages = normalizeMessages(body.messages);
    if (!messages) {
      this.reject(entry, res, 400, "INVALID_REQUEST", "messages invalid");
      return;
    }
    const requestedModel = body.model;
    if (requestedModel !== undefined && requestedModel !== null && requestedModel !== "") {
      if (typeof requestedModel !== "string" || requestedModel.trim() !== entry.model) {
        this.reject(entry, res, 400, "MODEL_NOT_ALLOWED", "model is not allowed for this app");
        return;
      }
    }
    const requestedMax = normalizeMaxTokens(body.max_tokens);
    if (requestedMax === "invalid") {
      this.reject(entry, res, 400, "INVALID_REQUEST", "max_tokens invalid");
      return;
    }
    let maxTokens: number | null;
    if (requestedMax === null) {
      // The config max is the model-wide ceiling, not a default request size:
      // quoting it on every tool call would consume the task budget instantly.
      maxTokens = entry.maxTokens === null ? DEFAULT_OUTPUT_TOKENS : Math.min(entry.maxTokens, DEFAULT_OUTPUT_TOKENS);
    } else if (entry.maxTokens !== null) maxTokens = Math.min(requestedMax, entry.maxTokens);
    else maxTokens = requestedMax;
    const stream = body.stream === true;

    entry.count += 1;
    this.armIdleTimer(entry);
    const taskId = entry.taskId;
    const callId = randomUUID();
    const llmMessages = messages as LlmMessage[];
    this.logger.info(
      `[billing] adaptor request purpose=${entry.purpose} task=${safeLogId(taskId)} call=${safeLogId(callId)} calls=${entry.count}/${entry.maxRequests} model=${entry.model} max_tokens=${maxTokens ?? "default"} messages=${llmMessages.length} stream=${stream}`,
    );

    const quoteResult = await this.service.quote(entry.jwt, {
      taskId,
      callId,
      model: entry.model,
      maxTokens: maxTokens ?? undefined,
      messages: llmMessages,
    });
    if (!quoteResult.ok) {
      this.logger.warn(
        `[billing] adaptor quote failed purpose=${entry.purpose} task=${safeLogId(taskId)} call=${safeLogId(callId)} code=${quoteResult.code} ms=${elapsed()}`,
      );
      sendAdaptorError(res, errorStatusForCode(quoteResult.code), quoteResult.code, "budget quote unavailable");
      return;
    }
    const quote = quoteResult.quote;
    if (!quote.submittable) {
      const insufficient = quote.status === "insufficient" || quote.sufficient === false;
      const code = insufficient ? OCTOP_ERROR_CODES.creditInsufficient : OCTOP_ERROR_CODES.billingUnavailable;
      this.logger.info(
        `[billing] adaptor quote blocked purpose=${entry.purpose} task=${safeLogId(taskId)} call=${safeLogId(callId)} status=${quote.status} ms=${elapsed()}`,
      );
      sendAdaptorError(
        res,
        insufficient ? 402 : 503,
        code,
        insufficient ? "credit balance is insufficient for this call" : "billing is not available for this app",
      );
      return;
    }
    // V-R2: reserve the quoted credits against the user-confirmed task ceiling
    // before submitting. No completion is sent when the ceiling would be
    // exceeded; concurrent calls of this task are checked atomically here.
    const reserved = this.service.reserveTaskBudget(entry.jwt, entry.userId, taskId, quote);
    if (!reserved.ok) {
      const code =
        reserved.reason === "exceeded"
          ? OCTOP_ERROR_CODES.taskBudgetExceeded
          : reserved.reason === "not_authorized"
            ? OCTOP_ERROR_CODES.taskBudgetRequired
            : OCTOP_ERROR_CODES.billingUnavailable;
      this.logger.warn(
        `[billing] adaptor task budget blocked purpose=${entry.purpose} task=${safeLogId(taskId)} call=${safeLogId(callId)} reason=${reserved.reason} remaining=${reserved.remainingCredits ?? "-"} ms=${elapsed()}`,
      );
      sendAdaptorError(
        res,
        errorStatusForCode(code),
        code,
        reserved.reason === "exceeded"
          ? "task budget ceiling would be exceeded"
          : "task budget is not authorized",
      );
      this.maybeRetire(entry, res);
      return;
    }
    const reservation = reserved.reservation;
    const completeResult = await this.service.complete(entry.jwt, {
      taskId,
      callId,
      model: entry.model,
      messages: llmMessages,
      maxTokens: quote.effectiveMaxTokens ?? maxTokens ?? undefined,
      stream: false,
      budget: {
        quoteId: quote.quoteId,
        pricingVersion: quote.pricingVersion as number,
        ackQuota: quote.estimatedQuota as number,
      },
    });
    if (!completeResult.ok) {
      // Definite pre-billing failures release the reservation; an uncertain
      // outcome keeps it so the task can never overshoot its ceiling.
      if (completeResult.billingUncertain !== true) reservation.release();
      this.logger.warn(
        `[billing] adaptor complete failed purpose=${entry.purpose} task=${safeLogId(taskId)} call=${safeLogId(callId)} code=${completeResult.code} uncertain=${completeResult.billingUncertain === true} ms=${elapsed()}`,
      );
      sendAdaptorError(res, errorStatusForCode(completeResult.code), completeResult.code, "relay call failed");
      this.maybeRetire(entry, res);
      return;
    }
    const outcome = completeResult.outcome;
    if (outcome.kind !== "result") {
      if (outcome.kind === "status" && ["uncharged", "failed", "refunded"].includes(outcome.billingStatus)) {
        reservation.release();
      }
      this.logger.warn(
        `[billing] adaptor outcome non-result purpose=${entry.purpose} task=${safeLogId(taskId)} call=${safeLogId(callId)} kind=${outcome.kind} ms=${elapsed()}`,
      );
      sendJson(res, 502, {
        error: {
          code: "BILLING_PENDING",
          type: "octop_billing_error",
          message: "call result is pending; query billing status by call_id",
          call_id: callId,
        },
      });
      this.maybeRetire(entry, res);
      return;
    }
    if (["uncharged", "failed", "refunded"].includes(outcome.billingStatus || "")) {
      reservation.release();
    }
    const finishReason = outcome.finishReason ?? "stop";
    if (stream) {
      const payloadId = `chatcmpl-${callId}`;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });
      res.write(
        `data: ${JSON.stringify({
          id: payloadId,
          object: "chat.completion.chunk",
          model: entry.model,
          choices: [{ index: 0, delta: { role: "assistant", content: outcome.content }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: payloadId,
          object: "chat.completion.chunk",
          model: entry.model,
          choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    } else {
      sendJson(res, 200, {
        id: `chatcmpl-${callId}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: entry.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: outcome.content },
            finish_reason: finishReason,
          },
        ],
        ...(outcome.usage ? { usage: outcome.usage } : {}),
      });
    }
    this.logger.info(
      `[billing] adaptor done purpose=${entry.purpose} task=${safeLogId(taskId)} call=${safeLogId(callId)} requests=${entry.count}/${entry.maxRequests} status=${outcome.billingStatus || "-"} ms=${elapsed()}`,
    );
    this.maybeRetire(entry, res);
  }

  /// Close after the in-flight response finishes once the request budget is used up.
  private maybeRetire(entry: AdaptorEntry, res: ServerResponse): void {
    if (entry.count < entry.maxRequests || entry.closed) return;
    res.once("finish", () => {
      void this.close(entry.id);
    });
  }
}
