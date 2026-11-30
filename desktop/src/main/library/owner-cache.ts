import { LibraryError } from "./library-types";

const FRESH_MS = 30_000;
const MAX_ENTRIES = 256;
const entries = new Map<string, { owner: string; verifiedAt: number; expiresAt: number }>();
const pending = new Map<string, Promise<string>>();

function jwtExpiry(token: string): number | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch { return null; }
}

/** Resolve only server-verified owners; JWT claims are used solely to bound cache life. */
export function verifiedLibraryOwner(
  token: string,
  baseURL: string | null,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<string> {
  const key = `${baseURL?.replace(/\/$/, "") ?? ""}\n${token}`;
  const existing = pending.get(key);
  if (existing) return existing;
  const request = resolveVerifiedLibraryOwner(token, baseURL, fetcher, clock).finally(() => {
    if (pending.get(key) === request) pending.delete(key);
  });
  pending.set(key, request);
  return request;
}

async function resolveVerifiedLibraryOwner(
  token: string,
  baseURL: string | null,
  fetcher: typeof fetch,
  clock: () => number,
): Promise<string> {
  const now = clock();
  if (!token) throw new LibraryError("AUTH_REQUIRED");
  if (!baseURL) throw new LibraryError("INTERNAL");
  const key = `${baseURL.replace(/\/$/, "")}\n${token}`;
  const cached = entries.get(key);
  if (cached && now >= cached.expiresAt) entries.delete(key);
  const current = entries.get(key);
  if (current && now - current.verifiedAt < FRESH_MS) return current.owner;

  let response: Response;
  try {
    response = await fetcher(`${baseURL.replace(/\/$/, "")}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000),
    });
  } catch {
    if (current && clock() < current.expiresAt) return current.owner;
    throw new LibraryError("INTERNAL");
  }
  if (response.status === 401 || response.status === 403) {
    entries.delete(key);
    throw new LibraryError("AUTH_REQUIRED");
  }
  if (!response.ok) throw new LibraryError("INTERNAL");
  const who = await response.json().catch(() => null) as { id?: unknown } | null;
  if (!who || who.id === undefined || who.id === null || String(who.id) === "") {
    entries.delete(key);
    throw new LibraryError("AUTH_REQUIRED");
  }
  const verifiedAt = clock();
  const exp = jwtExpiry(token);
  if (exp !== null && exp <= verifiedAt) {
    entries.delete(key);
    throw new LibraryError("AUTH_REQUIRED");
  }
  if (exp !== null && exp > verifiedAt) {
    entries.delete(key);
    entries.set(key, { owner: String(who.id), verifiedAt, expiresAt: exp });
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  }
  else entries.delete(key);
  return String(who.id);
}

export function clearVerifiedOwnerCacheForTests(): void { entries.clear(); pending.clear(); }
