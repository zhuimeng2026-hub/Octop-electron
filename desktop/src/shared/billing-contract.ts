/**
 * OCTOP-APP-1 client contract shared by the Electron main process, the preload
 * bridge and the tests.
 *
 * The authoritative backend contract lives in the sibling repository
 * `octop_blender/docs/shared-backend-v1.md`; the video client companion is
 * `docs/video-client-v1.md` in this repository. Keep this module free of
 * Electron/Node imports so it can be loaded by the strip-types test runner and
 * imported from both the main and preload bundles.
 */

/** The stable application id this desktop client is registered under. */
export const OCTOP_APP_ID = "octop_electron";

/** Contract version sent with `POST /api/auth/app-session`. */
export const OCTOP_APP_CONTRACT_VERSION = "OCTOP-APP-1";

/** Capability names returned by the app-session endpoint. */
export const OCTOP_CAPABILITIES = {
  appScope: "app_scope_v1",
  relay: "relay_v1",
  credits: "credits_v1",
  reserve: "reserve_v1",
} as const;

/** Capabilities a paid-capable client needs before it may show billing UI. */
export const BASE_CAPABILITIES: readonly string[] = [
  OCTOP_CAPABILITIES.appScope,
  OCTOP_CAPABILITIES.relay,
  OCTOP_CAPABILITIES.credits,
];

/** Capabilities required before a commercial paid call may be submitted. */
export const PAID_CAPABILITIES: readonly string[] = [
  ...BASE_CAPABILITIES,
  OCTOP_CAPABILITIES.reserve,
];

/** Stable error codes introduced by OCTOP-APP-1. */
export const OCTOP_ERROR_CODES = {
  accessDenied: "APP_ACCESS_DENIED",
  accessExpired: "APP_ACCESS_EXPIRED",
  upgradeRequired: "CLIENT_UPGRADE_REQUIRED",
  sessionRequired: "RUNTIME_APP_SESSION_REQUIRED",
  authFailed: "AUTH_FAILED",
  authRequired: "AUTH_REQUIRED",
  notFound: "NOT_FOUND",
  creditInsufficient: "CREDIT_INSUFFICIENT",
  budgetReconfirm: "CREDIT_BUDGET_RECONFIRM",
  appQuotaExhausted: "APP_QUOTA_EXHAUSTED",
  billingUnavailable: "BILLING_UNAVAILABLE",
  rateLimited: "RATE_LIMITED",
  review: "CREDIT_REVIEW",
  conflict: "CREDIT_CONFLICT",
  cancelled: "CANCELLED",
  network: "NETWORK_ERROR",
  timeout: "TIMEOUT",
  callNotFound: "CALL_NOT_FOUND",
  invalidRequest: "INVALID_REQUEST",
  configInvalid: "MODEL_CONFIG_INVALID",
  configUnavailable: "MODEL_CONFIG_UNAVAILABLE",
  reserveUnsupported: "RESERVE_UNSUPPORTED",
  pendingStoreFailed: "PENDING_STORE_FAILED",
  taskBudgetRequired: "TASK_BUDGET_REQUIRED",
  taskBudgetExceeded: "TASK_BUDGET_EXCEEDED",
} as const;

/** Terminal and non-terminal billing states reported by the backend. */
export type CallStatusValue =
  | "processing"
  | "pending"
  | "settled"
  | "uncharged"
  | "refunded"
  | "failed"
  | "review";

export const CALL_STATUS_VALUES: readonly CallStatusValue[] = [
  "processing",
  "pending",
  "settled",
  "uncharged",
  "refunded",
  "failed",
  "review",
];

export function isCallStatusValue(value: unknown): value is CallStatusValue {
  return typeof value === "string" && (CALL_STATUS_VALUES as readonly string[]).includes(value);
}

/** True while a call needs bounded polling rather than a retry. */
export function isPendingCallStatus(value: string | null | undefined): boolean {
  return value === "processing" || value === "pending" || value === "review";
}

/** Activity event types accepted by `POST /api/apps/activity`. */
export type ActivityEventType =
  | "app_open"
  | "task_started"
  | "task_succeeded"
  | "task_failed"
  | "task_cancelled";

export const ACTIVITY_EVENT_TYPES: readonly ActivityEventType[] = [
  "app_open",
  "task_started",
  "task_succeeded",
  "task_failed",
  "task_cancelled",
];

