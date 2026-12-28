import {
  OCTOP_ERROR_CODES,
  normalizeActivityEvent,
  normalizeMessages,
  type ActivityEvent,
  type BillingCompleteRequest,
  type BillingFailure,
  type BillingQuoteRequest,
  type BillingUsageRequest,
  type LlmMessage,
} from "../../shared/billing-contract";
import type { BillingService } from "./service";

export interface BillingIpcHost<Event> {
  handle(channel: string, listener: (event: Event, ...args: unknown[]) => unknown): void;
}

export interface BillingIpcOptions<Event> {
  service: BillingService;
  /** Only the main frame of the configured dashboard origin may call. */
  isTrustedSender: (event: Event) => boolean;
  /** Server-verified current account for the presented JWT. */
  verifyUser?: (token: string) => Promise<string | null>;
  /** Channel names; defaults to the shared IPC_CHANNELS values from the caller. */
  channels: {
    llmConfigGet: string;
    creditsBalanceGet: string;
    creditsQuote: string;
    llmComplete: string;
    creditsCallGet: string;
    creditsUsageList: string;
    appActivityReport: string;
  };
}

function fail(code: string, message: string, status: number | null = null): BillingFailure {
  return { ok: false, code, status, message, retryable: false };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cleanQuoteRequest(raw: unknown): BillingQuoteRequest | null {
  const record = asRecord(raw);
  if (!record) return null;
  const messages = normalizeMessages(record.messages);
  if (!messages) return null;
  const request: BillingQuoteRequest = { messages };
  if (record.taskId !== undefined) {
    if (typeof record.taskId !== "string") return null;
    request.taskId = record.taskId;
  }
  if (record.callId !== undefined) {
    if (typeof record.callId !== "string") return null;
    request.callId = record.callId;
  }
  if (record.model !== undefined) {
    if (typeof record.model !== "string") return null;
    request.model = record.model;
  }
  if (record.maxTokens !== undefined && record.maxTokens !== null) {
    if (typeof record.maxTokens !== "number") return null;
    request.maxTokens = record.maxTokens;
  }
  return request;
}

function cleanCompleteRequest(raw: unknown): BillingCompleteRequest | null {
  const record = asRecord(raw);
  if (!record) return null;
  if (typeof record.taskId !== "string" || typeof record.callId !== "string") return null;
  const messages = record.cancel === true ? null : normalizeMessages(record.messages);
  if (record.cancel !== true && !messages) return null;
  const request: BillingCompleteRequest = {
    taskId: record.taskId,
    callId: record.callId,
    messages: (messages ?? []) as LlmMessage[],
  };
  if (record.model !== undefined) {
    if (typeof record.model !== "string") return null;
    request.model = record.model;
  }
  if (record.maxTokens !== undefined && record.maxTokens !== null) {
    if (typeof record.maxTokens !== "number") return null;
    request.maxTokens = record.maxTokens;
  }
  if (record.stream !== undefined) {
    if (typeof record.stream !== "boolean") return null;
    request.stream = record.stream;
  }
  if (record.reasoningEffort !== undefined) {
    if (typeof record.reasoningEffort !== "string") return null;
    request.reasoningEffort = record.reasoningEffort;
  }
  if (record.cancel !== undefined) {
    if (typeof record.cancel !== "boolean") return null;
    request.cancel = record.cancel;
  }
  if (record.budget !== undefined) {
    const budget = asRecord(record.budget);
    if (!budget) return null;
    if (
      typeof budget.quoteId !== "string" ||
      typeof budget.pricingVersion !== "number" ||
      typeof budget.ackQuota !== "number"
    ) {
      return null;
    }
    request.budget = {
      quoteId: budget.quoteId,
      pricingVersion: budget.pricingVersion,
      ackQuota: budget.ackQuota,
    };
  }
  return request;
}

/**
 * Register the seven OCTOP-APP-1 billing channels on the main process.
 *
 * Every handler validates the trusted sender, the payload shape and (when a
 * verifier is supplied) the current account behind the presented JWT before
 * it reaches the billing service. Failure is always a resolved structured
 * object, never a raw exception carrying internals.
 */
export function registerBillingIpc<Event>(ipc: BillingIpcHost<Event>, options: BillingIpcOptions<Event>): void {
  const { service, channels } = options;

  const guard = async (
    event: Event,
    token: unknown,
    run: (jwt: string) => unknown,
  ): Promise<unknown> => {
    if (!options.isTrustedSender(event)) {
      return fail("UNTRUSTED_SENDER", "请求来源不受信任。");
    }
    if (typeof token !== "string" || !token.trim()) {
      return fail(OCTOP_ERROR_CODES.authRequired, "登录状态已失效，请重新登录。", 401);
    }
    const jwt = token.trim();
    if (options.verifyUser) {
      const user = await options.verifyUser(jwt).catch(() => null);
      if (!user) {
        return fail(OCTOP_ERROR_CODES.authRequired, "登录状态已失效，请重新登录。", 401);
      }
    }
    try {
      return await run(jwt);
    } catch {
      return fail("INTERNAL", "请求未能完成。");
    }
  };

  ipc.handle(channels.llmConfigGet, (event, token) =>
    guard(event, token, (jwt) => service.getConfig(jwt)),
  );

  ipc.handle(channels.creditsBalanceGet, (event, token) =>
    guard(event, token, (jwt) => service.getBalance(jwt)),
  );

  ipc.handle(channels.creditsQuote, (event, token, raw) =>
    guard(event, token, (jwt) => {
      const request = cleanQuoteRequest(raw);
      if (!request) return fail(OCTOP_ERROR_CODES.invalidRequest, "请求参数无效。", 400);
      return service.quote(jwt, request);
    }),
  );

  ipc.handle(channels.llmComplete, (event, token, raw) =>
    guard(event, token, (jwt) => {
      const request = cleanCompleteRequest(raw);
      if (!request) return fail(OCTOP_ERROR_CODES.invalidRequest, "请求参数无效。", 400);
      return service.complete(jwt, request);
    }),
  );

  ipc.handle(channels.creditsCallGet, (event, token, callId) =>
    guard(event, token, (jwt) => {
      if (typeof callId !== "string") return fail(OCTOP_ERROR_CODES.invalidRequest, "请求参数无效。", 400);
      return service.getCallStatus(jwt, callId);
    }),
  );

  ipc.handle(channels.creditsUsageList, (event, token, raw) =>
    guard(event, token, (jwt) => {
      const record = raw === undefined || raw === null ? {} : asRecord(raw);
      if (!record) return fail(OCTOP_ERROR_CODES.invalidRequest, "请求参数无效。", 400);
      const request: BillingUsageRequest = {};
      if (record.cursor !== undefined) {
        if (typeof record.cursor !== "string") return fail(OCTOP_ERROR_CODES.invalidRequest, "请求参数无效。", 400);
        request.cursor = record.cursor;
      }
      if (record.limit !== undefined) {
        if (typeof record.limit !== "number") return fail(OCTOP_ERROR_CODES.invalidRequest, "请求参数无效。", 400);
        request.limit = record.limit;
      }
      return service.listUsage(jwt, request);
    }),
  );

  ipc.handle(channels.appActivityReport, (event, token, raw) =>
    guard(event, token, (jwt) => {
      const activity: ActivityEvent | null = normalizeActivityEvent(raw);
      if (!activity) return fail(OCTOP_ERROR_CODES.invalidRequest, "请求参数无效。", 400);
      return service.reportActivity(jwt, activity);
    }),
  );
}
