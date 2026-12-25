import { createHash, randomUUID } from "node:crypto";
import {
  BASE_CAPABILITIES,
  OCTOP_APP_ID,
  OCTOP_ERROR_CODES,
  isPendingCallStatus,
  isValidCallId,
  messagesFingerprint,
  normalizeMessages,
  normalizeMaxTokens,
  normalizeTaskBudgetAck,
  type ActivityEvent,
  type BillingBalanceResult,
  type BillingCallInfo,
  type BillingCallStatusResult,
  type BillingCompleteRequest,
  type BillingCompleteResult,
  type BillingConfigResult,
  type BillingFailure,
  type BillingQuoteRequest,
  type BillingQuoteResult,
  type BillingResponse,
  type BillingUsageRequest,
  type BudgetQuote,
  type LlmConfig,
  type LlmMessage,
  type MediaRelayConfig,
  type TaskBudgetAck,
  type UsagePage,
} from "../../shared/billing-contract";
import { AppSessionManager, canUsePaidCalls, hasCapabilities, tokenDigest } from "./app-session";
import { OctopBillingError, billingMessageFor } from "./errors";
import { PendingCallStore } from "./pending-store";
import { TaskBudgetLedger, type TaskBudgetReserveResult, type TaskBudgetView } from "./task-budget";
import { LlmRelayClient, failureLeavesBillingUncertain } from "./relay-client";

export interface BillingLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface BillingServiceOptions {
  baseUrl: () => string | null;
  clientVersion: () => string;
  installationId: () => Promise<string>;
  pendingFilePath: string;
  fetchImpl?: typeof fetch;
  clock?: () => number;
  logger?: BillingLogger;
  /** Server-verified, opaque Octop user id for pending tuples. */
  resolveUserId?: (token: string) => Promise<string | null>;
  /** Called after a logout or account switch drops the active session. */
  onSessionCleared?: () => void;
}

interface IssuedQuote {
  digest: string;
  fingerprint: string;
  control: string;
  model: string;
  taskId: string;
  callId: string;
  ackQuota: number;
  pricingVersion: number;
  effectiveMaxTokens: number | null;
  expiresAt: number;
  inUse: boolean;
}

interface ActiveCompletion {
  digest: string;
  taskId: string;
  callId: string;
  controller: AbortController;
  startedAt: number;
}

const QUOTE_TTL_MS = 10 * 60 * 1000;
const CONFIG_TTL_MS = 60 * 1000;
const TERMINAL_BILLING = new Set(["settled", "uncharged", "refunded", "failed"]);

