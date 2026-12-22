/**
 * Billing ledger for T-008 B2 — the no-double-charge guard.
 *
 * Rules from the contract, in the order they are enforced:
 * - the dedup key (account/project/episode/scene/step/input-version) is
 *   persisted BEFORE the supplier request is sent;
 * - a timeout is reconciled by the supplier task id — never blindly retried;
 * - identical inputs reuse the cached output instead of paying again;
 * - quotes unknown remain `null` (never "free"), and estimates/actuals are
 *   aggregated per scene, episode and series.
 *
 * In simulation every amount is 0 with `quoted: null` semantics preserved at
 * the project level: the ledger stores what a real adapter WOULD bill so the
 * aggregation code is exercised, but the fake adapters never spend money.
 */

import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "../storage/atomic-write";
import { logDrama } from "./drama-log";

/** One ledger entry, keyed by the stable dedup key. */
export interface BillingEntry {
  dedupKey: string;
  account: string;
  projectId: string;
  episodeId: string;
  sceneId: string;
  step: string;
  inputVersion: string;
  /** Supplier task id, used to reconcile a timeout before any retry. */
  supplierTaskId: string | null;
  /** Simulated/actual amount. `null` = unknown, never free. */
  amount: number | null;
  currency: string;
  /** Cached output id for an identical input. */
  outputId: string | null;
  state: "reserved" | "confirmed" | "reconciling" | "failed";
  createdAt: number;
  updatedAt: number;
}

/** Aggregated cost for a scene, episode or series. */
export interface CostAggregate {
  quoted: number | null;
  actual: number | null;
  entries: number;
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "unnamed";
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

export class BillingLedger {
  private readonly root: string;
  /** In-memory cache of reserved keys per account, refreshed from disk on demand. */
  private readonly loaded = new Map<string, Map<string, BillingEntry>>();

  constructor(root: string) {
    this.root = join(root, "micro-drama", "billing");
  }

  private accountDir(account: string): string {
    return join(this.root, safeName(account));
  }

  private entryPath(account: string, dedupKey: string): string {
    return join(this.accountDir(account), `${safeName(dedupKey)}.json`);
  }

  private async index(account: string): Promise<Map<string, BillingEntry>> {
    const cached = this.loaded.get(account);
    if (cached) return cached;
    const map = new Map<string, BillingEntry>();
    let names: string[];
    try {
      names = await readdir(this.accountDir(account));
    } catch (error) {
      if (!isEnoent(error)) {
        logDrama("error", "billing.ledger_dir_failed", error);
      }
      this.loaded.set(account, map);
      return map;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const entry = JSON.parse(await readFile(join(this.accountDir(account), name), "utf8")) as BillingEntry;
        map.set(entry.dedupKey, entry);
      } catch (error) {
        logDrama("error", "billing.ledger_entry_corrupt", error, { file: name });
        continue;
      }
    }
    this.loaded.set(account, map);
    return map;
  }

  /**
   * Reserve a dedup key by writing it to disk BEFORE the caller sends anything.
   * Returns the existing entry when the key was already reserved — the caller
   * must then reconcile, not charge again.
   */
  async reserve(entry: Omit<BillingEntry, "createdAt" | "updatedAt" | "state">): Promise<{
    entry: BillingEntry;
    fresh: boolean;
  }> {
    const index = await this.index(entry.account);
    const existing = index.get(entry.dedupKey);
    if (existing) {
      logDrama("info", "billing.reserve_hit", undefined, {
        project_id: entry.projectId,
        episode_id: entry.episodeId,
        scene_id: entry.sceneId,
        step: entry.step,
        existing_state: existing.state,
      });
      return { entry: existing, fresh: false };
    }
    const now = Date.now();
    const record: BillingEntry = { ...entry, state: "reserved", createdAt: now, updatedAt: now };
    await mkdir(this.accountDir(entry.account), { recursive: true });
    await writeFileAtomic(this.entryPath(entry.account, entry.dedupKey), JSON.stringify(record, null, 2));
    index.set(entry.dedupKey, record);
    logDrama("info", "billing.reserved", undefined, {
      project_id: entry.projectId,
      episode_id: entry.episodeId,
      scene_id: entry.sceneId,
      step: entry.step,
    });
    return { entry: record, fresh: true };
  }

  /** Confirm a reservation after a successful (simulated) call. */
  async confirm(account: string, dedupKey: string, supplierTaskId: string, amount: number | null, outputId: string): Promise<BillingEntry> {
    const index = await this.index(account);
    const entry = index.get(dedupKey);
    if (!entry) {
      logDrama("error", "billing.confirm_missing", undefined, {
        dedup_key: dedupKey.slice(0, 16),
      });
      throw new Error(`billing entry ${dedupKey} not found`);
    }
    entry.state = "confirmed";
    entry.supplierTaskId = supplierTaskId;
    entry.amount = amount;
    entry.outputId = outputId;
    entry.updatedAt = Date.now();
    await writeFileAtomic(this.entryPath(account, dedupKey), JSON.stringify(entry, null, 2));
    return entry;
  }

  /**
   * Mark a reserved entry as reconciling after a timeout. The caller then
   * queries the supplier by task id; a blind retry is never issued here.
   */
  async beginReconcile(account: string, dedupKey: string, supplierTaskId: string | null): Promise<void> {
    const index = await this.index(account);
    const entry = index.get(dedupKey);
    if (!entry) {
      logDrama("warn", "billing.reconcile_missing", undefined, {
        dedup_key: dedupKey.slice(0, 16),
      });
      return;
    }
    entry.state = "reconciling";
    if (supplierTaskId) entry.supplierTaskId = supplierTaskId;
    entry.updatedAt = Date.now();
    await writeFileAtomic(this.entryPath(account, dedupKey), JSON.stringify(entry, null, 2));
    logDrama("warn", "billing.reconciling", undefined, {
      project_id: entry.projectId,
      episode_id: entry.episodeId,
      scene_id: entry.sceneId,
      supplier_task_id: supplierTaskId ?? "none",
    });
  }

  /** Cached output for an identical input, when a previous call succeeded. */
  async cachedOutput(account: string, dedupKey: string): Promise<string | null> {
    const index = await this.index(account);
    const entry = index.get(dedupKey);
    return entry?.state === "confirmed" ? entry.outputId : null;
  }

  /** Aggregate cost by a prefix of the dedup dimensions. */
  async aggregate(account: string, scope: { projectId?: string; episodeId?: string; sceneId?: string }): Promise<CostAggregate> {
    const index = await this.index(account);
    const entries = [...index.values()].filter((e) =>
      (!scope.projectId || e.projectId === scope.projectId) &&
      (!scope.episodeId || e.episodeId === scope.episodeId) &&
      (!scope.sceneId || e.sceneId === scope.sceneId),
    );
    const quoted = entries.some((e) => e.amount === null) ? null : entries.reduce((n, e) => n + (e.amount ?? 0), 0);
    const actual = quoted;
    return { quoted, actual, entries: entries.length };
  }
}