export function isActivityEventType(value: unknown): value is ActivityEventType {
  return typeof value === "string" && (ACTIVITY_EVENT_TYPES as readonly string[]).includes(value);
}

export type ChatRole = "system" | "developer" | "user" | "assistant";

/** One chat message; content follows the OpenAI-compatible shape. */
export interface LlmMessage {
  role: ChatRole;
  content: string | Array<Record<string, unknown>>;
}

/** Validated application model configuration (`GET /api/llm/config`). */
export interface LlmConfig {
  appId: string;
  providerName: string;
  model: string;
  protocol: "openai";
  maxTokens: number | null;
  timeoutMs: number | null;
  inputModalities: string[];
  visionModels: string[];
}

/** H3 gateway parameters issued by the server (no credentials). */
export interface MediaVideoH3Config {
  allowedModels: string[];
  submitPath: string;
  queryPath: string;
}

/** Single-clip image-to-video duration bounds issued by the server. */
export interface MediaVideoDurationConfig {
  min: number;
  max: number;
  /** Present when the engine only accepts discrete steps (e.g. HL2.3: 6 or 10). */
  allowed?: number[];
}

/** Server-issued video model/engine parameters (`GET /api/llm/media/config`). */
export interface MediaVideoConfig {
  model: string;
  engine: string;
  h3: MediaVideoH3Config | null;
  /** Missing on older servers — callers fall back to the engine catalog. */
  duration?: MediaVideoDurationConfig | null;
  /** Requested resolution tier; missing means the engine picks the model's tier. */
  resolution?: string | null;
}

/** App-visible media coordinates from `GET /api/llm/media/config`. */
export interface MediaRelayConfig {
  providerId: string;
  imageEnabled: boolean;
  videoEnabled: boolean;
  imageModel: string | null;
  videoModel: string | null;
  /** Missing on older servers — callers must fall back to the legacy single-model path. */
  video?: MediaVideoConfig | null;
}

/** Wallet and application credit snapshot (`GET /api/credits/balance`). */
export interface CreditsBalance {
  checkId: string;
  reason: string;
  mode: string;
  status: string;
  walletCredits: string | null;
  appLimitRemaining: string | null;
  availableCredits: string | null;
  gatewayAvailableCredits: string | null;
  heldCredits: string | null;
  shadowAvailableCredits: string | null;
  asOf: string | null;
}

/** Read-only budget quote (`POST /api/credits/budget/quote`). */
export interface BudgetQuote {
  control: string;
  status: string;
  quoteId: string;
  model: string;
  effectiveMaxTokens: number | null;
  pricingVersion: number | null;
  quotaPerCredit: number | null;
  estimatedQuota: number | null;
  estimatedCredits: string | null;
  availableQuota: number | null;
  availableCredits: string | null;
  walletCredits: string | null;
  appLimitRemainingCredits: string | null;
  heldCredits: string | null;
  shortfallQuota: number | null;
  shortfallCredits: string | null;
  shortfallScope: string | null;
  sufficient: boolean;
  asOf: string | null;
  /**
   * Derived client-side: true only when this quote may be acknowledged for a
   * completion (sufficient, priced, has an id/pricing version/ack quota).
   */
  submittable: boolean;
}

/** One entry of the usage page (`GET /api/credits/usage`). */
export interface UsageItem {
  appId: string;
  taskId: string;
  callId: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  netCredits: string | null;
  status: string;
  budgetState: string | null;
  reservedCredits: string | null;
  createdAt: string;
}

export interface UsagePage {
  items: UsageItem[];
  nextCursor: string | null;
}

/** Read-only call lookup (`GET /api/credits/calls/{call_id}`). */
export interface CallRecord {
  taskId: string;
  callId: string;
  status: CallStatusValue;
  netCredits: string | null;
}

/** Minimal pending tuple persisted by main (no prompt, path, token or key). */
export interface PendingCallTuple {
  userId: string | null;
  appId: string;
  taskId: string;
  callId: string;
  startedAt: number;
  lastStatus: string;
}

/** Activity payload sent to `POST /api/apps/activity`. */
export interface ActivityEvent {
  eventId: string;
  eventType: ActivityEventType;
  taskId?: string;
  occurredAt?: string;
}

