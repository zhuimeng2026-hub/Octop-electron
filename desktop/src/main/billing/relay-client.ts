import {
  BASE_CAPABILITIES,
  CALL_STATUS_VALUES,
  OCTOP_APP_ID,
  OCTOP_ERROR_CODES,
  isCallStatusValue,
  isValidCallId,
  normalizeMessages,
  type ActivityEvent,
  type BillingCompleteOutcome,
  type BudgetQuote,
  type CallRecord,
  type CallStatusValue,
  type CreditsBalance,
  type LlmConfig,
  type LlmMessage,
  type MediaRelayConfig,
  type MediaVideoConfig,
  type MediaVideoDurationConfig,
  type MediaVideoH3Config,
  type UsageItem,
  type UsagePage,
} from "../../shared/billing-contract";
import { AppSessionManager, canUsePaidCalls, hasCapabilities } from "./app-session";
import {
  OctopBillingError,
  billingMessageFor,
  parseErrorEnvelopeText,
  parseErrorEnvelopeValue,
} from "./errors";

export interface LlmRelayClientOptions {
  baseUrl: () => string | null;
  session: AppSessionManager;
  fetchImpl?: typeof fetch;
  clock?: () => number;
  timeoutMs?: number;
}

export interface RelayQuoteInput {
  taskId?: string;
  callId?: string;
  model: string;
  maxTokens?: number | null;
  messages: LlmMessage[];
}

export interface RelayCompleteInput {
  taskId: string;
  callId: string;
  model: string;
  messages: LlmMessage[];
  maxTokens?: number | null;
  stream?: boolean;
  reasoningEffort?: string;
  budgetAck?: { quoteId: string; pricingVersion: number; ackQuota: number };
  /** Server-issued budget control mode for the bound quote. */
  quoteControl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface SendOptions {
  body?: unknown;
  auth: "jwt" | "app";
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Read-only preflight requests may refresh the ticket once. */
  allowTicketRefresh?: boolean;
  headers?: Record<string, string>;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function decimalOrNull(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())) return value.trim();
  return undefined;
}

function intOrNull(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isInteger(value)) return value;
  return undefined;
}

function stringOrNull(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  return undefined;
}

function boolOrNull(value: unknown): boolean | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  return undefined;
}

/** Strictly validate `GET /api/llm/config`; any credential field is a failure. */
export function parseLlmConfig(body: unknown, appId: string = OCTOP_APP_ID): LlmConfig | null {
  const record = asRecord(body);
  if (!record) return null;
  // The app config endpoint must never carry a provider credential.
  if ("api_key" in record || "base_url" in record || "new_api_token" in record || "token" in record) {
    return null;
  }
  if (record.app_id !== appId || record.protocol !== "openai") return null;
  const providerName = typeof record.provider_name === "string" ? record.provider_name.trim() : "";
  const model = typeof record.model === "string" ? record.model.trim() : "";
  if (!providerName || !model) return null;
  const maxTokens = intOrNull(record.max_tokens);
  if (maxTokens === undefined) return null;
  if (maxTokens !== null && (maxTokens < 1 || maxTokens > 1_048_576)) return null;
  const timeoutMs = intOrNull(record.timeout_ms);
  if (timeoutMs === undefined) return null;
  if (timeoutMs !== null && (timeoutMs < 1_000 || timeoutMs > 600_000)) return null;
  const modalities = record.input_modalities;
  const vision = record.vision_models;
  if (!Array.isArray(modalities) || !modalities.every((item) => typeof item === "string")) return null;
  if (!Array.isArray(vision) || !vision.every((item) => typeof item === "string")) return null;
  return {
    appId,
    providerName,
    model,
    protocol: "openai",
    maxTokens,
    timeoutMs,
    inputModalities: modalities.map((item) => String(item).trim()).filter(Boolean),
    visionModels: vision.map((item) => String(item).trim()).filter(Boolean),
  };
}

