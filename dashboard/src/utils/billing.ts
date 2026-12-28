/**
 * Small display helpers for the OCTOP-APP-1 billing surface.
 *
 * The renderer never computes charges: it only maps backend error codes and
 * billing statuses onto localized labels and short display ids.
 */

type Translate = (key: string) => string;

/** Backend error codes mapped to locale keys under `billing.error`. */
export const BILLING_ERROR_KEYS: Record<string, string> = {
  APP_ACCESS_DENIED: "billing.error.accessDenied",
  APP_ACCESS_EXPIRED: "billing.error.accessExpired",
  CLIENT_UPGRADE_REQUIRED: "billing.error.upgradeRequired",
  RUNTIME_APP_SESSION_REQUIRED: "billing.error.sessionRequired",
  AUTH_FAILED: "billing.error.auth",
  AUTH_REQUIRED: "billing.error.auth",
  CREDIT_INSUFFICIENT: "billing.error.insufficient",
  APP_QUOTA_EXHAUSTED: "billing.error.insufficient",
  CREDIT_BUDGET_RECONFIRM: "billing.error.reconfirm",
  BILLING_UNAVAILABLE: "billing.error.unavailable",
  MODEL_CONFIG_UNAVAILABLE: "billing.error.unavailable",
  MODEL_CONFIG_INVALID: "billing.error.unavailable",
  RESERVE_UNSUPPORTED: "billing.error.unavailable",
  RATE_LIMITED: "billing.error.rateLimited",
  CREDIT_REVIEW: "billing.error.review",
  CREDIT_CONFLICT: "billing.error.review",
  NETWORK_ERROR: "billing.error.network",
  TIMEOUT: "billing.error.network",
  CANCELLED: "billing.error.cancelled",
  CALL_NOT_FOUND: "billing.error.notFound",
  NOT_FOUND: "billing.error.notFound",
  INVALID_REQUEST: "billing.error.invalid",
  UNTRUSTED_SENDER: "billing.error.unknown",
  INTERNAL: "billing.error.unknown",
};

/** Localized explanation for a structured billing error code. */
export function billingErrorText(
  t: Translate,
  code: string | null | undefined,
  fallback?: string,
): string {
  const key = code ? BILLING_ERROR_KEYS[code] : undefined;
  if (key) return t(key);
  const trimmed = fallback?.trim();
  if (trimmed) return trimmed;
  return t("billing.error.unknown");
}

const BILLING_STATUS_KEYS: Record<string, string> = {
  payment_required: "billing.status.payment_required",
  insufficient: "billing.status.insufficient",
  unavailable: "billing.status.unavailable",
  processing: "billing.status.processing",
  pending: "billing.status.pending",
  review: "billing.status.review",
  settled: "billing.status.settled",
  uncharged: "billing.status.uncharged",
  refunded: "billing.status.refunded",
  failed: "billing.status.failed",
  unknown: "billing.status.unknown",
};

/** Locale key for a billing status reported by the backend or main. */
export function billingStatusKey(status: string | null | undefined): string {
  if (status && BILLING_STATUS_KEYS[status]) return BILLING_STATUS_KEYS[status];
  return "billing.status.unknown";
}

/** Ant Design tag colour for a billing status. */
export function billingStatusColor(status: string | null | undefined): string {
  switch (status) {
    case "settled":
      return "green";
    case "failed":
    case "insufficient":
      return "red";
    case "payment_required":
      return "gold";
    case "pending":
    case "processing":
    case "review":
      return "orange";
    case "uncharged":
    case "refunded":
      return "default";
    default:
      return "default";
  }
}

/** True while a call still needs bounded reconciliation polling. */
export function isPendingBillingStatus(status: string | null | undefined): boolean {
  return status === "processing" || status === "pending" || status === "review";
}

/** Short, non-sensitive display form of a task / call id (never logged). */
export function shortCallId(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 10 ? value.slice(0, 8) + "…" : value;
}
