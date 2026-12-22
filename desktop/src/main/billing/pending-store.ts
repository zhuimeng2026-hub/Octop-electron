import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import {
  OCTOP_APP_ID,
  isValidCallId,
  type PendingCallTuple,
} from "../../shared/billing-contract";

export interface PendingCallStoreOptions {
  filePath: string;
  /** How long a pending tuple is kept before it is pruned. */
  ttlMs?: number;
  clock?: () => number;
  onError?: (message: string) => void;
}

export interface PendingOwnerFilter {
  userId: string;
  appId?: string;
}

export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

function sanitizeTuple(raw: unknown): PendingCallTuple | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (!isValidCallId(record.taskId) || !isValidCallId(record.callId)) return null;
  if (typeof record.startedAt !== "number" || !Number.isFinite(record.startedAt)) return null;
  if (typeof record.lastStatus !== "string") return null;
  const appId =
    typeof record.appId === "string" && record.appId.trim() ? record.appId.trim().slice(0, 64) : OCTOP_APP_ID;
  const userId =
    typeof record.userId === "string" && record.userId.trim() ? record.userId.trim().slice(0, 128) : null;
  return {
    userId,
    appId,
    taskId: record.taskId,
    callId: record.callId,
    startedAt: Math.trunc(record.startedAt),
    lastStatus: record.lastStatus.slice(0, 64),
  };
}

function normalizeTuple(tuple: PendingCallTuple): PendingCallTuple {
  if (!isValidCallId(tuple.taskId) || !isValidCallId(tuple.callId)) {
    throw new Error("invalid pending tuple identifiers");
  }
  return {
    userId: typeof tuple.userId === "string" && tuple.userId.trim() ? tuple.userId.trim().slice(0, 128) : null,
    appId: typeof tuple.appId === "string" && tuple.appId.trim() ? tuple.appId.trim().slice(0, 64) : OCTOP_APP_ID,
    taskId: tuple.taskId,
    callId: tuple.callId,
    startedAt: Math.trunc(tuple.startedAt),
    lastStatus: String(tuple.lastStatus).slice(0, 64),
  };
}

/**
 * Minimal main-process registry of paid calls that have been submitted.
 *
 * Only the identifiers, timestamps and last known billing status are stored:
 * no prompt, no answer, no file path, no token or key. After a crash or
 * restart the shell can query each call by its original call_id instead of
 * sending a second billable request.
 *
 * Writes are durable-before-submit: a mutation only becomes visible in memory
 * after a temporary file has been written, fsynced and atomically renamed over
 * the registry (V-R3). A write failure therefore rejects the caller instead of
 * being swallowed, and the caller must not send the paid request. A corrupt
 * file is quarantined as `<path>.corrupt-<timestamp>` and an empty registry is
 * started; if even the quarantine fails, loading fails closed.
 */
