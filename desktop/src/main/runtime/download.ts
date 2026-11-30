/**
 * Runtime shard readiness + install-path helpers.
 *
 * Kept separate from `manager.ts` so the readiness probe has no dependency on
 * the network stack — `index.ts` imports `runtimeReady` for fast startup checks
 * without pulling in the shard downloader.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeManifest } from "./types";

/** State written by the component installer at `<cacheDir>/state.json`. */
interface ShardState {
  version: string;
  parts: Record<string, { expected: string; sha256: string; size: number; at: string }>;
}

export function runtimeCacheDir(octopHome: string): string {
  return join(octopHome, "runtime-shards");
}

export function runtimeInstallRoot(octopHome: string): string {
  return join(octopHome, "runtime");
}

export function manifestPath(octopHome: string): string {
  return join(runtimeCacheDir(octopHome), "manifest.json");
}

/** Read a cached manifest if one was saved during a previous install. */
export function readCachedManifest(octopHome: string): RuntimeManifest | null {
  const path = manifestPath(octopHome);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as RuntimeManifest;
  } catch {
    return null;
  }
}

/**
 * True when every required shard has a completed install record.
 *
 * The manager's own snapshot is authoritative; this function is the cheap,
 * synchronous check used on startup. It never throws on a missing/corrupt
 * state file — a bad state simply reports "not ready".
 */
export function runtimeReady(octopHome: string, manifest?: RuntimeManifest | null): boolean {
  const statePath = join(runtimeCacheDir(octopHome), "state.json");
  if (!existsSync(statePath)) return false;
  let state: ShardState;
  try {
    state = JSON.parse(readFileSync(statePath, "utf8")) as ShardState;
  } catch {
    return false;
  }
  const resolved = manifest ?? readCachedManifest(octopHome);
  const required = (resolved?.parts ?? []).filter((part) => part.required);
  if (required.length === 0) return false;
  return required.every((part) => Boolean(state.parts?.[part.id]));
}
