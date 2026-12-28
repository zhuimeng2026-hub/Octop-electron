/**
 * Structured Octop error parsing shared by the billing main-process modules.
 * The backend envelope is `{ "error": { "code", "message", "details" } }`;
 * SSE error events use `{ "code", "detail", "details" }`. Never log body raw.
 */

export interface ParsedErrorEnvelope {
  code: string | null;
  message: string | null;
  details: Record<string, unknown> | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Parse a non-2xx body without assuming it is JSON (proxy errors are HTML). */
export function parseErrorEnvelopeText(text: string): ParsedErrorEnvelope {
  const trimmed = text.trim();
  if (!trimmed) return { code: null, message: null, details: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { code: null, message: null, details: null };
  }
  return parseErrorEnvelopeValue(parsed);
}

/** Parse an already-decoded error payload (JSON body or SSE data). */
export function parseErrorEnvelopeValue(value: unknown): ParsedErrorEnvelope {
  const top = asRecord(value);
  if (!top) return { code: null, message: null, details: null };
  const nested = asRecord(top.error);
  const source = nested ?? top;
  const codeRaw = source.code;
  const messageRaw = source.message ?? source.detail;
  const detailsRaw = asRecord(source.details);
  return {
    code: typeof codeRaw === "string" && codeRaw.trim() ? codeRaw.trim() : null,
    message: typeof messageRaw === "string" ? messageRaw.trim().slice(0, 500) : null,
    details: detailsRaw,
  };
}

/** One stable failure shape the preload bridge can always render. */
export class OctopBillingError extends Error {
  readonly code: string;
  readonly status: number | null;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | null;

  constructor(
    code: string,
    message: string,
    status: number | null = null,
    options: { retryable?: boolean; details?: Record<string, unknown> | null } = {},
  ) {
    super(message);
    this.name = "OctopBillingError";
    this.code = code;
    this.status = status;
    this.retryable = options.retryable ?? false;
    this.details = options.details ?? null;
  }
}

/** Human-safe generic message for a structured code (never echoes server prose). */
export function billingMessageFor(code: string): string {
  switch (code) {
    case "AUTH_REQUIRED":
    case "AUTH_FAILED":
      return "登录状态已失效，请重新登录。";
    case "APP_ACCESS_DENIED":
      return "当前账号没有使用本应用的权限。";
    case "APP_ACCESS_EXPIRED":
      return "本应用的使用授权已到期，请联系管理员或重新授权。";
    case "CLIENT_UPGRADE_REQUIRED":
      return "当前客户端版本过旧，请升级后再使用付费功能。";
    case "RUNTIME_APP_SESSION_REQUIRED":
      return "应用会话票据缺失或无效。";
    case "CREDIT_INSUFFICIENT":
      return "积分余额不足。";
    case "APP_QUOTA_EXHAUSTED":
      return "本应用的积分额度已用完。";
    case "CREDIT_BUDGET_RECONFIRM":
      return "费用估算已变化，请重新确认报价。";
    case "BILLING_UNAVAILABLE":
    case "RESERVE_UNSUPPORTED":
      return "积分计费暂不可用，已停止付费调用。";
    case "PENDING_STORE_FAILED":
      return "无法安全记录本次付费调用，已停止提交。";
    case "TASK_BUDGET_REQUIRED":
      return "尚未确认本次任务的累计积分预算，已关闭模型调用。";
    case "TASK_BUDGET_EXCEEDED":
      return "本次调用会超过已确认的任务累计积分预算，已阻止提交。";
    case "CREDIT_REVIEW":
      return "该笔调用正在核对中，请稍后查询结果。";
    case "RATE_LIMITED":
      return "请求过于频繁，请稍后再试。";
    case "CALL_NOT_FOUND":
      return "未找到该调用记录，账单状态不确定。";
    case "NETWORK_ERROR":
      return "网络异常，调用结果不确定，请查询账单状态。";
    case "TIMEOUT":
      return "请求超时，调用结果不确定，请查询账单状态。";
    case "CANCELLED":
      return "请求已取消。";
    case "MODEL_CONFIG_INVALID":
    case "MODEL_CONFIG_UNAVAILABLE":
      return "模型配置不可用或无效。";
    case "INVALID_REQUEST":
      return "请求参数无效。";
    case "CLIENT_UPGRADE_REQUIRED ":
      return "当前客户端版本过旧。";
    default:
      return "请求未能完成。";
  }
}
