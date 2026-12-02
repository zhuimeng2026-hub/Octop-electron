/**
 * Dashboard hot-update manager (§6.2): check → download → verify → extract →
 * atomically activate. It owns no window and no protocol; `index.ts` calls it
 * once after boot and the settings page calls `checkNow()` on demand.
 *
 * Two invariants drive every branch in this file:
 *   1. a failure never propagates to the caller's boot path (§8 铁律);
 *   2. a failure never leaves a half-activated version behind — the next start
 *      is then guaranteed to have something to load.
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DashboardDownloadError, downloadVerified, type DashboardFetch } from "./download";
import { DashboardExtractError, extractDashboardZip, measureTree } from "./extract";
import {
  manifestPlatform,
  manifestUrl,
  parseManifest,
  type DashboardManifest,
  type ManifestRejection,
} from "./manifest";
import {
  DEFAULT_CHANNEL,
  activate,
  autoCheckSuspended,
  readState,
  recordFailure,
  versionDir,
  writeState,
  type DashboardState,
  type DashboardVersionRecord,
} from "./state";

/** Once per day unless the user asks explicitly (§10). */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Delay after boot before the first automatic check (§10). */
export const INITIAL_CHECK_DELAY_MS = 30_000;

/** Why a check ended the way it did. `error` never reaches the user (§8). */
export type CheckOutcome =
  | { status: "disabled" }
  | { status: "suspended" }
  | { status: "not-due" }
  | { status: "up-to-date"; version: string | null }
  | { status: "updated"; version: string }
  | { status: "contract-mismatch"; detail: string }
  | { status: "failed"; detail: string }
  | { status: "error"; detail: string };

export interface DashboardUpdateManagerOptions {
  /** `<OCTOP_HOME>/dashboard`. */
  root: string;
  /** Backend the shell already talks to (Q1). */
  backendBase: string;
  /** `SHELL_CONTRACT_VERSION` of the running shell. */
  contractVersion: number;
  channel?: string;
  /** Injected for tests; defaults to the global `fetch`. */
  fetchImpl?: DashboardFetch;
  log?: (line: string) => void;
  /** Time source, so the 24 h window is testable. */
  now?: () => Date;
  autoUpdate?: boolean;
}

export class DashboardUpdateManager {
  private readonly root: string;
  private readonly backendBase: string;
  private readonly contractVersion: number;
  private readonly channel: string;
  private readonly fetchImpl: DashboardFetch;
  private readonly log: (line: string) => void;
  private readonly now: () => Date;
  private readonly autoUpdate: boolean;
  private inFlight: Promise<CheckOutcome> | null = null;

  constructor(options: DashboardUpdateManagerOptions) {
    this.root = options.root;
    this.backendBase = options.backendBase;
    this.contractVersion = options.contractVersion;
    this.channel = options.channel ?? DEFAULT_CHANNEL;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.log = options.log ?? (() => undefined);
    this.now = options.now ?? (() => new Date());
    this.autoUpdate = options.autoUpdate ?? true;
  }

  /**
   * The automatic entry point: respects the kill switch, the 24 h window and
   * the consecutive-failure cut-off. Never throws.
   */
  async autoCheck(): Promise<CheckOutcome> {
    if (!this.autoUpdate) return { status: "disabled" };
    const state = readState(this.root);
    if (state && autoCheckSuspended(state)) {
      this.log("dashboard update: suspended after repeated failures");
      return { status: "suspended" };
    }
    const last = state?.lastCheckAt ? Date.parse(state.lastCheckAt) : Number.NaN;
    if (Number.isFinite(last) && this.now().getTime() - last < CHECK_INTERVAL_MS) {
      return { status: "not-due" };
    }
    return this.checkNow();
  }

  /** User-initiated check: bypasses the interval and the failure cut-off (§10). */
  checkNow(): Promise<CheckOutcome> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.run().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async run(): Promise<CheckOutcome> {
    try {
      return await this.runUnsafe();
    } catch (err) {
      // The boot path awaits nothing here, but a settings-page click does: the
      // contract is that this promise resolves, always.
      this.log(`dashboard update: unexpected error: ${String(err)}`);
      return { status: "error", detail: String(err) };
    }
  }

  private async runUnsafe(): Promise<CheckOutcome> {
    const state = readState(this.root);
    const channel = state?.channel ?? this.channel;
    const current = state?.active?.version ?? null;

    const url = manifestUrl(this.backendBase, {
      channel,
      platform: manifestPlatform(),
      contract: this.contractVersion,
      current,
    });

    let body: unknown;
    try {
      const response = await this.fetchImpl(url, { cache: "no-store" });
      if (!response.ok) {
        // 404 / 5xx: nothing to do, and nothing to remember as a failure (§8).
        this.log(`dashboard update: manifest HTTP ${response.status} — skipped`);
        this.rememberCheck(state, channel);
        return { status: "up-to-date", version: current };
      }
      body = await response.json();
    } catch (err) {
      this.log(`dashboard update: manifest unavailable (${String(err)}) — skipped`);
      this.rememberCheck(state, channel);
      return { status: "up-to-date", version: current };
    }

    const parsed = parseManifest(body, { shellContract: this.contractVersion, current, channel });
    if (!parsed.ok) return this.reject(parsed.reason, parsed.detail);
    if (parsed.outdated) {
      this.log(`dashboard update: up-to-date (${parsed.manifest.version} <= ${current ?? "none"})`);
      this.rememberCheck(state, channel);
      return { status: "up-to-date", version: parsed.manifest.version };
    }

    return this.install(parsed.manifest, state, channel);
  }

