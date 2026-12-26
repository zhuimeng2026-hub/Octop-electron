import { createHash, randomUUID } from "node:crypto";
import {
  BASE_CAPABILITIES,
  OCTOP_APP_CONTRACT_VERSION,
  OCTOP_APP_ID,
  OCTOP_ERROR_CODES,
} from "../../shared/billing-contract";
import {
  OctopBillingError,
  billingMessageFor,
  parseErrorEnvelopeText,
} from "./errors";

/** A short-lived application ticket kept only in main-process memory. */
export interface AppTicket {
  appId: string;
  ticket: string;
  capabilities: string[];
  expiresAt: number;
}

export interface AppSessionLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface AppSessionOptions {
  /** Backend base URL (reverse-proxy prefix included), or null when closed. */
  baseUrl: () => string | null;
  /** Client version reported for compatibility hints (not proof of build). */
  clientVersion: () => string;
  /** Random, non-identifying installation id for diagnostics. */
  installationId: () => Promise<string>;
  fetchImpl?: typeof fetch;
  clock?: () => number;
  timeoutMs?: number;
  logger?: AppSessionLogger;
}

/** Refresh a little before the server-declared expiry. */
const REFRESH_SKEW_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;

/** Stable non-reversible digest used to key caches without holding tokens. */
export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

interface CachedTicket extends AppTicket {
  digest: string;
}

/**
 * Owns the `POST /api/auth/app-session` ticket lifecycle.
 *
 * The ticket is cached in memory only, fetched single-flight for concurrent
 * requests of the same account, and dropped as soon as the account changes or
 * the session is cleared. Renderer code never sees the ticket.
 */
export class AppSessionManager {
  private readonly options: AppSessionOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => number;
  private readonly timeoutMs: number;
  private cache: CachedTicket | null = null;
  private inflight: { digest: string; promise: Promise<AppTicket>; controller: AbortController } | null = null;
  private epoch = 0;
  private activeDigest: string | null = null;

