import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchRuntimeModelEnv,
  isCapsuleCinemaEntry,
  isReaVideoEntry,
  reaVideoVlmEnv,
  studioGatewayEnv,
} from "./runtime-model";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("the active model's coordinates become the studio's environment", async () => {
  const seen: Array<{ url: string; auth: string | null }> = [];
  const env = await fetchRuntimeModelEnv("https://octop.example/", "tok-1", {
    fetchImpl: async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        auth: new Headers(init?.headers).get("Authorization"),
      });
      return jsonResponse({
        provider_name: "openai",
        model: "gpt-4o",
        base_url: "https://api.openai.com/v1/",
        api_key: "sk-secret",
      });
    },
  } as never);

  assert.ok(env);
  assert.equal(env.CREW_MODEL_NAME, "gpt-4o");
  assert.equal(env.CREW_API_KEY, "sk-secret");
  // The trailing slash is dropped: the studio appends paths to the base.
  assert.equal(env.CREW_BASE_URL, "https://api.openai.com/v1");
  assert.equal(seen[0]?.url, "https://octop.example/api/providers/runtime-model");
  assert.equal(seen[0]?.auth, "Bearer tok-1");
});

test("an incomplete answer yields no environment", async () => {
  const missingKey = await fetchRuntimeModelEnv("https://octop.example", "tok-1", {
    fetchImpl: async () =>
      jsonResponse({
        provider_name: "openai",
        model: "gpt-4o",
        base_url: "https://api.openai.com/v1",
        api_key: "",
      }),
  } as never);
  assert.equal(missingKey, null);

  const denied = await fetchRuntimeModelEnv("https://octop.example", "tok-1", {
    fetchImpl: async () => jsonResponse({ detail: "forbidden" }, 403),
  } as never);
  assert.equal(denied, null);
});

test("no backend or no token means no lookup at all", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return jsonResponse({});
  };
  assert.equal(await fetchRuntimeModelEnv(null, "tok-1", { fetchImpl } as never), null);
  assert.equal(await fetchRuntimeModelEnv("https://octop.example", "", { fetchImpl } as never), null);
  assert.equal(called, false);
});

test("the studio is recognised by its directory or its name", () => {
  assert.equal(
    isCapsuleCinemaEntry({ name: "anything", path: "D:\\capsule-cinema" }),
    true,
  );
  assert.equal(
    isCapsuleCinemaEntry({ name: "胶囊影棚", path: "D:\\apps\\studio" }),
    true,
  );
  assert.equal(
    isCapsuleCinemaEntry({ name: "Capsule Cinema", path: "D:\\apps\\studio" }),
    true,
  );
  assert.equal(
    isCapsuleCinemaEntry({ name: "rea-video", path: "D:\\rea-video" }),
    false,
  );
});

test("rea-video is recognised by managed id, name or path", () => {
  assert.equal(
    isReaVideoEntry({ id: "managed-rea-video", name: "Video", path: "D:\\tools\\octop" }),
    true,
  );
  assert.equal(isReaVideoEntry({ name: "rea-video", path: "D:\\tools\\octop" }), true);
  assert.equal(isReaVideoEntry({ name: "Video", path: "D:\\apps\\rea-video" }), true);
  assert.equal(
    isReaVideoEntry({ id: "managed-capsule-cinema", name: "Studio", path: "D:\\capsule-cinema" }),
    false,
  );
});

test("only a vision model becomes the rea-video VLM environment", () => {
  const info = {
    provider_name: "newapi",
    model: "MiniMax-M2.5",
    base_url: "https://aikey4k.mengxa.com:8443/v1",
    api_key: "sk-secret",
    vision_models: ["MiniMax-M3.1-Flash-Preview"],
  };
  const env = reaVideoVlmEnv(info);
  assert.deepEqual(env, {
    REA_VLM_BASE_URL: "https://aikey4k.mengxa.com:8443/v1",
    REA_VLM_API_KEY: "sk-secret",
    REA_VLM_MODEL: "MiniMax-M3.1-Flash-Preview",
  });

  const textOnly = reaVideoVlmEnv({ ...info, vision_models: [] });
  assert.equal(textOnly, undefined);
});

test("gateway media credentials are injected only for the gateway provider", () => {
  const info = {
    provider_name: "newapi",
    model: "MiniMax-M2.5",
    base_url: "https://aikey4k.mengxa.com:8443/v1",
    api_key: "sk-secret",
    vision_models: [],
  };

  const gatewayEnv = studioGatewayEnv(info);
  assert.equal(gatewayEnv.NEW_API_BASE, "https://aikey4k.mengxa.com:8443/v1");
  assert.equal(gatewayEnv.NEW_API_TOKEN, "sk-secret");
  assert.equal(gatewayEnv.CREW_BASE_URL, "https://aikey4k.mengxa.com:8443/v1");
  assert.equal(gatewayEnv.NEW_API_H3_ALLOWED_MODELS, "MiniMax-H3,MiniMax-H3-Max");
  assert.equal(gatewayEnv.NEW_API_H3_VIDEO_MODEL, "MiniMax-H3-Max");

  const officialEnv = studioGatewayEnv({ ...info, provider_name: "minimax" });
  assert.equal(officialEnv.NEW_API_BASE, undefined);
  assert.equal(officialEnv.NEW_API_TOKEN, undefined);
  assert.equal(officialEnv.NEW_API_H3_ALLOWED_MODELS, undefined);
  assert.equal(officialEnv.NEW_API_H3_VIDEO_MODEL, undefined);
  assert.equal(officialEnv.CREW_MODEL_NAME, "MiniMax-M2.5");
});
