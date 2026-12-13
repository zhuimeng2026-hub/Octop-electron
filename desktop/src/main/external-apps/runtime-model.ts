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

/** Where the server issues a short-lived ticket for one application. */
const APP_SESSION_PATH = "/api/auth/app-session";

/**
 * This shell's application identity.
 *
 * The server keeps one registry of application models, so the Electron client
 * and the sibling desktop client ask the same backend for their own
 * coordinates instead of pinning an address inside a build.
 */
export const ELECTRON_APP_ID = "octop_electron";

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
  capsule_h3_allowed_models?: string;
  capsule_h3_video_model?: string;
  app_id?: string;
  protocol?: string;
  max_tokens?: number;
  timeout_ms?: number;
}

/** The server's answer to an application-session request. */
interface AppSessionResponse {
  app_id: string;
  app_token: string;
  expires_in: number;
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
  capsule_h3_allowed_models: string;
  capsule_h3_video_model: string;
  /** The application the server assigned these coordinates to. */
  app_id?: string;
  /** Output token limit the server allows for this application. */
  max_tokens?: number | null;
  /** Timeout the server advises for this application. */
  timeout_ms?: number | null;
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
 * Read the model's coordinates from the server.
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
  const headers = { Authorization: `Bearer ${token}` };
  const appToken = await fetchAppSession(baseURL, token, fetchImpl);
  // A ticket is only worth sending when the server issued one. Without it the
  // server keeps its legacy behavior and answers from the active model.
  const headersWithSession = appToken
    ? { ...headers, "X-Octop-App-Session": appToken }
    : headers;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      headers: headersWithSession,
      signal: AbortSignal.timeout(RUNTIME_MODEL_TIMEOUT_MS),
    });
  } catch {
    // The server may be unreachable or the caller may lack the permission.
    // The tool then runs with whatever it has on its own.
    return null;
  }
  if (!response.ok) return null;
  return parseRuntimeModelInfo(await response.json());
}

/**
 * Ask the server for a short-lived ticket bound to this application.
 *
 * Returns null when the server does not know the application, does not offer
 * the endpoint, or refuses the request. The caller then keeps the legacy
 * behavior: the server answers from its active model.
 */
async function fetchAppSession(
  baseURL: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  const endpoint = `${baseURL.replace(/\/$/, "")}${APP_SESSION_PATH}`;
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ app_id: ELECTRON_APP_ID }),
      cache: "no-store",
      signal: AbortSignal.timeout(RUNTIME_MODEL_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<AppSessionResponse>;
    if (body.app_id !== ELECTRON_APP_ID) return null;
    const appToken = typeof body.app_token === "string" ? body.app_token.trim() : "";
    return appToken || null;
  } catch {
    return null;
  }
}

/** Turn the server's answer into the shape the shell injects. */
function parseRuntimeModelInfo(body: unknown): RuntimeModelConfigInfo | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const parsed = body as Partial<RuntimeModelResponse>;
  const providerName =
    typeof parsed.provider_name === "string" ? parsed.provider_name.trim() : "";
  const model = typeof parsed.model === "string" ? parsed.model.trim() : "";
  const baseUrl = typeof parsed.base_url === "string" ? parsed.base_url.trim() : "";
  const apiKey = typeof parsed.api_key === "string" ? parsed.api_key.trim() : "";
  if (!providerName || !model || !baseUrl || !apiKey) return null;
  return {
    provider_name: providerName,
    model,
    base_url: baseUrl.replace(/\/$/, ""),
    api_key: apiKey,
    vision_models: Array.isArray(parsed.vision_models)
      ? parsed.vision_models.filter((m): m is string => typeof m === "string")
      : [],
    capsule_h3_allowed_models:
      typeof parsed.capsule_h3_allowed_models === "string"
        ? parsed.capsule_h3_allowed_models.trim()
        : "",
    capsule_h3_video_model:
      typeof parsed.capsule_h3_video_model === "string"
        ? parsed.capsule_h3_video_model.trim()
        : "",
    app_id: typeof parsed.app_id === "string" ? parsed.app_id.trim() : "",
    max_tokens:
      typeof parsed.max_tokens === "number" && Number.isFinite(parsed.max_tokens)
        ? parsed.max_tokens
        : null,
    timeout_ms:
      typeof parsed.timeout_ms === "number" && Number.isFinite(parsed.timeout_ms)
        ? parsed.timeout_ms
        : null,
  };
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
    const gatewayEnv: RuntimeModelEnv = {
      ...env,
      NEW_API_BASE: info.base_url,
      NEW_API_TOKEN: info.api_key,
    };
    // Managed components ship no .env, so the H3 gateway switches travel with
    // the credentials. Both values are owned by the server's runtime-model
    // response; an empty value is omitted so the studio keeps its own default
    // rather than being pinned to a stale client-side constant.
    if (info.capsule_h3_allowed_models) {
      gatewayEnv.NEW_API_H3_ALLOWED_MODELS = info.capsule_h3_allowed_models;
    }
    if (info.capsule_h3_video_model) {
      gatewayEnv.NEW_API_H3_VIDEO_MODEL = info.capsule_h3_video_model;
    }
    return gatewayEnv;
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