function hasMediaCredentialField(record: Record<string, unknown> | null): boolean {
  return (
    record !== null &&
    ("api_key" in record || "base_url" in record || "new_api_token" in record || "token" in record)
  );
}

function safePath(value: unknown): string {
  if (typeof value !== "string") return "";
  const path = value.trim();
  return path.startsWith("/") && !path.includes("?") && !path.includes("//") ? path : "";
}

const MEDIA_MOUNT_PREFIX = "/api/llm/media";

/** H3 paths are relative to the relay mount; tolerate servers that prefix it. */
function relayRelativePath(value: unknown): string {
  const path = safePath(value);
  if (!path || path === MEDIA_MOUNT_PREFIX) return "";
  return path.startsWith(`${MEDIA_MOUNT_PREFIX}/`) ? path.slice(MEDIA_MOUNT_PREFIX.length) : path;
}

function parseMediaVideoDuration(value: unknown): MediaVideoDurationConfig | null {
  const record = asRecord(value);
  if (!record) return null;
  const min = intOrNull(record.min);
  const max = intOrNull(record.max);
  if (min === undefined || max === undefined || min === null || max === null) return null;
  if (min < 1 || max < min || max > 60) return null;
  const allowedRaw = record.allowed;
  let allowed: number[] | undefined;
  if (allowedRaw !== undefined && allowedRaw !== null) {
    if (!Array.isArray(allowedRaw) || allowedRaw.length === 0) return null;
    allowed = [];
    for (const item of allowedRaw) {
      if (typeof item !== "number" || !Number.isInteger(item) || item < min || item > max) return null;
      allowed.push(item);
    }
  }
  return allowed ? { min, max, allowed } : { min, max };
}

function parseMediaVideoConfig(value: unknown): MediaVideoConfig | null {
  const record = asRecord(value);
  if (!record || hasMediaCredentialField(record)) return null;
  const model = typeof record.model === "string" && record.model.trim() ? record.model.trim() : null;
  const engine = typeof record.engine === "string" && record.engine.trim() ? record.engine.trim() : null;
  if (!model || !engine) return null;
  const h3Record = asRecord(record.h3);
  if (hasMediaCredentialField(h3Record)) return null;
  let h3: MediaVideoH3Config | null = null;
  if (h3Record) {
    const allowedRaw = h3Record.allowed_models;
    const allowedModels = Array.isArray(allowedRaw)
      ? allowedRaw
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const submitPath = relayRelativePath(h3Record.submit_path);
    const queryPath = relayRelativePath(h3Record.query_path);
    // H3 server-issued routes are only usable when at least one safe path is present.
    if (submitPath || queryPath) {
      h3 = { allowedModels, submitPath, queryPath };
    }
  }
  const duration = parseMediaVideoDuration(record.duration);
  const resolution =
    typeof record.resolution === "string" && record.resolution.trim()
      ? record.resolution.trim()
      : null;
  return { model, engine, h3, ...(duration ? { duration } : {}), ...(resolution ? { resolution } : {}) };
}

/** Strictly validate `GET /api/llm/media/config`; credentials never belong here. */
export function parseMediaConfig(body: unknown): MediaRelayConfig | null {
  const record = asRecord(body);
  if (!record) return null;
  if (hasMediaCredentialField(record)) return null;
  if (typeof record.provider_id !== "string" || typeof record.image_enabled !== "boolean" || typeof record.video_enabled !== "boolean")
    return null;
  const videoRecord = asRecord(record.video);
  if (hasMediaCredentialField(videoRecord) || hasMediaCredentialField(asRecord(videoRecord?.h3))) return null;
  const imageModel = typeof record.image_model === "string" && record.image_model.trim() ? record.image_model.trim() : null;
  const videoModel = typeof record.video_model === "string" && record.video_model.trim() ? record.video_model.trim() : null;
  return {
    providerId: record.provider_id,
    imageEnabled: record.image_enabled && imageModel !== null,
    videoEnabled: record.video_enabled && videoModel !== null,
    imageModel,
    videoModel,
    video: parseMediaVideoConfig(record.video),
  };
}

