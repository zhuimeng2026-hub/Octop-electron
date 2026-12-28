/**
 * Cumulative per-task credit budget (V-R2).
 *
 * A task budget is confirmed by the user before a paid local tool starts. The
 * ledger holds, per verified owner + task, the confirmed ceiling and the sum of
 * the quotes already committed to model calls. Every loopback call must reserve
 * its quoted amount here first; a call that would push the task past the
 * confirmed ceiling is refused before any relay completion is sent.
 *
 * The shell-side ledger is intentionally conservative: a submitted call keeps
 * its quoted amount committed even when settlement later turns out cheaper.
 * The backend wallet/app reservation remains authoritative for the actual
 * charge; this ledger only enforces the user's cumulative authorization.
 */

import { CREDIT_AMOUNT_PATTERN } from "../../shared/billing-contract";

export interface TaskBudgetGrant {
  userId: string;
  taskId: string;
  maxCredits: string;
  committedCredits: string;
  confirmedAt: number;
  callsCommitted: number;
}

export interface TaskBudgetView {
  taskId: string;
  maxCredits: string;
  committedCredits: string;
  remainingCredits: string;
  confirmedAt: number;
  callsCommitted: number;
}

export interface TaskBudgetReservation {
  release(): void;
}

export type TaskBudgetReserveResult =
  | { ok: true; reservation: TaskBudgetReservation; remainingCredits: string; committedCredits: string }
  | { ok: false; reason: "exceeded" | "not_authorized" | "invalid_quote"; remainingCredits?: string; committedCredits?: string };

/** Parse a credit string into BigInt micro-credits (6 decimal places). */
function parseUnits(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!CREDIT_AMOUNT_PATTERN.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole + fraction.padEnd(6, "0"));
}

function formatUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / 1_000_000n;
  const fraction = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? "." + fraction : ""}`;
}

export class TaskBudgetLedger {
  private readonly grants = new Map<string, TaskBudgetGrant>();

  private key(userId: string, taskId: string): string {
    return `${userId}\u0000${taskId}`;
  }

  /** Create or re-confirm the ceiling for one owner's task. */
  authorize(userId: string, taskId: string, maxCredits: string, now: number): TaskBudgetGrant {
    const maxUnits = parseUnits(maxCredits);
    if (maxUnits === null || maxUnits <= 0n) throw new Error("invalid max credits");
    const key = this.key(userId, taskId);
    const existing = this.grants.get(key);
    if (existing) {
      const committed = parseUnits(existing.committedCredits) ?? 0n;
      if (maxUnits < committed) throw new Error("max credits below committed amount");
      existing.maxCredits = formatUnits(maxUnits);
      existing.confirmedAt = now;
      this.prune(now);
      return { ...existing };
    }
    const grant: TaskBudgetGrant = {
      userId,
      taskId,
      maxCredits: formatUnits(maxUnits),
      committedCredits: "0",
      confirmedAt: now,
      callsCommitted: 0,
    };
    this.grants.set(key, grant);
    this.prune(now);
    return { ...grant };
  }

  view(userId: string, taskId: string): TaskBudgetView | null {
    const grant = this.grants.get(this.key(userId, taskId));
    if (!grant) return null;
    const max = parseUnits(grant.maxCredits) ?? 0n;
    const committed = parseUnits(grant.committedCredits) ?? 0n;
    const remaining = max > committed ? max - committed : 0n;
    return {
      taskId: grant.taskId,
      maxCredits: grant.maxCredits,
      committedCredits: formatUnits(committed),
      remainingCredits: formatUnits(remaining),
      confirmedAt: grant.confirmedAt,
      callsCommitted: grant.callsCommitted,
    };
  }

  /** Atomically check and reserve one call's quoted credits against the ceiling. */
  reserve(userId: string, taskId: string, estimatedCredits: string): TaskBudgetReserveResult {
    const grant = this.grants.get(this.key(userId, taskId));
    if (!grant) return { ok: false, reason: "not_authorized" };
    const amount = parseUnits(estimatedCredits);
    if (amount === null) return { ok: false, reason: "invalid_quote" };
    const max = parseUnits(grant.maxCredits) ?? 0n;
    const committed = parseUnits(grant.committedCredits) ?? 0n;
    if (committed + amount > max) {
      const remaining = max > committed ? max - committed : 0n;
      return {
        ok: false,
        reason: "exceeded",
        remainingCredits: formatUnits(remaining),
        committedCredits: formatUnits(committed),
      };
    }
    const next = committed + amount;
    grant.committedCredits = formatUnits(next);
    grant.callsCommitted += 1;
    let released = false;
    const reservation: TaskBudgetReservation = {
      release: () => {
        if (released) return;
        released = true;
        const current = this.grants.get(this.key(userId, taskId));
        if (!current) return;
        const nowCommitted = parseUnits(current.committedCredits) ?? 0n;
        const reduced = nowCommitted > amount ? nowCommitted - amount : 0n;
        current.committedCredits = formatUnits(reduced);
        if (current.callsCommitted > 0) current.callsCommitted -= 1;
      },
    };
    const remaining = max > next ? max - next : 0n;
    return { ok: true, reservation, remainingCredits: formatUnits(remaining), committedCredits: formatUnits(next) };
  }

  clearAll(): void {
    this.grants.clear();
  }

  clearUser(userId: string): void {
    const prefix = `${userId}\u0000`;
    for (const key of [...this.grants.keys()]) {
      if (key.startsWith(prefix)) this.grants.delete(key);
    }
  }

  /** Bound memory: drop grants older than 24h that have no committed credits. */
  private prune(now: number): void {
    const ttl = 24 * 60 * 60 * 1000;
    for (const [key, grant] of this.grants) {
      if (now - grant.confirmedAt <= ttl) continue;
      if ((parseUnits(grant.committedCredits) ?? 0n) === 0n) this.grants.delete(key);
    }
  }
}
