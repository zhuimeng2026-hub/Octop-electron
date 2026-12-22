import type { LlmMessage } from "../../shared/billing-contract";

/** One chat completion the planners ask the shell to run through the relay. */
export interface LlmCompletionRequest {
  messages: LlmMessage[];
  /** Output token cap; clamped by the shell to the quoted/config limit. */
  maxTokens?: number;
  /** Upper bound the planner is willing to wait. */
  timeoutMs?: number;
  /** Relaxed label used only for sanitized main-side logs. */
  purpose?: string;
}

/** Result of one completion through the main-process billing relay. */
export type LlmCompletionResult =
  | {
      ok: true;
      content: string;
      finishReason: string | null;
      billingStatus: string;
    }
  | {
      ok: false;
      /** Stable failure code (budget, auth, network, pending, ...). */
      code: string;
      /** Human-safe message; never model output or raw server prose. */
      message: string;
      billingStatus?: string;
      billingUncertain?: boolean;
    };

export type LlmCompleter = (request: LlmCompletionRequest) => Promise<LlmCompletionResult>;

/**
 * What a local planner receives instead of an upstream base URL and key.
 *
 * The model id has already been validated against `GET /api/llm/config`; the
 * completer runs the whole quote/reserve/complete lifecycle in main, so the
 * planner module never sees a token, a ticket or a credential.
 */
export interface LlmCallCredentials {
  model: string;
  complete: LlmCompleter;
}