/** Short non-reversible tag for log lines; never logs raw ids or prompts. */
export function safeLogId(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

export function failureFromError(error: unknown, extra: Partial<BillingFailure> = {}): BillingFailure {
  if (error instanceof OctopBillingError) {
    return {
      ok: false,
      code: error.code,
      status: error.status,
      message: error.message,
      retryable: error.retryable,
      ...extra,
    };
  }
  return {
    ok: false,
    code: "INTERNAL",
    status: null,
    message: "请求未能完成。",
    retryable: false,
    ...extra,
  };
}

/**
 * Main-process coordinator for OCTOP-APP-1 LLM relay calls and credits.
 *
 * It owns config caching, app-session tickets, quote-to-completion binding,
 * pending call persistence and failure classification. Callers only ever pass
 * the user JWT and business payload; the ticket and all billing metadata stay
 * here.
 */
export class BillingService {
  private readonly options: BillingServiceOptions;
  private readonly clock: () => number;
  private readonly logger: BillingLogger;
  private readonly session: AppSessionManager;
  private readonly relay: LlmRelayClient;
  private readonly pending: PendingCallStore;
  private readonly taskBudgets = new TaskBudgetLedger();
  private readonly quotes = new Map<string, IssuedQuote>();
  private readonly active = new Map<string, ActiveCompletion>();
  private configCache: { digest: string; value: BillingConfigResult; fetchedAt: number } | null = null;
  private lastDigest: string | null = null;

  constructor(options: BillingServiceOptions) {
    this.options = options;
    this.clock = options.clock ?? Date.now;
    this.logger = options.logger ?? { info: () => {}, warn: () => {} };
    this.session = new AppSessionManager({
      baseUrl: options.baseUrl,
      clientVersion: options.clientVersion,
      installationId: options.installationId,
      fetchImpl: options.fetchImpl,
      clock: options.clock,
      logger: this.logger,
    });
    this.relay = new LlmRelayClient({
      baseUrl: options.baseUrl,
      session: this.session,
      fetchImpl: options.fetchImpl,
      clock: options.clock,
    });
    this.pending = new PendingCallStore({
      filePath: options.pendingFilePath,
      clock: options.clock,
      onError: (message) => this.logger.warn(`[billing] ${message}`),
    });
  }

  /** Load the persisted pending tuples (call once at startup). */
  async init(): Promise<void> {
    await this.pending.load();
    const count = this.pending.list().length;
    if (count > 0) this.logger.info(`[billing] pending calls restored count=${count} (query only, no resend)`);
  }

  /** The minimal pending registry, for restart recovery and tests. */
  pendingCalls(): PendingCallStore {
    return this.pending;
  }

  /**
   * Drop tickets, cached config, issued quotes and in-flight requests when the
   * account changes or logs out. Pending tuples stay: they are tied to a
   * call_id and queried read-only after re-login.
   */
  clearSession(token?: string): void {
    const digest = token ? tokenDigest(token) : null;
    if (digest && this.lastDigest && digest !== this.lastDigest) return;
    this.session.clearSession(token);
    this.configCache = null;
    this.quotes.clear();
    this.taskBudgets.clearAll();
    for (const [callId, active] of this.active) {
      try {
        active.controller.abort();
      } catch {
        // Already done.
      }
      this.active.delete(callId);
    }
    if (!token) this.lastDigest = null;
    try {
      this.options.onSessionCleared?.();
    } catch {
      // A listener failure must not keep the billing session alive.
    }
  }

  /** Abort every in-flight request (app quit). */
  dispose(): void {
    for (const active of this.active.values()) {
      try {
        active.controller.abort();
      } catch {
        // Already done.
      }
    }
    this.active.clear();
  }

  private beginToken(token: unknown): string {
    if (typeof token !== "string" || !token.trim()) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.authRequired, billingMessageFor(OCTOP_ERROR_CODES.authRequired), 401);
    }
    const digest = tokenDigest(token);
    if (this.lastDigest !== null && this.lastDigest !== digest) {
      // Account switch: cancel the previous account's work immediately.
      for (const active of this.active.values()) {
        try {
          active.controller.abort();
        } catch {
          // Ignore.
        }
      }
      this.active.clear();
      this.quotes.clear();
      this.taskBudgets.clearAll();
      this.configCache = null;
      try {
        this.options.onSessionCleared?.();
      } catch {
        // Ignore listener failures on account switch.
      }
    }
    this.lastDigest = digest;
    return digest;
  }

  private async loadConfig(token: string, digest: string, force = false): Promise<BillingConfigResult> {
    if (!force && this.configCache && this.configCache.digest === digest && this.clock() - this.configCache.fetchedAt < CONFIG_TTL_MS) {
      return this.configCache.value;
    }
    const value = await this.relay.getConfig(token);
    if (this.lastDigest === digest) this.configCache = { digest, value, fetchedAt: this.clock() };
    return value;
  }

  private async response<T extends object>(
    promise: Promise<T>,
    extra: Partial<BillingFailure> = {},
    label?: string,
  ): Promise<BillingResponse<T>> {
    try {
      return { ok: true, ...(await promise) };
    } catch (error) {
      const failure = failureFromError(error, extra);
      if (label) {
        this.logger.warn(
          `[billing] ${label} failed code=${failure.code} status=${failure.status ?? "-"} retryable=${failure.retryable}`,
        );
      }
      return failure;
    }
  }

  getMediaConfig(token: string): Promise<BillingResponse<MediaRelayConfig>> {
    return this.response(
      (async () => {
        this.beginToken(token);
        const config = await this.relay.getMediaConfig(token);
        this.logger.info(
          `[billing] media config ok provider=${config.providerId} image=${config.imageModel || "-"} video=${config.videoModel || "-"}`,
        );
        return config;
      })(),
      {},
      "media config",
    );
  }

  async forwardMedia(
    token: string,
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ ok: true; status: number; contentType: string; text: string } | { ok: false; code: string; status: number }> {
    try {
      this.beginToken(token);
      const result = await this.relay.forwardMedia(token, method, path, body);
      return { ok: true, ...result };
    } catch (error) {
      const failure = failureFromError(error);
      return { ok: false, code: failure.code, status: failure.status ?? 503 };
    }
  }

  getConfig(token: string): Promise<BillingResponse<BillingConfigResult>> {
    return this.response(
      (async () => {
        const digest = this.beginToken(token);
        try {
          const result = await this.loadConfig(token, digest, true);
          this.logger.info(
            `[billing] config ok app=${OCTOP_APP_ID} model=${result.config.model} max_tokens=${result.config.maxTokens ?? "-"} timeout_ms=${result.config.timeoutMs ?? "-"} capabilities=${result.capabilities.join(",") || "-"} reserve=${result.reserveCapable}`,
          );
          return result;
        } catch (error) {
          const failure = failureFromError(error);
          this.logger.warn(
            `[billing] config failed code=${failure.code} status=${failure.status ?? "-"} retryable=${failure.retryable}`,
          );
          throw error;
        }
      })(),
    );
  }

  private async resolveOwner(token: string): Promise<string | null> {
    const resolver = this.options.resolveUserId;
    if (!resolver) return null;
    const value = await resolver(token).catch(() => null);
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  getBalance(token: string): Promise<BillingResponse<BillingBalanceResult>> {
    return this.response(
      (async () => {
        const digest = this.beginToken(token);
        // Owner comes from the server-verified current account, never from the
        // renderer. Pending tuples are scoped to that owner + app so an account
        // switch cannot leak the previous account's call identifiers (V-R1).
        const userId = await this.resolveOwner(token);
        // Reconcile the current owner's pending tuples read-only by their
        // original call_id before reporting the balance: a restart never
        // resends a paid completion and never queries unknown owners.
        await this.reconcilePending(token, digest, userId);
        const result = await this.relay.getBalance(token);
        if (this.lastDigest !== digest) {
          throw new OctopBillingError(OCTOP_ERROR_CODES.cancelled, billingMessageFor(OCTOP_ERROR_CODES.cancelled), null);
        }
        return { ...result, pending: this.pending.listFor(userId, OCTOP_APP_ID) };
      })(),
    );
  }

  private async reconcilePending(token: string, digest: string, userId: string | null): Promise<void> {
    // Owner unknown or foreign entries are neither shown nor queried.
    if (!userId) return;
    const tuples = this.pending.listFor(userId, OCTOP_APP_ID);
    if (tuples.length === 0) return;
    for (const tuple of tuples) {
      if (this.lastDigest !== digest) return;
      try {
        const call = await this.relay.getCallStatus(token, tuple.callId);
        if (this.lastDigest !== digest) return;
        if (isCallStatusValueTerminal(call.status)) {
          await this.pending.remove(tuple.callId, { userId, appId: OCTOP_APP_ID }).catch(() => undefined);
        } else {
          await this.pending.updateStatus(tuple.callId, call.status, { userId, appId: OCTOP_APP_ID }).catch(() => undefined);
        }
      } catch (error) {
        if (error instanceof OctopBillingError && error.code === OCTOP_ERROR_CODES.callNotFound) {
          // Unknown call stays uncertain; it is never re-submitted.
          await this.pending
            .updateStatus(tuple.callId, "unverified", { userId, appId: OCTOP_APP_ID })
            .catch(() => undefined);
        }
        // Network/auth failures leave the tuple untouched for a later check.
      }
    }
  }

  quote(token: string, request: BillingQuoteRequest): Promise<BillingResponse<BillingQuoteResult>> {
    return this.response(
      (async () => {
        const digest = this.beginToken(token);
        if (!request || typeof request !== "object") {
          throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
        }
        const { config } = await this.loadConfig(token, digest);
        const model = this.resolveModel(request.model, config);
        const messages = normalizeMessages(request.messages);
        if (!messages) {
          throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
        }
        const maxTokens = this.clampMaxTokens(normalizeMaxTokens(request.maxTokens), config.maxTokens);
        const taskId = request.taskId === undefined ? randomUUID() : request.taskId;
        const callId = request.callId === undefined ? randomUUID() : request.callId;
        if (!isValidCallId(taskId) || !isValidCallId(callId)) {
          throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
        }
        const quote = await this.relay.quote(token, { taskId, callId, model, maxTokens, messages });
        if (quote.submittable && quote.pricingVersion !== null && quote.estimatedQuota !== null) {
          this.pruneQuotes();
          this.quotes.set(quote.quoteId, {
            digest,
            fingerprint: messagesFingerprint(messages),
            control: quote.control,
            model,
            taskId,
            callId,
            ackQuota: quote.estimatedQuota,
            pricingVersion: quote.pricingVersion,
            effectiveMaxTokens: quote.effectiveMaxTokens ?? maxTokens,
            expiresAt: this.clock() + QUOTE_TTL_MS,
            inUse: false,
          });
        }
        this.logger.info(
          `[billing] quote call=${safeLogId(callId)} status=${quote.status} sufficient=${quote.sufficient} submittable=${quote.submittable}`,
        );
        return { quote, taskId, callId, model };
      })(),
      {},
      "quote",
    );
  }

  async complete(token: string, request: BillingCompleteRequest): Promise<BillingResponse<BillingCompleteResult>> {
    let digest: string;
    try {
      digest = this.beginToken(token);
    } catch (error) {
      return failureFromError(error);
    }
    if (!request || typeof request !== "object") {
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400));
    }
    if (request.cancel === true) return this.cancelCompletion(digest, request);
    const taskId = request.taskId;
    const callId = request.callId;
    if (!isValidCallId(taskId) || !isValidCallId(callId)) {
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400), {
        taskId: typeof taskId === "string" ? taskId : undefined,
        callId: typeof callId === "string" ? callId : undefined,
      });
    }
    if (this.active.has(callId)) {
      // Double-submit of the same logical call: refuse rather than reserve twice.
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.conflict, billingMessageFor(OCTOP_ERROR_CODES.conflict), 409), {
        taskId,
        callId,
        billingUncertain: false,
      });
    }
    const reconfirm = (reason: string): BillingFailure => {
      this.logger.warn(`[billing] complete reconfirm call=${safeLogId(callId)} reason=${reason}`);
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.budgetReconfirm, billingMessageFor(OCTOP_ERROR_CODES.budgetReconfirm), 409), {
        taskId,
        callId,
        billingUncertain: false,
      });
    };
    const budget = request.budget;
    if (
      !budget ||
      typeof budget.quoteId !== "string" ||
      !budget.quoteId ||
      !Number.isInteger(budget.pricingVersion) ||
      budget.pricingVersion < 1 ||
      !Number.isInteger(budget.ackQuota) ||
      budget.ackQuota < 0
    ) {
      return reconfirm("missing_budget_ack");
    }
    const messages = normalizeMessages(request.messages);
    if (!messages) {
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400), {
        taskId,
        callId,
        billingUncertain: false,
      });
    }
    const issued = this.quotes.get(budget.quoteId);
    if (
      !issued ||
      issued.inUse ||
      issued.digest !== digest ||
      issued.expiresAt <= this.clock() ||
      issued.taskId !== taskId ||
      issued.callId !== callId ||
      issued.fingerprint !== messagesFingerprint(messages) ||
      issued.ackQuota !== budget.ackQuota ||
      issued.pricingVersion !== budget.pricingVersion
    ) {
      return reconfirm("quote_missing_or_mismatch");
    }
    let maxTokens = normalizeMaxTokens(request.maxTokens);
    if (maxTokens === "invalid") {
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400), {
        taskId,
        callId,
        billingUncertain: false,
      });
    }
    if (maxTokens !== null && issued.effectiveMaxTokens !== null && maxTokens > issued.effectiveMaxTokens) {
      return reconfirm("max_tokens_exceeds_quote");
    }
    if (maxTokens === null) maxTokens = issued.effectiveMaxTokens;
    const model = request.model ?? issued.model;
    if (model !== issued.model) return reconfirm("model_mismatch");
    const reasoningEffort = typeof request.reasoningEffort === "string" ? request.reasoningEffort.trim() : "";
    if (request.reasoningEffort !== undefined && (!reasoningEffort || reasoningEffort.length > 32)) {
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400), {
        taskId,
        callId,
        billingUncertain: false,
      });
    }
    let config: LlmConfig;
    try {
      const configResult = await this.loadConfig(token, digest);
      config = configResult.config;
      const ticket = await this.session.getTicket(token);
      const reserveRequired = issued.control !== "check";
      if (!hasCapabilities(ticket, BASE_CAPABILITIES) || (reserveRequired && !canUsePaidCalls(ticket))) {
        this.logger.warn(
          `[billing] complete rejected call=${safeLogId(callId)} code=${OCTOP_ERROR_CODES.reserveUnsupported} reason=capability_missing control=${issued.control} reserve_required=${reserveRequired} capabilities=${ticket.capabilities.join(",") || "-"}`,
        );
        throw new OctopBillingError(OCTOP_ERROR_CODES.reserveUnsupported, billingMessageFor(OCTOP_ERROR_CODES.reserveUnsupported), 403);
      }
    } catch (error) {
      return failureFromError(error, { taskId, callId, billingUncertain: false });
    }
    // A paid call must belong to a server-verified owner: without one the
    // pending tuple could never be shown or queried safely after a restart.
    const userId = await this.resolveOwner(token);
    if (!userId) {
      this.logger.warn(
        `[billing] complete rejected call=${safeLogId(callId)} code=${OCTOP_ERROR_CODES.authFailed} reason=owner_unavailable`,
      );
      return failureFromError(
        new OctopBillingError(OCTOP_ERROR_CODES.authFailed, billingMessageFor(OCTOP_ERROR_CODES.authFailed), 401),
        { taskId, callId, billingUncertain: false },
      );
    }
    const owner = { userId, appId: OCTOP_APP_ID };
    const startedAt = this.clock();
    issued.inUse = true;
    const controller = new AbortController();
    this.active.set(callId, { digest, taskId, callId, controller, startedAt });
    // Durable-before-submit (V-R3): the pending tuple must be fsynced and
    // atomically replaced before the relay request may be sent. A failed write
    // fails closed instead of being swallowed.
    try {
      await this.pending.record({
        userId,
        appId: OCTOP_APP_ID,
        taskId,
        callId,
        startedAt,
        lastStatus: "submitted",
      });
    } catch (error) {
      const current = this.active.get(callId);
      if (current && current.controller === controller) this.active.delete(callId);
      this.quotes.delete(budget.quoteId);
      this.logger.warn(
        `[billing] pending persist failed call=${safeLogId(callId)} error=${error instanceof Error ? error.name : "unknown"}; completion not sent`,
      );
      return failureFromError(
        new OctopBillingError(
          OCTOP_ERROR_CODES.pendingStoreFailed,
          billingMessageFor(OCTOP_ERROR_CODES.pendingStoreFailed),
          null,
        ),
        { taskId, callId, billingUncertain: false },
      );
    }
    if (controller.signal.aborted) {
      const current = this.active.get(callId);
      if (current && current.controller === controller) this.active.delete(callId);
      await this.pending.remove(callId, owner).catch(() => undefined);
      this.quotes.delete(budget.quoteId);
      return failureFromError(
        new OctopBillingError(OCTOP_ERROR_CODES.cancelled, billingMessageFor(OCTOP_ERROR_CODES.cancelled), null),
        { taskId, callId, billingUncertain: false },
      );
    }
    try {
      const outcome = await this.relay.complete(token, {
        taskId,
        callId,
        model,
        messages: messages as LlmMessage[],
        maxTokens,
        stream: request.stream === true,
        reasoningEffort: reasoningEffort || undefined,
        budgetAck: { quoteId: budget.quoteId, pricingVersion: budget.pricingVersion, ackQuota: budget.ackQuota },
        quoteControl: issued.control,
        signal: controller.signal,
        timeoutMs: (config.timeoutMs ?? 120_000) + 15_000,
      });
      const elapsedMs = this.clock() - startedAt;
      if (outcome.kind === "result") {
        const status = outcome.billingStatus || "unknown";
        await this.finishPending(callId, status, owner);
        this.logger.info(
          `[billing] complete call=${safeLogId(callId)} kind=result status=${status || "-"} finish=${outcome.finishReason ?? "-"} empty=${outcome.content.trim() ? "no" : "yes"} ms=${elapsedMs}`,
        );
        if (TERMINAL_BILLING.has(status)) this.quotes.delete(budget.quoteId);
        return { ok: true, outcome };
      }
      if (outcome.kind === "status") {
        const status = outcome.billingStatus || "processing";
        await this.finishPending(callId, status, owner);
        this.logger.info(
          `[billing] complete call=${safeLogId(callId)} kind=status billing=${status || "-"} ms=${elapsedMs}`,
        );
        if (TERMINAL_BILLING.has(status)) this.quotes.delete(budget.quoteId);
        return { ok: true, outcome };
      }
      await this.finishPending(callId, `unknown_${outcome.reason}`, owner);
      this.logger.warn(
        `[billing] complete call=${safeLogId(callId)} kind=unknown reason=${outcome.reason} ms=${elapsedMs} (query by call_id; do not resend)`,
      );
      return { ok: true, outcome };
    } catch (error) {
      const elapsedMs = this.clock() - startedAt;
      const status = error instanceof OctopBillingError ? error.status : null;
      const uncertain =
        error instanceof OctopBillingError ? failureLeavesBillingUncertain(error, status) : true;
      const code = error instanceof OctopBillingError ? error.code : "INTERNAL";
      const details = error instanceof OctopBillingError ? error.details : null;
      const serverBudget =
        details && details.budget && typeof details.budget === "object" && !Array.isArray(details.budget)
          ? (details.budget as Record<string, unknown>)
          : undefined;
      this.logger.warn(
        `[billing] complete call=${safeLogId(callId)} kind=error code=${code} status=${status ?? "-"} uncertain=${uncertain} ms=${elapsedMs}`,
      );
      if (uncertain) {
        await this.finishPending(callId, `unknown_${code}`, owner);
      } else {
        await this.pending.remove(callId, owner).catch(() => undefined);
        this.quotes.delete(budget.quoteId);
      }
      return failureFromError(error, {
        taskId,
        callId,
        billingUncertain: uncertain,
        ...(serverBudget ? { budget: serverBudget } : {}),
        ...(error instanceof OctopBillingError ? {} : { code, status }),
      });
    } finally {
      const current = this.active.get(callId);
      if (current && current.controller === controller) this.active.delete(callId);
    }
  }

  private cancelCompletion(digest: string, request: BillingCompleteRequest): BillingResponse<BillingCompleteResult> {
    const callId = request.callId;
    if (!isValidCallId(callId)) {
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400));
    }
    const active = this.active.get(callId);
    if (active && active.digest === digest) {
      try {
        active.controller.abort();
      } catch {
        // Already aborted.
      }
      this.logger.info(`[billing] cancel call=${safeLogId(callId)}`);
    }
    return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.cancelled, billingMessageFor(OCTOP_ERROR_CODES.cancelled), null), {
      taskId: active?.taskId ?? (isValidCallId(request.taskId) ? request.taskId : undefined),
      callId,
      billingUncertain: true,
    });
  }

  private async finishPending(
    callId: string,
    status: string,
    owner: { userId: string; appId: string },
  ): Promise<void> {
    if (TERMINAL_BILLING.has(status)) {
      // Keep the tuple only while the outcome still needs follow-up.
      await this.pending.remove(callId, owner).catch(() => undefined);
      return;
    }
    await this.pending.updateStatus(callId, status, owner).catch(() => undefined);
  }

  /**
   * Authorize the cumulative credit ceiling the user confirmed for one tool
   * task (V-R2). The owner is verified server-side from the presented JWT; a
   * missing owner or missing confirmation closes paid tool calls.
   */
  async authorizeTaskBudget(
    token: string,
    rawAck: unknown,
  ): Promise<BillingResponse<{ budget: TaskBudgetView; userId: string }>> {
    try {
      this.beginToken(token);
      const ack = normalizeTaskBudgetAck(rawAck) as TaskBudgetAck | null;
      if (!ack) {
        throw new OctopBillingError(OCTOP_ERROR_CODES.taskBudgetRequired, billingMessageFor(OCTOP_ERROR_CODES.taskBudgetRequired), 403);
      }
      const userId = await this.resolveOwner(token);
      if (!userId) {
        throw new OctopBillingError(OCTOP_ERROR_CODES.authFailed, billingMessageFor(OCTOP_ERROR_CODES.authFailed), 401);
      }
      const grant = this.taskBudgets.authorize(userId, ack.taskId, ack.maxCredits, this.clock());
      this.logger.info(
        `[billing] task budget authorized task=${safeLogId(ack.taskId)} max=${grant.maxCredits}`,
      );
      return { ok: true, budget: this.taskBudgets.view(userId, ack.taskId)!, userId };
    } catch (error) {
      return failureFromError(error);
    }
  }

  /**
   * Reserve one call's quoted credits against the task ceiling.
   *
   * Synchronous on purpose: the check-and-add must be atomic across concurrent
   * loopback requests of the same task before any completion is sent.
   */
  reserveTaskBudget(
    token: string,
    userId: string,
    taskId: string,
    quote: BudgetQuote,
  ): TaskBudgetReserveResult {
    if (!token || !userId || !isValidCallId(taskId)) return { ok: false, reason: "not_authorized" };
    if (this.lastDigest !== null && this.lastDigest !== tokenDigest(token)) {
      return { ok: false, reason: "not_authorized" };
    }
    if (!quote || quote.estimatedCredits === null || !quote.submittable) return { ok: false, reason: "invalid_quote" };
    return this.taskBudgets.reserve(userId, taskId, quote.estimatedCredits);
  }

  async getCallStatus(token: string, callId: string): Promise<BillingResponse<BillingCallStatusResult>> {
    let digest: string;
    try {
      digest = this.beginToken(token);
    } catch (error) {
      return failureFromError(error);
    }
    if (!isValidCallId(callId)) {
      return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400));
    }
    const userId = await this.resolveOwner(token);
    const owner = userId ? { userId, appId: OCTOP_APP_ID } : null;
    // Foreign or unowned local tuples are neither returned nor mutated.
    const local = owner ? this.pending.getFor(callId, owner.userId, owner.appId) : null;
    try {
      const call = await this.relay.getCallStatus(token, callId);
      if (digest !== this.lastDigest) {
        return failureFromError(new OctopBillingError(OCTOP_ERROR_CODES.cancelled, billingMessageFor(OCTOP_ERROR_CODES.cancelled), null));
      }
      if (owner) {
        if (isCallStatusValueTerminal(call.status)) {
          await this.pending.remove(callId, owner).catch(() => undefined);
        } else {
          await this.pending.updateStatus(callId, call.status, owner).catch(() => undefined);
        }
      }
      this.logger.info(`[billing] call-status call=${safeLogId(callId)} status=${call.status}`);
      const remaining = owner ? this.pending.getFor(callId, owner.userId, owner.appId) : null;
      return { ok: true, call, local: remaining ?? (isCallStatusValueTerminal(call.status) ? null : local) };
    } catch (error) {
      return failureFromError(error, { local });
    }
  }

  async listUsage(token: string, request: BillingUsageRequest = {}): Promise<BillingResponse<UsagePage>> {
    try {
      this.beginToken(token);
      return { ok: true, ...(await this.relay.listUsage(token, request ?? {})) };
    } catch (error) {
      return failureFromError(error);
    }
  }

  async reportActivity(token: string, event: ActivityEvent): Promise<BillingResponse<{ accepted: true }>> {
    try {
      this.beginToken(token);
      await this.relay.reportActivity(token, event);
      return { ok: true, accepted: true };
    } catch (error) {
      return failureFromError(error);
    }
  }

  /** Human-readable summary for business results (placed next to the plan). */
  callInfo(input: {
    taskId: string | null;
    callId: string | null;
    status: string;
    code?: string;
    message?: string;
    quote?: BudgetQuote | null;
    netCredits?: string | null;
    finishReason?: string | null;
    truncated?: boolean;
    billingUncertain?: boolean;
  }): BillingCallInfo {
    return {
      taskId: input.taskId,
      callId: input.callId,
      status: input.status,
      ...(input.code ? { code: input.code } : {}),
      ...(input.message ? { message: input.message } : {}),
      ...(input.quote ? { quote: input.quote } : {}),
      ...(input.netCredits !== undefined ? { netCredits: input.netCredits } : {}),
      ...(input.finishReason !== undefined ? { finishReason: input.finishReason } : {}),
      ...(input.truncated !== undefined ? { truncated: input.truncated } : {}),
      ...(input.billingUncertain !== undefined ? { billingUncertain: input.billingUncertain } : {}),
    };
  }

  private resolveModel(requested: unknown, config: LlmConfig): string {
    if (requested === undefined || requested === null) return config.model;
    if (typeof requested !== "string" || requested.trim() !== config.model) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, "所选模型不在当前应用的可用配置中。", 400);
    }
    return config.model;
  }

  private clampMaxTokens(requested: number | null | "invalid", configLimit: number | null): number | null {
    if (requested === "invalid") {
      throw new OctopBillingError(OCTOP_ERROR_CODES.invalidRequest, billingMessageFor(OCTOP_ERROR_CODES.invalidRequest), 400);
    }
    if (requested === null) return configLimit;
    if (configLimit !== null && requested > configLimit) return configLimit;
    return requested;
  }

  private pruneQuotes(): void {
    const now = this.clock();
    for (const [id, quote] of this.quotes) {
      if (quote.expiresAt <= now || (!quote.inUse && now - (quote.expiresAt - QUOTE_TTL_MS) > QUOTE_TTL_MS * 2)) {
        this.quotes.delete(id);
      }
    }
  }
}

function isCallStatusValueTerminal(status: string): boolean {
  return TERMINAL_BILLING.has(status);
}

/** True when a billing status should keep the UI polling / showing pending. */
export function shouldPollBillingStatus(status: string | null | undefined): boolean {
  return isPendingCallStatus(status);
}