  private reject(reason: ManifestRejection, detail: string): CheckOutcome {
    if (reason === "contract-mismatch") {
      // Not a failure: the bundle is fine, this shell is too old (§7). It must
      // surface in the settings page, so it is *not* counted as a failure.
      this.log(`dashboard update: ${detail}`);
      return { status: "contract-mismatch", detail };
    }
    this.log(`dashboard update: manifest rejected (${reason}) ${detail}`);
    return { status: "failed", detail };
  }

  /** Download, verify, extract, activate — never throws (§8 铁律). */
  private async install(
    manifest: DashboardManifest,
    state: DashboardState | null,
    channel: string,
  ): Promise<CheckOutcome> {
    mkdirSync(this.root, { recursive: true });
    const zipPath = join(this.root, `.download-${manifest.version}.zip`);
    const staging = join(this.root, `.staging-${manifest.version}`);
    const dest = versionDir(this.root, channel, manifest.version);

    const fail = (detail: string): CheckOutcome => {
      rmSync(zipPath, { force: true });
      rmSync(staging, { recursive: true, force: true });
      try {
        writeState(this.root, recordFailure(readState(this.root) ?? state, channel, this.now()));
      } catch {
        // Losing one failure count only delays the cut-off by one attempt.
      }
      this.log(`dashboard update: ${detail}`);
      return { status: "failed", detail };
    };

    try {
      rmSync(zipPath, { force: true });
      await downloadVerified(manifest.zip.url, zipPath, this.fetchImpl, { sha256: manifest.zip.sha256 });
    } catch (err) {
      if (err instanceof DashboardDownloadError) {
        return fail(err.reason === "sha256" ? `sha256 mismatch: ${err.message}` : err.message);
      }
      return fail(String(err));
    }

    try {
      rmSync(staging, { recursive: true, force: true });
      extractDashboardZip(zipPath, staging);
    } catch (err) {
      if (err instanceof DashboardExtractError) {
        return fail(
          err.reason === "unsafe-entry" ? `unsafe entry: ${err.message}` : err.message,
        );
      }
      return fail(String(err));
    }
    rmSync(zipPath, { force: true });

    // Verify the extracted tree before it can ever be activated (§6.2).
    if (!existsSync(join(staging, "index.html"))) {
      return fail("staging verification failed: no index.html");
    }
    const measured = measureTree(staging);
    if (measured.files < 1) return fail("staging verification failed: empty bundle");

    // Pin this build's identity so the next boot can re-check the contract.
    try {
      writeFileSync(
        join(staging, "build-info.json"),
        `${JSON.stringify(
          { version: manifest.version, contractVersion: this.contractVersion, builtAt: this.now().toISOString() },
          null,
          2,
        )}\n`,
        "utf8",
      );
    } catch (err) {
      return fail(`staging verification failed: ${String(err)}`);
    }

    try {
      rmSync(dest, { recursive: true, force: true });
      mkdirSync(join(this.root, channel), { recursive: true });
      renameSync(staging, dest);
    } catch (err) {
      return fail(`activation failed: ${String(err)}`);
    }

    const record: DashboardVersionRecord = {
      version: manifest.version,
      contractVersion: this.contractVersion,
      activatedAt: this.now().toISOString(),
      source: manifest.zip.url,
    };
    try {
      writeState(this.root, activate(readState(this.root) ?? state, channel, record, this.now()));
    } catch (err) {
      rmSync(dest, { recursive: true, force: true });
      return fail(`activation failed: ${String(err)}`);
    }

    this.prune(channel, manifest.version);
    this.log(`dashboard update: activated ${manifest.version}`);
    return { status: "updated", version: manifest.version };
  }

  /**
   * Keep the active + previous versions, drop everything older (Q3).
   *
   * A directory that no longer has its `state.json` entry — a left-over from a
   * crash between rename and state write — counts as garbage and goes away.
   */
  private prune(channel: string, currentVersion: string): void {
    const state = readState(this.root);
    const keep = new Set<string>([currentVersion]);
    if (state?.previous?.version) keep.add(state.previous.version);
    const dir = join(this.root, channel);
    if (!existsSync(dir)) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (keep.has(name)) continue;
      const full = join(dir, name);
      try {
        if (!statSync(full).isDirectory()) continue;
        rmSync(full, { recursive: true, force: true });
      } catch {
        // A locked directory is not worth failing an otherwise good update.
      }
    }
  }

  private rememberCheck(state: DashboardState | null, channel: string): void {
    try {
      const base = state ?? readState(this.root);
      writeState(this.root, {
        ...(base ?? { schema: 1, channel, active: null, previous: null, consecutiveFailures: 0, lastCheckAt: null }),
        channel,
        lastCheckAt: this.now().toISOString(),
      });
    } catch {
      // Purely informational; the next boot simply checks again.
    }
  }
}