/** Fields the user acknowledges after seeing a quote. */
export interface BudgetAck {
  quoteId: string;
  pricingVersion: number;
  ackQuota: number;
}

/**
 * Cumulative task budget the user explicitly confirms before a paid local tool
 * starts. It is not derivable from a single quote: every loopback model call
 * of the task must stay inside this limit.
 */
export interface TaskBudgetAck {
  taskId: string;
  /** User-confirmed cumulative credit ceiling, decimal string (e.g. "20" or "5.5"). */
  maxCredits: string;
  confirmed: true;
}

/** Non-negative decimal credit amount with at most 16 integer and 6 fractional digits. */
export const CREDIT_AMOUNT_PATTERN = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,6})?$/;

/** A positive decimal credit amount accepted as a task budget ceiling. */
export function isValidCreditAmount(value: unknown): value is string {
  if (typeof value !== "string" || !CREDIT_AMOUNT_PATTERN.test(value)) return false;
  return /[1-9]/.test(value);
}

/** Validate an untrusted task-budget confirmation from IPC or options. */
export function normalizeTaskBudgetAck(value: unknown): TaskBudgetAck | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.confirmed !== true) return null;
  if (!isValidCallId(record.taskId)) return null;
  if (!isValidCreditAmount(record.maxCredits)) return null;
  return { taskId: record.taskId, maxCredits: record.maxCredits, confirmed: true };
}

/** Request for `window.octopDesktopBilling.quote`. */
export interface BillingQuoteRequest {
  taskId?: string;
  callId?: string;
  model?: string;
  maxTokens?: number;
  messages: LlmMessage[];
}

/** Request for `window.octopDesktopBilling.complete`. */
export interface BillingCompleteRequest {
  taskId: string;
  callId: string;
  model?: string;
  messages: LlmMessage[];
  maxTokens?: number;
  stream?: boolean;
  reasoningEffort?: string;
  budget?: BudgetAck;
  /** Abort an in-flight completion with this callId (same channel, no charge). */
  cancel?: boolean;
}

/** Successful completion outcome. */
export interface BillingResultOutcome {
  kind: "result";
  taskId: string;
  callId: string;
  content: string;
  thinking: string;
  finishReason: string | null;
  billingStatus: string;
  usage: Record<string, unknown> | null;
}

/** HTTP 202 replay / status-only outcome: no answer body is implied. */
export interface BillingStatusOutcome {
  kind: "status";
  taskId: string;
  callId: string;
  billingStatus: string;
}

/** The submission ended without a trustworthy terminal answer. */
export interface BillingUnknownOutcome {
  kind: "unknown";
  taskId: string;
  callId: string;
  reason: "stream_eof" | "network" | "timeout" | "aborted";
  billingStatus: string | null;
}

export type BillingCompleteOutcome =
  | BillingResultOutcome
  | BillingStatusOutcome
  | BillingUnknownOutcome;

/** Structured failure shared by every billing IPC method. */
export interface BillingFailure {
  ok: false;
  code: string;
  status: number | null;
  message: string;
  retryable: boolean;
  /** Present on completion failures when the call may have reached billing. */
  billingUncertain?: boolean;
  taskId?: string;
  callId?: string;
  /** Structured budget snapshot, when the server supplied one. */
  budget?: Record<string, unknown>;
  /** Local pending tuple from the main-process registry, when known. */
  local?: PendingCallTuple | null;
}

export type BillingResponse<T extends object> = ({ ok: true } & T) | BillingFailure;

export interface BillingConfigResult {
  config: LlmConfig;
  capabilities: string[];
  reserveCapable: boolean;
}

export interface BillingBalanceResult {
  balance: CreditsBalance;
  capabilities: string[];
  /** Reconcile-only pending tuples restored after a restart or left unresolved. */
  pending: PendingCallTuple[];
}

export interface BillingQuoteResult {
  quote: BudgetQuote;
  taskId: string;
  callId: string;
  model: string;
}

export interface BillingCompleteResult {
  outcome: BillingCompleteOutcome;
}

export interface BillingCallStatusResult {
  call: CallRecord;
  local: PendingCallTuple | null;
}

export interface BillingUsageRequest {
  cursor?: string;
  limit?: number;
}