export function parseCreditsBalance(body: unknown): CreditsBalance | null {
  const record = asRecord(body);
  if (!record) return null;
  if (typeof record.status !== "string" || typeof record.reason !== "string" || typeof record.mode !== "string") {
    return null;
  }
  const wallet = decimalOrNull(record.wallet_credits);
  const appLimit = decimalOrNull(record.app_limit_remaining);
  const available = decimalOrNull(record.available_credits);
  const gateway = decimalOrNull(record.gateway_available_credits);
  const held = decimalOrNull(record.held_credits);
  const shadow = decimalOrNull(record.shadow_available_credits);
  const asOf = stringOrNull(record.as_of);
  if ([wallet, appLimit, available, gateway, held, shadow, asOf].some((item) => item === undefined)) return null;
  return {
    checkId: typeof record.check_id === "string" ? record.check_id : "",
    reason: record.reason,
    mode: record.mode,
    status: record.status,
    walletCredits: wallet ?? null,
    appLimitRemaining: appLimit ?? null,
    availableCredits: available ?? null,
    gatewayAvailableCredits: gateway ?? null,
    heldCredits: held ?? null,
    shadowAvailableCredits: shadow ?? null,
    asOf: asOf ?? null,
  };
}

export function parseBudgetQuote(body: unknown): BudgetQuote | null {
  const record = asRecord(body);
  if (!record) return null;
  if (typeof record.control !== "string" || typeof record.status !== "string") return null;
  if (typeof record.quote_id !== "string" || !record.quote_id.trim()) return null;
  if (typeof record.sufficient !== "boolean") return null;
  const pricingVersion = intOrNull(record.pricing_version);
  const effectiveMaxTokens = intOrNull(record.effective_max_tokens);
  const quotaPerCredit = intOrNull(record.quota_per_credit);
  const estimatedQuota = intOrNull(record.estimated_quota);
  const availableQuota = intOrNull(record.available_quota);
  const shortfallQuota = intOrNull(record.shortfall_quota);
  const estimatedCredits = decimalOrNull(record.estimated_credits);
  const availableCredits = decimalOrNull(record.available_credits);
  const walletCredits = decimalOrNull(record.wallet_credits);
  const appLimitRemaining = decimalOrNull(record.app_limit_remaining_credits);
  const heldCredits = decimalOrNull(record.held_credits);
  const shortfallCredits = decimalOrNull(record.shortfall_credits);
  const shortfallScope = stringOrNull(record.shortfall_scope);
  const asOf = stringOrNull(record.as_of);
  const model = typeof record.model === "string" ? record.model : "";
  if (
    [
      pricingVersion,
      effectiveMaxTokens,
      quotaPerCredit,
      estimatedQuota,
      availableQuota,
      shortfallQuota,
      estimatedCredits,
      availableCredits,
      walletCredits,
      appLimitRemaining,
      heldCredits,
      shortfallCredits,
      shortfallScope,
      asOf,
    ].some((item) => item === undefined)
  ) {
    return null;
  }
  // `unbound` only means no gateway account has been opened for this app yet;
  // the first paid call provisions it, so it is not a terminal block.
  const blockedStatus = ["disabled", "insufficient"].includes(record.status);
  const submittable =
    record.sufficient === true &&
    !blockedStatus &&
    pricingVersion !== null &&
    estimatedQuota !== null &&
    (effectiveMaxTokens === null || (effectiveMaxTokens ?? 0) > 0);
  return {
    control: record.control,
    status: record.status,
    quoteId: record.quote_id.trim(),
    model,
    effectiveMaxTokens: effectiveMaxTokens ?? null,
    pricingVersion: pricingVersion ?? null,
    quotaPerCredit: quotaPerCredit ?? null,
    estimatedQuota: estimatedQuota ?? null,
    estimatedCredits: estimatedCredits ?? null,
    availableQuota: availableQuota ?? null,
    availableCredits: availableCredits ?? null,
    walletCredits: walletCredits ?? null,
    appLimitRemainingCredits: appLimitRemaining ?? null,
    heldCredits: heldCredits ?? null,
    shortfallQuota: shortfallQuota ?? null,
    shortfallCredits: shortfallCredits ?? null,
    shortfallScope: shortfallScope ?? null,
    sufficient: record.sufficient,
    asOf: asOf ?? null,
    submittable,
  };
}

