/**
 * Distribution coordinates for the video components, read from the server.
 *
 * The shell used to bake the catalog URL and the repository token into the
 * package. That works for a single deployment but breaks when an operator
 * points a fleet at a different repository or rotates the token: every client
 * must be rebuilt. The server is the single source of truth — it stores both
 * values as settings and hands them to the local shell through the same
 * authenticated channel it already uses for the runtime model.
 */

/** Where the server exposes the component distribution coordinates. */
const COMPONENT_DOWNLOAD_PATH = "/api/providers/component-download";

/** How long the server may take to answer. */
const COMPONENT_DOWNLOAD_TIMEOUT_MS = 20_000;

/** The server's answer, before it is applied to the installer. */
interface ComponentDownloadResponse {
  manifest_url?: string;
  remotion_manifest_url?: string;
  runtime_manifest_url?: string;
  token?: string;
}

/** Coordinates the shell applies to the installers before a download. */
export interface ComponentDownloadConfig {
  manifestURL: string;
  remotionManifestURL: string;
  runtimeManifestURL: string;
  token: string;
}

/**
 * Read the current component distribution coordinates from the server.
 *
 * Returns null when the server has no URL configured, when the caller lacks
 * the providers permission, or when the request fails. The caller then keeps
 * the build-time coordinates — a missing server answer must never stop an
 * install that would work with the baked-in values.
 */
export async function fetchComponentDownloadConfig(
  baseURL: string | null,
  token: string,
  options?: { fetchImpl?: typeof fetch },
): Promise<ComponentDownloadConfig | null> {
  if (!baseURL || !token) return null;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const endpoint = `${baseURL.replace(/\/$/, "")}${COMPONENT_DOWNLOAD_PATH}`;
  try {
    const response = await fetchImpl(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(COMPONENT_DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<ComponentDownloadResponse>;
    const manifestURL = typeof body.manifest_url === "string" ? body.manifest_url.trim() : "";
    const remotionManifestURL =
      typeof body.remotion_manifest_url === "string" ? body.remotion_manifest_url.trim() : "";
    const runtimeManifestURL =
      typeof body.runtime_manifest_url === "string" ? body.runtime_manifest_url.trim() : "";
    // Any catalog alone is useful; only all-empty means no answer.
    if (!manifestURL && !remotionManifestURL && !runtimeManifestURL) return null;
    const serverToken = typeof body.token === "string" ? body.token.trim() : "";
    return { manifestURL, remotionManifestURL, runtimeManifestURL, token: serverToken };
  } catch {
    // The server may be unreachable or the caller may lack the permission.
    // The shell then falls back to its build-time configuration.
    return null;
  }
}