/** Bounded polling helper input for pending/review calls. */
export const PENDING_POLL_INTERVAL_MS = 3_000;
export const PENDING_POLL_MAX_ATTEMPTS = 10;

/** Paired metadata attached to business results for the UI billing row. */
export interface BillingCallInfo {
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
}

/** Pure helpers shared by main validation and renderer display. */

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export function isValidCallId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function isUuidLike(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

export const LLM_MESSAGE_LIMIT = 64;
export const LLM_MESSAGE_CONTENT_LIMIT = 200_000;
export const LLM_MESSAGES_TOTAL_LIMIT = 400_000;
export const LLM_MAX_TOKENS_LIMIT = 1_048_576;
export const LLM_REASONING_EFFORT_LIMIT = 32;

/**
 * Validate and normalize chat messages coming from the renderer or a local
 * tool. Returns null when the payload is outside the allowed bounds; the
 * caller must refuse the request instead of truncating it.
 */
export function normalizeMessages(value: unknown): LlmMessage[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > LLM_MESSAGE_LIMIT) return null;
  let total = 0;
  const normalized: LlmMessage[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const entry = raw as Record<string, unknown>;
    const role = entry.role;
    if (role !== "system" && role !== "developer" && role !== "user" && role !== "assistant") {
      return null;
    }
    const content = entry.content;
    if (typeof content === "string") {
      if (content.length > LLM_MESSAGE_CONTENT_LIMIT) return null;
      total += content.length;
      normalized.push({ role, content });
      continue;
    }
    if (!Array.isArray(content) || content.length === 0 || content.length > 32) return null;
    const parts: Array<Record<string, unknown>> = [];
    for (const part of content) {
      if (!part || typeof part !== "object" || Array.isArray(part)) return null;
      const serialized = JSON.stringify(part);
      if (typeof serialized !== "string" || serialized.length > LLM_MESSAGE_CONTENT_LIMIT) return null;
      total += serialized.length;
      parts.push(part as Record<string, unknown>);
    }
    normalized.push({ role, content: parts });
  }
  return total <= LLM_MESSAGES_TOTAL_LIMIT ? normalized : null;
}

/** JSON-stable hash input for message equality (not a security boundary). */
export function messagesFingerprint(messages: LlmMessage[]): string {
  return JSON.stringify(messages.map((message) => [message.role, message.content]));
}

/** Normalize an optional positive integer max_tokens, or null when invalid. */
export function normalizeMaxTokens(value: unknown): number | null | "invalid" {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) return "invalid";
  if (value < 1 || value > LLM_MAX_TOKENS_LIMIT) return "invalid";
  return value;
}

/** Validate an activity event payload; never accepts free-form text fields. */
export function normalizeActivityEvent(value: unknown): ActivityEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const eventId = raw.eventId;
  const eventType = raw.eventType;
  if (typeof eventId !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(eventId)) return null;
  if (!isActivityEventType(eventType)) return null;
  const event: ActivityEvent = { eventId, eventType };
  if (raw.taskId !== undefined) {
    if (!isValidCallId(raw.taskId)) return null;
    event.taskId = raw.taskId;
  }
  if (raw.occurredAt !== undefined) {
    if (typeof raw.occurredAt !== "string" || !isRfc3339(raw.occurredAt)) return null;
    event.occurredAt = raw.occurredAt;
  }
  return event;
}

export function isRfc3339(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return false;
  }
  const time = Date.parse(value);
  return Number.isFinite(time);
}

/** Minimal shape of the versioned preload bridge exposed to the renderer. */
export interface OctopDesktopBillingBridge {
  version: 1;
  getLlmConfig(token: string): Promise<BillingResponse<BillingConfigResult>>;
  getBalance(token: string): Promise<BillingResponse<BillingBalanceResult>>;
  quote(token: string, request: BillingQuoteRequest): Promise<BillingResponse<BillingQuoteResult>>;
  complete(token: string, request: BillingCompleteRequest): Promise<BillingResponse<BillingCompleteResult>>;
  getCallStatus(token: string, callId: string): Promise<BillingResponse<BillingCallStatusResult>>;
  listUsage(token: string, request?: BillingUsageRequest): Promise<BillingResponse<UsagePage>>;
  reportActivity(token: string, event: ActivityEvent): Promise<BillingResponse<{ accepted: true }>>;
}
