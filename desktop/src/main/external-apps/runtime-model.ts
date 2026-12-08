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
  input_modalities?: string[];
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

/**
 * Whether an entry is the rea-video tool (managed or manually installed).
 *
 * The managed entry id is ``managed-rea-video``; legacy/manual installations
 * use a generated id, so the path and name are checked as well. Keeping this
 * separate from the studio check stops their environment variables from
 * leaking into each other.
 */
export function isReaVideoEntry(entry: {
  id: string;
  name: string;
  path: string;
}): boolean {
  if (entry.id === "managed-rea-video" || entry.id === "rea-video") return true;
  const lowerPath = entry.path.toLowerCase();
  const lowerName = entry.name.toLowerCase();
  return lowerPath.includes("rea-video") || lowerName.includes("rea-video");
}

/**
 * Turn the studio-oriented environment into the rea-video VLM variables.
 *
 * Only an image-capable active model is injected: pointing rea-video at a
 * text-only model makes it fail on every frame, so no model is better than a
 * wrong one. Returns undefined in that case.
 */
export function reaVideoVlmEnv(
  env: RuntimeModelEnv,
  inputModalities: string[] | undefined,
): Record<string, string> | undefined {
  const modalities = (inputModalities ?? []).map((m) => m.trim().toLowerCase());
  if (!modalities.includes("image")) return undefined;
  return {
    REA_VLM_BASE_URL: env.CREW_BASE_URL,
    REA_VLM_API_KEY: env.CREW_API_KEY,
    REA_VLM_MODEL: env.CREW_MODEL_NAME,
  };
}

/**
 * Read the active model's coordinates from the server.
 *
 * Returns null when the server has no active model, when the caller is not
 * allowed to read providers, or when the request fails. The caller decides
 * what to do about it; a missing model must not crash the tool.
 */
export async function fetchRuntimeModelEnv(
  baseURL: string | null,
  token: string,
  options?: {
    fetchImpl?: typeof fetch;
    /** Filled with the active model's input modalities when the server reports them. */
    modalitiesOut?: { inputModalities: string[] };
  },
): Promise<RuntimeModelEnv | null> {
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
    const model = typeof body.model === "string" ? body.model.trim() : "";
    const baseUrl = typeof body.base_url === "string" ? body.base_url.trim() : "";
    const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
    if (!model || !baseUrl || !apiKey) return null;
    if (options?.modalitiesOut) {
      const raw = body.input_modalities;
      options.modalitiesOut.inputModalities = Array.isArray(raw)
        ? raw.filter((m): m is string => typeof m === "string")
        : [];
    }
    return {
      CREW_MODEL_NAME: model,
      CREW_API_KEY: apiKey,
      CREW_BASE_URL: baseUrl.replace(/\/$/, ""),
    };
  } catch {
    // The server may be unreachable or the caller may lack the permission.
    // The tool then runs with whatever it has on its own.
    return null;
  }
}