  constructor(options: AppSessionOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clock = options.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** True when a cached, unexpired ticket exists for this token. */
  hasFreshTicket(token: string): boolean {
    if (!token || !this.cache) return false;
    return (
      this.cache.digest === tokenDigest(token) &&
      this.clock() < this.cache.expiresAt - REFRESH_SKEW_MS
    );
  }

  /** The current account digest last seen through a ticket request. */
  activeTokenDigest(): string | null {
    return this.activeDigest;
  }

  /** Current lifecycle epoch; changes on logout / account switch. */
  currentEpoch(): number {
    return this.epoch;
  }

  /**
   * Return a valid ticket for the token, fetching one when needed.
   *
   * `forceRefresh` drops the cached ticket first and aborts a fetch that is
   * still in flight. It is only used by read-only preflight requests and is
   * never allowed to automatically resend a submitted completion.
   */
  async getTicket(
    token: string,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<AppTicket> {
    if (!token) {
      throw new OctopBillingError(OCTOP_ERROR_CODES.authRequired, billingMessageFor(OCTOP_ERROR_CODES.authRequired), 401);
    }
    const digest = tokenDigest(token);
    if (this.activeDigest !== digest) {
      // Account switch: abandon everything tied to the previous account.
      this.epoch += 1;
      this.activeDigest = digest;
      this.cache = null;
      this.abortInflight();
    }
    if (options.forceRefresh) {
      this.cache = null;
      if (this.inflight && this.inflight.digest === digest) this.abortInflight();
    }
    if (
      !options.forceRefresh &&
      this.cache &&
      this.cache.digest === digest &&
      this.clock() < this.cache.expiresAt - REFRESH_SKEW_MS
    ) {
      return this.publicTicket(this.cache);
    }
    if (this.inflight && this.inflight.digest === digest && !options.forceRefresh) {
      return this.inflight.promise;
    }
    if (!this.inflight || this.inflight.digest !== digest) {
      const controller = new AbortController();
      const epoch = this.epoch;
      const promise = this.requestTicket(token, digest, epoch, controller, options.signal).finally(() => {
        if (this.inflight && this.inflight.promise === promise) this.inflight = null;
      });
      this.inflight = { digest, promise, controller };
    }
    return this.inflight.promise;
  }

  /** Drop the cached ticket (logout or JWT rotation). */
  clearSession(token?: string): void {
    if (token) {
      const digest = tokenDigest(token);
      if (this.activeDigest !== null && this.activeDigest !== digest) return;
    }
    this.cache = null;
    this.epoch += 1;
    this.abortInflight();
    if (token || this.activeDigest === null) this.activeDigest = null;
  }

  private abortInflight(): void {
    if (!this.inflight) return;
    try {
      this.inflight.controller.abort();
    } catch {
      // Already settled.
    }
    this.inflight = null;
  }

  private publicTicket(cached: CachedTicket): AppTicket {
    return {
      appId: cached.appId,
      ticket: cached.ticket,
      capabilities: cached.capabilities.slice(),
      expiresAt: cached.expiresAt,
    };
  }

  private async requestTicket(
    token: string,
    digest: string,
    epoch: number,
    controller: AbortController,
    callerSignal?: AbortSignal,
  ): Promise<AppTicket> {
    const logger = this.options.logger;
    const startedAt = this.clock();
    const elapsed = () => this.clock() - startedAt;
    const base = this.options.baseUrl();
    if (!base) {
      logger?.warn(`[billing] app-session failed app=${OCTOP_APP_ID} code=${OCTOP_ERROR_CODES.configUnavailable} reason=base_url_missing`);
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.configUnavailable,
        billingMessageFor(OCTOP_ERROR_CODES.configUnavailable),
        null,
      );
    }
    const signals: AbortSignal[] = [controller.signal, AbortSignal.timeout(this.timeoutMs)];
    if (callerSignal) signals.push(callerSignal);
    const signal = AbortSignal.any(signals);
    const installationId = await this.options.installationId().catch(() => randomUUID());
    let response: Response;
    try {
      response = await this.fetchImpl(`${base.replace(/\/+$/, "")}/api/auth/app-session`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          app_id: OCTOP_APP_ID,
          contract_version: OCTOP_APP_CONTRACT_VERSION,
          client_version: this.options.clientVersion(),
          installation_id: installationId,
        }),
        redirect: "error",
        cache: "no-store",
        signal,
      });
    } catch {
      if (signal.aborted) {
        const code = callerSignal?.aborted ? OCTOP_ERROR_CODES.cancelled : OCTOP_ERROR_CODES.timeout;
        logger?.warn(
          `[billing] app-session failed app=${OCTOP_APP_ID} code=${code} status=- ms=${elapsed()} aborted=${callerSignal?.aborted ? "caller" : "timeout"}`,
        );
        throw new OctopBillingError(
          code,
          billingMessageFor(code),
          null,
          { retryable: !callerSignal?.aborted },
        );
      }
      logger?.warn(
        `[billing] app-session failed app=${OCTOP_APP_ID} code=${OCTOP_ERROR_CODES.network} status=- ms=${elapsed()}`,
      );
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.network,
        billingMessageFor(OCTOP_ERROR_CODES.network),
        null,
        { retryable: true },
      );
    }
    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        text = "";
      }
      const envelope = parseErrorEnvelopeText(text);
      const code = envelope.code ?? (response.status === 401 ? OCTOP_ERROR_CODES.authFailed : "APP_SESSION_FAILED");
      const retryable = response.status >= 500 || response.status === 429;
      logger?.warn(
        `[billing] app-session failed app=${OCTOP_APP_ID} code=${code} status=${response.status} retryable=${retryable} ms=${elapsed()}`,
      );
      throw new OctopBillingError(code, billingMessageFor(code), response.status, {
        retryable,
        details: envelope.details,
      });
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      logger?.warn(
        `[billing] app-session invalid app=${OCTOP_APP_ID} code=${OCTOP_ERROR_CODES.configInvalid} status=${response.status} reason=invalid_json ms=${elapsed()}`,
      );
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.configInvalid,
        billingMessageFor(OCTOP_ERROR_CODES.configInvalid),
        response.status,
      );
    }
    const record = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    if (
      !record ||
      record.app_id !== OCTOP_APP_ID ||
      typeof record.app_token !== "string" ||
      !record.app_token.trim() ||
      typeof record.expires_in !== "number" ||
      !Number.isFinite(record.expires_in) ||
      record.expires_in <= 0 ||
      !Array.isArray(record.capabilities) ||
      !record.capabilities.every((item) => typeof item === "string")
    ) {
      logger?.warn(
        `[billing] app-session invalid app=${OCTOP_APP_ID} code=${OCTOP_ERROR_CODES.configInvalid} status=${response.status} reason=invalid_body ms=${elapsed()}`,
      );
      throw new OctopBillingError(
        OCTOP_ERROR_CODES.configInvalid,
        billingMessageFor(OCTOP_ERROR_CODES.configInvalid),
        response.status,
      );
    }
    const capabilities = (record.capabilities as string[]).map((item) => item.trim()).filter(Boolean);
    const ticket: CachedTicket = {
      digest,
      appId: OCTOP_APP_ID,
      ticket: record.app_token.trim(),
      capabilities,
      expiresAt: this.clock() + Math.trunc(record.expires_in * 1000),
    };
    // A response that arrives after the account changed must not be cached.
    if (epoch === this.epoch && this.activeDigest === digest) this.cache = ticket;
    logger?.info(
      `[billing] app-session ok app=${OCTOP_APP_ID} capabilities=${capabilities.join(",") || "-"} expires_in=${Math.trunc(record.expires_in)} ms=${elapsed()}`,
    );
    return this.publicTicket(ticket);
  }
}

/** True when the ticket carries every named capability. */
export function hasCapabilities(ticket: { capabilities: string[] }, required: readonly string[] = BASE_CAPABILITIES): boolean {
  const held = new Set(ticket.capabilities);
  return required.every((name) => held.has(name));
}

/** True when paid calls are allowed (base capabilities plus reserve_v1). */
export function canUsePaidCalls(ticket: { capabilities: string[] }): boolean {
  return hasCapabilities(ticket, [...BASE_CAPABILITIES, "reserve_v1"]);
}