export function parseUsagePage(body: unknown): UsagePage | null {
  const record = asRecord(body);
  if (!record || !Array.isArray(record.items)) return null;
  const nextCursor = stringOrNull(record.next_cursor);
  if (nextCursor === undefined) return null;
  const items: UsageItem[] = [];
  for (const raw of record.items) {
    const item = asRecord(raw);
    if (!item) return null;
    if (item.app_id !== undefined && item.app_id !== OCTOP_APP_ID) return null;
    if (
      typeof item.task_id !== "string" ||
      typeof item.call_id !== "string" ||
      typeof item.model !== "string" ||
      typeof item.status !== "string" ||
      typeof item.created_at !== "string"
    ) {
      return null;
    }
    const inputTokens = intOrNull(item.input_tokens);
    const outputTokens = intOrNull(item.output_tokens);
    const netCredits = decimalOrNull(item.net_credits);
    const reservedCredits = decimalOrNull(item.reserved_credits);
    const budgetState = stringOrNull(item.budget_state);
    if ([inputTokens, outputTokens, netCredits, reservedCredits, budgetState].some((v) => v === undefined)) {
      return null;
    }
    items.push({
      appId: typeof item.app_id === "string" ? item.app_id : OCTOP_APP_ID,
      taskId: item.task_id,
      callId: item.call_id,
      model: item.model,
      inputTokens: inputTokens ?? null,
      outputTokens: outputTokens ?? null,
      netCredits: netCredits ?? null,
      status: item.status,
      budgetState: budgetState ?? null,
      reservedCredits: reservedCredits ?? null,
      createdAt: item.created_at,
    });
  }
  return { items, nextCursor: nextCursor ?? null };
}

export function parseCallRecord(body: unknown): CallRecord | null {
  const record = asRecord(body);
  if (!record) return null;
  if (typeof record.task_id !== "string" || typeof record.call_id !== "string") return null;
  if (!isCallStatusValue(record.status)) return null;
  const netCredits = decimalOrNull(record.net_credits);
  if (netCredits === undefined) return null;
  return {
    taskId: record.task_id,
    callId: record.call_id,
    status: record.status,
    netCredits: netCredits ?? null,
  };
}

/** Parse an SSE byte stream into named events (one JSON payload per event). */
export async function consumeSse(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: { event: string; data: unknown }) => void,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  const flushBlock = (block: string): void => {
    const lines = block.split(/\r?\n/);
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon >= 0 ? line.slice(0, colon) : line;
      let value = colon >= 0 ? line.slice(colon + 1) : "";
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value.trim() || "message";
      else if (field === "data") dataLines.push(value);
    }
    if (!dataLines.length) return;
    const raw = dataLines.join("\n");
    let data: unknown = raw;
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }
    onEvent({ event: eventName, data });
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separator = buffer.search(/\r?\n\r?\n/);
      while (separator >= 0) {
        const match = /\r?\n\r?\n/.exec(buffer.slice(separator));
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + (match ? match[0].length : 2));
        flushBlock(block);
        separator = buffer.search(/\r?\n\r?\n/);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) flushBlock(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released.
    }
  }
}

