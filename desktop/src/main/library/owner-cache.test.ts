import assert from "node:assert/strict";
import { test } from "node:test";
import { clearVerifiedOwnerCacheForTests, verifiedLibraryOwner } from "./owner-cache";

const token = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.x`;
const ok = (id: string) => new Response(JSON.stringify({ id }), { status: 200 });

test("verified owners are fresh for 30 seconds, then revalidated", async () => {
  clearVerifiedOwnerCacheForTests();
  let calls = 0;
  const fetcher = async () => { calls++; return ok("alice"); };
  const jwt = token(2_000_000_000);
  assert.equal(await verifiedLibraryOwner(jwt, "https://api/", fetcher as typeof fetch, () => 1_000), "alice");
  assert.equal(await verifiedLibraryOwner(jwt, "https://api/", fetcher as typeof fetch, () => 30_999), "alice");
  assert.equal(calls, 1);
  assert.equal(await verifiedLibraryOwner(jwt, "https://api/", fetcher as typeof fetch, () => 31_000), "alice");
  assert.equal(calls, 2);
});

test("expired tokens are never served from cache and 401 evicts", async () => {
  clearVerifiedOwnerCacheForTests();
  const jwt = token(100);
  await verifiedLibraryOwner(jwt, "https://api", async () => ok("alice") as Response, () => 1_000);
  await assert.rejects(verifiedLibraryOwner(jwt, "https://api", async () => { throw Error("offline"); }, () => 101_000));
  const validJwt = token(2_000_000_000);
  await verifiedLibraryOwner(validJwt, "https://api", async () => ok("alice") as Response, () => 1_000);
  await assert.rejects(verifiedLibraryOwner(validJwt, "https://api", async () => new Response("", { status: 401 }), () => 32_000));
  await assert.rejects(verifiedLibraryOwner(validJwt, "https://api", async () => { throw Error("offline"); }, () => 33_000));
});

test("a stale, unexpired verified owner survives network errors", async () => {
  clearVerifiedOwnerCacheForTests();
  const jwt = token(2_000_000_000);
  await verifiedLibraryOwner(jwt, "https://api", async () => ok("alice") as Response, () => 1_000);
  assert.equal(await verifiedLibraryOwner(jwt, "https://api", async () => { throw Error("offline"); }, () => 40_000), "alice");
});

test("network fallback checks expiry after the failed request completes", async () => {
  clearVerifiedOwnerCacheForTests();
  const jwt = token(100);
  let now = 1_000;
  await verifiedLibraryOwner(jwt, "https://api", async () => ok("alice") as Response, () => now);
  now = 90_000;
  await assert.rejects(verifiedLibraryOwner(jwt, "https://api", async () => {
    now = 101_000;
    throw Error("offline");
  }, () => now));
});
