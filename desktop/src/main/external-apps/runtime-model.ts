/**
 * The model coordinates a local tool needs to reach the Octop server's model.
 *
 * The shell is the coordinator between the server and the local tools: it
 * reads the active provider's credentials from the server and injects them
 * into the tool's environment. The tool then calls the model itself, and the
 * server's model settings stay the single source of truth — changing the
 * model in Octop changes it for the local studio too, with nothing to edit
 * in the studio's own files.
 */

/** Where the server exposes the active provider's coordinates. */
const RUNTIME_MODEL_PATH = "/api/providers/runtime-model";

/** How long the server may take to answer. */
const RUNTIME_MODEL_TIMEOUT_MS = 20_000;

/**
 * The environment a local tool reads its model configuration from.
 *
 * These are the names the studio reads (`CREW_MODEL_NAME`, `CREW_API_KEY`,
 * `CREW_BASE_URL`); the values come from the server.
 */
export interface RuntimeModelEnv extends Record<string, string> {
  CREW_MODEL_NAME: string;
  CREW_API_KEY: string;
  CREW_BASE_URL: string;
}

/** The server's answer, before it is turned into an environment. */
interface RuntimeModelResponse {
  provider_name: string;
  model: string;
  base_url: string;
  api_key: string;
  vision_models?: string[];
}

/**
 * Whether an entry is the video studio.
 *
 * The studio is the one tool that calls the model itself, so it is the one
 * that needs the server's credentials.
 */
export function isCapsuleCinemaEntry(entry: {
  name: string;
  path: string;
}): boolean {
  return (
    entry.path.toLowerCase().includes("capsule-cinema") ||
    entry.name.toLowerCase().includes("capsule") ||
    entry.name.includes("胶囊")
  );
}

/** Whether an entry is the video decomposition tool (rea-video). */
export function isReaVideoEntry(entry: {
  id?: string;
  name: string;
  path: string;
}): boolean {
  if (entry.id === "managed-rea-video" || entry.id === "rea-video") return true;
  return (
    entry.name.toLowerCase().includes("rea-video") ||
    entry.path.toLowerCase().includes("rea-video")
  );
}

/** The server's answer, kept alongside the studio env for VLM model selection. */
export interface RuntimeModelConfigInfo {
  provider_name: string;
  model: string;
  base_url: string;
  api_key: string;
  vision_models: string[];
}

/** The environment rea-video reads its VLM configuration from. */
export interface ReaVideoVlmEnv extends Record<string, string> {
  REA_VLM_BASE_URL: string;
  REA_VLM_API_KEY: string;
  REA_VLM_MODEL: string;
}

/**
 * Turn the server's model configuration into rea-video's VLM environment.
 *
 * Only a model supporting image input may be used: a text-only model would
 * make video decomposition fail repeatedly, so nothing is injected when the
 * server cannot name a vision-capable model.
 */
export function reaVideoVlmEnv(
  info: RuntimeModelConfigInfo,
): ReaVideoVlmEnv | undefined {
  const vision = info.vision_models.find((id) => id.trim());
  if (!vision) return undefined;
  return {
    REA_VLM_BASE_URL: info.base_url,
    REA_VLM_API_KEY: info.api_key,
    REA_VLM_MODEL: vision,
  };
}

/**
 * Read the active model's coordinates from the server.
 *
 * Returns null when the server has no active model, when the caller is not
 * allowed to read providers, or when the request fails. The caller decides
 * what to do about it; a missing model must not crash the tool.
 */
export async function fetchRuntimeModelInfo(
  baseURL: string | null,
  token: string,
  options?: { fetchImpl?: typeof fetch },
): Promise<RuntimeModelConfigInfo | null> {
  if (!baseURL || !token) return null;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const endpoint = `${baseURL.replace(/\/$/, "")}${RUNTIME_MODEL_PATH}`;
  try {
    const response = await fetchImpl(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(RUNTIME_MODEL_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<RuntimeModelResponse>;
    const providerName =
      typeof body.provider_name === "string" ? body.provider_name.trim() : "";
    const model = typeof body.model === "string" ? body.model.trim() : "";
    const baseUrl = typeof body.base_url === "string" ? body.base_url.trim() : "";
    const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
    if (!providerName || !model || !baseUrl || !apiKey) return null;
    return {
      provider_name: providerName,
      model,
      base_url: baseUrl.replace(/\/$/, ""),
      api_key: apiKey,
      vision_models: Array.isArray(body.vision_models)
        ? body.vision_models.filter((m): m is string => typeof m === "string")
        : [],
    };
  } catch {
    // The server may be unreachable or the caller may lack the permission.
    // The tool then runs with whatever it has on its own.
    return null;
  }
}

/** The studio environment the shell injects into Capsule Cinema. */
export function studioEnv(info: RuntimeModelConfigInfo): RuntimeModelEnv {
  return {
    CREW_MODEL_NAME: info.model,
    CREW_API_KEY: info.api_key,
    CREW_BASE_URL: info.base_url,
  };
}

/**
 * Studio environment with gateway media credentials, injected only when the
 * active provider is the gateway: the studio's NewApi tools call standard
 * gateway endpoints (/v1/images/generations, /v1/videos), so injecting an
 * official provider's base URL would make them fail with a 404.
 */
export function studioGatewayEnv(info: RuntimeModelConfigInfo): RuntimeModelEnv {
  const env: RuntimeModelEnv = studioEnv(info);
  if (info.provider_name === "newapi") {
    return {
      ...env,
      NEW_API_BASE: info.base_url,
      NEW_API_TOKEN: info.api_key,
      // Managed components ship no .env, so the H3 gateway channel switches
      // must travel with the injected credentials. Leaving the allow-list
      // empty would make every H3 request fail before submission.
      NEW_API_H3_ALLOWED_MODELS: "MiniMax-H3,MiniMax-H3-Max",
      NEW_API_H3_VIDEO_MODEL: "MiniMax-H3-Max",
    };
  }
  return env;
}

/** Backwards-compatible wrapper used by the studio handoff. */
export async function fetchRuntimeModelEnv(
  baseURL: string | null,
  token: string,
  options?: { fetchImpl?: typeof fetch },
): Promise<RuntimeModelEnv | null> {
  const info = await fetchRuntimeModelInfo(baseURL, token, options);
  return info ? studioEnv(info) : null;
}