export class PendingCallStore {
  private readonly options: PendingCallStoreOptions;
  private readonly clock: () => number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, PendingCallTuple>();
  private loaded = false;
  private loading: Promise<void> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: PendingCallStoreOptions) {
    this.options = options;
    this.clock = options.clock ?? Date.now;
    this.ttlMs = options.ttlMs ?? PENDING_TTL_MS;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    if (this.loading) return this.loading;
    this.loading = this.loadOnce().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async loadOnce(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.options.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.loaded = true;
        return;
      }
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const items =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as { items?: unknown }).items
          : Array.isArray(parsed)
            ? parsed
            : null;
      if (!Array.isArray(items)) throw new Error("pending registry shape invalid");
      for (const rawItem of items) {
        const tuple = sanitizeTuple(rawItem);
        if (tuple) this.entries.set(tuple.callId, tuple);
      }
    } catch (error) {
      // Corrupt registry: keep it for diagnosis instead of silently overwriting
      // it with the next write. If it cannot be moved aside, fail closed.
      const backup = `${this.options.filePath}.corrupt-${this.clock()}`;
      try {
        await rename(this.options.filePath, backup);
      } catch {
        this.options.onError?.(`pending store corrupt and could not be quarantined: ${error instanceof Error ? error.name : "unknown"}`);
        throw new Error("pending store corrupt");
      }
      this.entries.clear();
      this.options.onError?.("pending store corrupt; quarantined and started empty");
    }
    this.prune();
    this.loaded = true;
  }

  /** All tuples (main-internal recovery inspection; never returned to renderer). */
  list(): PendingCallTuple[] {
    this.prune();
    return [...this.entries.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  /**
   * Tuples belonging to one verified owner and application.
   *
   * Entries whose owner is unknown (`userId === null`) or belongs to another
   * account are never returned, so a switch from A to B cannot leak A's call
   * identifiers into B's balance response or pending UI (V-R1).
   */
  listFor(userId: string | null | undefined, appId: string = OCTOP_APP_ID): PendingCallTuple[] {
    if (typeof userId !== "string" || !userId.trim()) return [];
    const owner = userId.trim();
    this.prune();
    return [...this.entries.values()]
      .filter((entry) => entry.userId === owner && entry.appId === appId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((entry) => ({ ...entry }));
  }

  get(callId: string): PendingCallTuple | null {
    const entry = this.entries.get(callId);
    if (!entry) return null;
    if (this.expired(entry)) {
      this.entries.delete(callId);
      return null;
    }
    return { ...entry };
  }

  /** Owner-filtered lookup; unknown or foreign owners yield null. */
  getFor(
    callId: string,
    userId: string | null | undefined,
    appId: string = OCTOP_APP_ID,
  ): PendingCallTuple | null {
    if (typeof userId !== "string" || !userId.trim()) return null;
    const entry = this.get(callId);
    if (!entry) return null;
    if (entry.userId !== userId.trim() || entry.appId !== appId) return null;
    return entry;
  }

  /**
   * Durably record a submitted paid call.
   *
   * Resolves only after the registry was fsynced and atomically replaced; any
   * I/O failure rejects without changing the in-memory state, so the caller
   * can fail closed before sending the completion (V-R3).
   */
  async record(tuple: PendingCallTuple): Promise<void> {
    const normalized = normalizeTuple(tuple);
    await this.load();
    await this.mutate((draft) => {
      draft.set(normalized.callId, normalized);
    });
  }

  async updateStatus(
    callId: string,
    lastStatus: string,
    owner?: PendingOwnerFilter,
  ): Promise<void> {
    await this.load();
    if (owner && !this.matchesOwner(callId, owner)) return;
    await this.mutate((draft) => {
      const entry = draft.get(callId);
      if (entry) entry.lastStatus = lastStatus.slice(0, 64);
    });
  }

  async remove(callId: string, owner?: PendingOwnerFilter): Promise<void> {
    await this.load();
    if (owner && !this.matchesOwner(callId, owner)) return;
    await this.mutate((draft) => {
      draft.delete(callId);
    });
  }

  prune(): void {
    const now = this.clock();
    for (const [callId, entry] of this.entries) {
      if (now - entry.startedAt > this.ttlMs) this.entries.delete(callId);
    }
  }

  private expired(entry: PendingCallTuple): boolean {
    return this.clock() - entry.startedAt > this.ttlMs;
  }

  private matchesOwner(callId: string, owner: PendingOwnerFilter): boolean {
    const entry = this.entries.get(callId);
    if (!entry) return false;
    if (!owner.userId || entry.userId !== owner.userId) return false;
    const appId = owner.appId ?? OCTOP_APP_ID;
    return entry.appId === appId;
  }

  /** Serialize mutations; each commits in memory only after its durable write. */
  private mutate(change: (draft: Map<string, PendingCallTuple>) => void): Promise<void> {
    const run = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        const draft = new Map<string, PendingCallTuple>();
        for (const [callId, entry] of this.entries) draft.set(callId, { ...entry });
        change(draft);
        const now = this.clock();
        for (const [callId, entry] of draft) {
          if (now - entry.startedAt > this.ttlMs) draft.delete(callId);
        }
        await this.writeSnapshot(draft);
        this.entries.clear();
        for (const [callId, entry] of draft) this.entries.set(callId, entry);
      });
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async writeSnapshot(entries: Map<string, PendingCallTuple>): Promise<void> {
    const payload = JSON.stringify(
      {
        version: 1,
        items: [...entries.values()].map((entry) => ({
          userId: entry.userId,
          appId: entry.appId,
          taskId: entry.taskId,
          callId: entry.callId,
          startedAt: entry.startedAt,
          lastStatus: entry.lastStatus,
        })),
      },
      null,
      2,
    );
    const target = this.options.filePath;
    const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await mkdir(dirname(target), { recursive: true });
      const handle = await open(temporary, "w");
      try {
        await handle.writeFile(payload + "\n", "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, target);
      await this.syncDirectory(dirname(target));
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      this.options.onError?.(`pending store write failed: ${error instanceof Error ? error.name : "unknown"}`);
      throw error;
    }
  }

  /** Best-effort directory fsync; Windows does not allow opening a directory. */
  private async syncDirectory(dir: string): Promise<void> {
    try {
      const handle = await open(dir, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch {
      // Platform does not support directory fsync; the rename is still atomic.
    }
  }
}