const UNCERTAIN_CODES = new Set<string>([
  "CREDIT_REVIEW",
  "REVIEW",
  "PENDING_RECONCILIATION",
  "TEMPORARY",
  "INTERNAL_SERVER_ERROR",
  "SERVICE_UNAVAILABLE",
  "UPSTREAM_UNAVAILABLE",
  "BAD_GATEWAY",
  "GATEWAY_TIMEOUT",
  OCTOP_ERROR_CODES.network,
  OCTOP_ERROR_CODES.timeout,
  OCTOP_ERROR_CODES.cancelled,
  OCTOP_ERROR_CODES.rateLimited,
]);

/**
 * Client for the OCTOP-APP-1 relay contract.
 *
 * All requests run in the main process with the user JWT plus the short-lived
 * application ticket; no upstream credential ever enters this module.
 */
export class LlmRelayClient {
  private readonly options: LlmRelayClientOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => number;
  private readonly timeoutMs: number;
  private readonly session: AppSessionManager;

  constructor(options: LlmRelayClientOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clock = options.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.session = options.session;
  }

  private base(): string {
    const base = this.options.baseUrl();
    if (!base) {
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.configUnavailable,
        billingMessageFor(OCTOP_ERROR_CODES.configUnavailable),
        null,
      );
    }
    return base.replace(/\/+$/, "");
  }

  private async send(
    token: string,
    method: "GET" | "POST",
    path: string,
    options: SendOptions,
    retried = false,
  ): Promise<Response> {
    const base = this.base();
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    headers.Authorization = `Bearer ${token}`;
    if (options.auth === "app") {
      const ticket = await this.session.getTicket(token);
      headers["X-Octop-App-Session"] = ticket.ticket;
    }
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const signals: AbortSignal[] = [AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs)];
    if (options.signal) signals.push(options.signal);
    let response: Response;
    try {
      response = await this.fetchImpl(`${base}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.any(signals),
      });
    } catch {
      if (options.signal?.aborted) {
        throw new OctopBillingError(OCTOP_ERROR_CODES.cancelled, billingMessageFor(OCTOP_ERROR_CODES.cancelled), null);
      }
      if (signals[0]?.aborted) {
        throw new OctopBillingError(OCTOP_ERROR_CODES.timeout, billingMessageFor(OCTOP_ERROR_CODES.timeout), null, { retryable: true });
      }
      throw new OctopBillingError(OCTOP_ERROR_CODES.network, billingMessageFor(OCTOP_ERROR_CODES.network), null, { retryable: true });
    }
    if (response.ok || options.auth !== "app" || options.allowTicketRefresh === false) return response;
    // Only read-only preflight endpoints may refresh the ticket once. A paid
    // completion is never resent automatically by this client.
    if (retried || (response.status !== 401 && response.status !== 403)) return response;
    let text = "";
    try {
      text = await response.text();
    } catch {
      text = "";
    }
    const envelope = parseErrorEnvelopeText(text);
    const refreshable =
      (response.status === 401 && (envelope.code === null || envelope.code === OCTOP_ERROR_CODES.authFailed)) ||
      (response.status === 403 && envelope.code === OCTOP_ERROR_CODES.sessionRequired);
    if (!refreshable) {
      return this.rebuildResponse(response, text);
    }
    await this.session.getTicket(token, { forceRefresh: true, signal: options.signal });
    return this.send(token, method, path, options, true);
  }

  /** Rebuild a consumed error response so the caller can still read it. */
  private rebuildResponse(original: Response, text: string): Response {
    return new Response(text, { status: original.status, statusText: original.statusText, headers: original.headers });
  }

  private async failureFromResponse(response: Response, fallbackCode: string): Promise<OctopBillingError> {
    let text = "";
    try {
      text = await response.text();
    } catch {
      text = "";
    }
    const envelope = parseErrorEnvelopeText(text);
    const code = envelope.code ?? fallbackCode;
    const message = billingMessageFor(code);
    return new OctopBillingError(code, message, response.status, {
      retryable: response.status >= 500 || response.status === 429,
      details: envelope.details,
    });
  }

  async getConfig(token: string): Promise<{ config: LlmConfig; capabilities: string[]; reserveCapable: boolean }> {
    const ticket = await this.session.getTicket(token);
    if (!hasCapabilities(ticket)) {
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.billingUnavailable,
        billingMessageFor(OCTOP_ERROR_CODES.billingUnavailable),
        403,
      );
    }
    const response = await this.send(token, "GET", "/api/llm/config", { auth: "app", allowTicketRefresh: true });
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    const config = parseLlmConfig(body);
    if (!config) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    return {
      config,
      capabilities: ticket.capabilities.slice(),
      reserveCapable: canUsePaidCalls(ticket),
    };
  }

  async getMediaConfig(token: string): Promise<MediaRelayConfig> {
    const ticket = await this.session.getTicket(token);
    if (!hasCapabilities(ticket)) {
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.billingUnavailable,
        billingMessageFor(OCTOP_ERROR_CODES.billingUnavailable),
        403,
      );
    }
    const response = await this.send(token, "GET", "/api/llm/media/config", { auth: "app", allowTicketRefresh: true });
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    const config = parseMediaConfig(body);
    if (!config) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    return config;
  }

  /** Forward one loopback media request to the server-side media relay. */
  async forwardMedia(
    token: string,
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ status: number; contentType: string; body: Buffer }> {
    const response = await this.send(token, method, `/api/llm/media${path}`, {
      auth: "app",
      body,
      timeoutMs: 300_000,
      allowTicketRefresh: method === "GET",
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      status: response.status,
      contentType: response.headers.get("content-type") || "application/json",
      body: bytes,
    };
  }

  async getBalance(token: string): Promise<{ balance: CreditsBalance; capabilities: string[] }> {
    const ticket = await this.session.getTicket(token);
    if (!hasCapabilities(ticket)) {
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.billingUnavailable,
        billingMessageFor(OCTOP_ERROR_CODES.billingUnavailable),
        403,
      );
    }
    const response = await this.send(token, "GET", "/api/credits/balance", { auth: "app", allowTicketRefresh: true });
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    const balance = parseCreditsBalance(body);
    if (!balance) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    return { balance, capabilities: ticket.capabilities.slice() };
  }

  async quote(token: string, input: RelayQuoteInput): Promise<BudgetQuote> {
    const ticket = await this.session.getTicket(token);
    if (!hasCapabilities(ticket)) {
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.billingUnavailable,
        billingMessageFor(OCTOP_ERROR_CODES.billingUnavailable),
        403,
      );
    }
    const messages = normalizeMessages(input.messages);
    if (!messages) throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
    const body: Record<string, unknown> = { model: input.model, messages };
    if (input.taskId !== undefined) body.task_id = input.taskId;
    if (input.callId !== undefined) body.call_id = input.callId;
    if (input.maxTokens !== undefined && input.maxTokens !== null) body.max_tokens = input.maxTokens;
    const response = await this.send(token, "POST", "/api/credits/budget/quote", {
      auth: "app",
      body,
      allowTicketRefresh: true,
    });
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    const quote = parseBudgetQuote(parsed);
    if (!quote) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    return quote;
  }

  /**
   * Submit one paid completion. Never refreshes the ticket or retries: a
   * transport failure returns an `unknown` outcome tied to the same call id.
   */
  async complete(token: string, input: RelayCompleteInput): Promise<BillingCompleteOutcome> {
    const ticket = await this.session.getTicket(token);
    const requiredCapabilities =
      input.quoteControl === "check" ? BASE_CAPABILITIES : [...BASE_CAPABILITIES, "reserve_v1"];
    if (!hasCapabilities(ticket, requiredCapabilities)) {
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.reserveUnsupported,
        billingMessageFor(OCTOP_ERROR_CODES.reserveUnsupported),
        403,
      );
    }
    const messages = normalizeMessages(input.messages);
    if (!messages) throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
    if (!isValidCallId(input.taskId) || !isValidCallId(input.callId)) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
    }
    const body: Record<string, unknown> = {
      task_id: input.taskId,
      call_id: input.callId,
      model: input.model,
      messages,
    };
    if (input.maxTokens !== undefined && input.maxTokens !== null) body.max_tokens = input.maxTokens;
    if (input.stream === true) body.stream = true;
    if (input.reasoningEffort) body.reasoning_effort = input.reasoningEffort;
    if (input.budgetAck) {
      body.budget_ack_quota = input.budgetAck.ackQuota;
      body.budget_pricing_version = input.budgetAck.pricingVersion;
      body.budget_quote_id = input.budgetAck.quoteId;
    }
    let response: Response;
    try {
      response = await this.send(
        token,
        "POST",
        "/api/llm/v1/chat/completions",
        {
          auth: "app",
          body,
          allowTicketRefresh: false,
          signal: input.signal,
          timeoutMs: input.timeoutMs ?? this.timeoutMs,
        },
      );
    } catch (error) {
      if (error instanceof OctopBillingError && (error.code === OCTOP_ERROR_CODES.network || error.code === OCTOP_ERROR_CODES.timeout)) {
        return {
          kind: "unknown",
          taskId: input.taskId,
          callId: input.callId,
          reason: error.code === OCTOP_ERROR_CODES.timeout ? "timeout" : "network",
          billingStatus: null,
        };
      }
      throw error;
    }
    if (response.status === 202) {
      let parsed: unknown = null;
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
      const record = asRecord(parsed);
      const billingStatus = record && typeof record.billing_status === "string" ? record.billing_status : "";
      const callId = record && isValidCallId(record.call_id) ? record.call_id : input.callId;
      return { kind: "status", taskId: input.taskId, callId, billingStatus };
    }
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    const contentType = response.headers.get("content-type") ?? "";
    if (/text\/event-stream/i.test(contentType)) {
      return this.consumeCompletionStream(response, input);
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new OctopBillingError("BILLING_RESPONSE_INVALID", billingMessageFor("BILLING_RESPONSE_INVALID"), response.status, { retryable: true, details: { billingUncertain: true } });
    }
    const record = asRecord(parsed);
    if (!record) {
      throw new OctopBillingError("BILLING_RESPONSE_INVALID", billingMessageFor("BILLING_RESPONSE_INVALID"), response.status, { retryable: true, details: { billingUncertain: true } });
    }
    const callId = isValidCallId(record.call_id) ? record.call_id : input.callId;
    const billingStatus = typeof record.billing_status === "string" ? record.billing_status : "";
    if (!Array.isArray(record.choices)) {
      if (billingStatus) {
        return { kind: "status", taskId: input.taskId, callId, billingStatus };
      }
      throw new OctopBillingError("BILLING_RESPONSE_INVALID", billingMessageFor("BILLING_RESPONSE_INVALID"), response.status, { retryable: true, details: { billingUncertain: true } });
    }
    const choices = record.choices as unknown[];
    const first = asRecord(choices[0]);
    const message = first ? asRecord(first.message) : null;
    const content = message && typeof message.content === "string" ? message.content : "";
    const finishReason = first && typeof first.finish_reason === "string" ? first.finish_reason : null;
    const usage = asRecord(record.usage);
    return {
      kind: "result",
      taskId: input.taskId,
      callId,
      content,
      thinking: "",
      finishReason,
      billingStatus,
      usage: usage ?? null,
    };
  }

  private async consumeCompletionStream(
    response: Response,
    input: RelayCompleteInput,
  ): Promise<BillingCompleteOutcome> {
    const stream = response.body;
    if (!stream) {
      return { kind: "unknown", taskId: input.taskId, callId: input.callId, reason: "stream_eof", billingStatus: null };
    }
    let content = "";
    let thinking = "";
    let done = false;
    let billingStatus: string | null = null;
    let finishReason: string | null = null;
    let streamError: OctopBillingError | null = null;
    try {
      await consumeSse(stream, ({ event, data }) => {
        const payload = asRecord(data);
        const text = payload && typeof payload.text === "string" ? payload.text : "";
        if (event === "thinking") {
          thinking += text;
        } else if (event === "content") {
          content += text;
        } else if (event === "done") {
          done = true;
          if (payload && typeof payload.billing_status === "string") billingStatus = payload.billing_status;
          if (payload && typeof payload.finish_reason === "string") finishReason = payload.finish_reason;
        } else if (event === "error") {
          const envelope = parseErrorEnvelopeValue(data);
          const code = envelope.code ?? "BILLING_RESPONSE_INVALID";
          streamError = new OctopBillingError(code, billingMessageFor(code), response.status, {
            retryable: UNCERTAIN_CODES.has(code),
            details: envelope.details,
          });
        }
      });
    } catch {
      const reason = input.signal?.aborted ? "aborted" : "network";
      return { kind: "unknown", taskId: input.taskId, callId: input.callId, reason, billingStatus };
    }
    if (streamError) throw streamError;
    if (!done) {
      return { kind: "unknown", taskId: input.taskId, callId: input.callId, reason: "stream_eof", billingStatus };
    }
    return {
      kind: "result",
      taskId: input.taskId,
      callId: input.callId,
      content,
      thinking,
      finishReason,
      billingStatus: billingStatus ?? "",
      usage: null,
    };
  }

  async getCallStatus(token: string, callId: string): Promise<CallRecord> {
    if (!isValidCallId(callId)) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
    }
    const response = await this.send(token, "GET", `/api/credits/calls/${encodeURIComponent(callId)}`, {
      auth: "app",
      allowTicketRefresh: true,
    });
    if (response.status === 404) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.callNotFound, billingMessageFor(OCTOP_ERROR_CODES.callNotFound), 404);
    }
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    const call = parseCallRecord(body);
    if (!call) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    return call;
  }

  async listUsage(token: string, request: { cursor?: string; limit?: number } = {}): Promise<UsagePage> {
    const params = new URLSearchParams();
    if (typeof request.cursor === "string" && request.cursor.trim()) params.set("cursor", request.cursor.trim());
    if (typeof request.limit === "number" && Number.isInteger(request.limit) && request.limit > 0 && request.limit <= 200) {
      params.set("limit", String(request.limit));
    }
    const query = params.toString();
    const response = await this.send(token, "GET", `/api/credits/usage${query ? `?${query}` : ""}`, {
      auth: "app",
      allowTicketRefresh: true,
    });
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    const page = parseUsagePage(body);
    if (!page) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.configInvalid, billingMessageFor(OCTOP_ERROR_CODES.configInvalid), response.status);
    }
    return page;
  }

  async reportActivity(token: string, event: ActivityEvent): Promise<void> {
    const body: Record<string, unknown> = {
      event_id: event.eventId,
      event_type: event.eventType,
    };
    if (event.taskId) body.task_id = event.taskId;
    if (event.occurredAt) body.occurred_at = event.occurredAt;
    const response = await this.send(token, "POST", "/api/apps/activity", {
      auth: "app",
      body,
      allowTicketRefresh: true,
    });
    if (!response.ok) throw await this.failureFromResponse(response, `HTTP_${response.status}`);
    try {
      await response.body?.cancel();
    } catch {
      // Nothing to drain.
    }
  }
}

/** Expose whether a thrown failure leaves the billing outcome unknown. */
export function failureLeavesBillingUncertain(error: OctopBillingError, status: number | null): boolean {
  if (status !== null && (status === 429 || status >= 500)) return true;
  if (UNCERTAIN_CODES.has(error.code)) return true;
  const flag = error.details && typeof error.details.billingUncertain === "boolean" ? error.details.billingUncertain : null;
  return flag === true;
}

export { CALL_STATUS_VALUES };
export type { CallStatusValue };
