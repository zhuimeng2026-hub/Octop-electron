/**
 * Electron wiring for the backend transport.
 *
 * Two Chromium sessions are involved:
 *
 * - ``octop-backend-direct`` — an in-memory session pinned to
 *   ``mode: "direct"``. The backend is the user's own service, so reaching it
 *   without the system proxy hop is the normal case; a machine whose proxy
 *   is ON otherwise pays 1.5–4.9 s per request.
 * - the default session — unchanged, so the system proxy still applies to
 *   everything else (update checks, links, third-party assets).
 *
 * The transport falls back to the default session whenever the direct one
 * fails at the network level, so a proxy-only network keeps working.
 */

import { session } from "electron";

import { BackendTransport, type BackendRequestInit } from "./backend-transport";

/** In-memory partition: no cookies, no disk cache, no profile on disk. */
const DIRECT_PARTITION = "octop-backend-direct";

export async function createBackendTransport(
  log: (line: string) => void,
): Promise<BackendTransport> {
  const direct = session.fromPartition(DIRECT_PARTITION);
  try {
    await direct.setProxy({ mode: "direct" });
  } catch (err) {
    // A failure here means the session keeps the system proxy — the
    // transport's fallback covers the result, so this is not fatal.
    log(`backend direct session proxy config failed: ${String(err).slice(0, 120)}`);
  }
  return new BackendTransport({
    directFetch: (url, init) => direct.fetch(url, init as RequestInit),
    systemFetch: (url, init) => session.defaultSession.fetch(url, init as RequestInit),
    log,
  });
}
