/**
 * Environment handed to local video tools (Capsule Cinema, rea-video, MCP
 * servers). The shell never spreads `process.env` into a child: it copies a
 * small allowlist of non-secret OS variables and only merges the adaptor
 * configuration produced by the shell itself. Legacy upstream credentials
 * (CREW_API_KEY / REA_VLM_API_KEY / NEW_API_TOKEN and synonyms) never leak.
 */

const BASE_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "PATH",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "PROGRAMDATA",
  "COMMONPROGRAMFILES",
  "COMMONPROGRAMFILES(X86)",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "XDG_RUNTIME_DIR",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "TZ",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);

/**
 * Names the shell may inject into a tool process. CREW_API_KEY and
 * REA_VLM_API_KEY appear here only because the loopback adaptor uses them to
 * carry its own task-scoped random ticket — never an upstream credential.
 */
const OVERRIDE_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "CREW_MODEL_NAME",
  "CREW_API_KEY",
  "CREW_BASE_URL",
  "REA_VLM_BASE_URL",
  "REA_VLM_API_KEY",
  "REA_VLM_MODEL",
  "OCTOP_LLM_RELAY_BASE_URL",
  "OCTOP_LLM_RELAY_TOKEN",
  "OCTOP_LLM_RELAY_MODEL",
  "OCTOP_LLM_RELAY_PURPOSE",
]);

const LEGACY_UPSTREAM_KEYS: ReadonlySet<string> = new Set([
  "CREW_API_KEY",
  "REA_VLM_API_KEY",
  "NEW_API_TOKEN",
  "NEWAPI_TOKEN",
  "NEWAPI_API_KEY",
  "NEW_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "CREW_LLM_API_KEY",
  "REA_VLM_TOKEN",
]);

const SECRET_LIKE = /(^|_)(API_KEY|API_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD|CREDENTIAL|TOKEN)($|_)/;

/** True for variables that could carry an upstream provider credential. */
export function isUpstreamSecretEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return LEGACY_UPSTREAM_KEYS.has(upper) || SECRET_LIKE.test(upper);
}

/**
 * Build the child environment from an explicit allowlist.
 *
 * Base variables are copied only when their name is a known OS variable;
 * overrides are copied only from the shell's own adaptor variable set. A
 * forbidden upstream key name is dropped even if a caller passes it.
 */
export function buildChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (BASE_ENV_ALLOWLIST.has(key.toUpperCase())) env[key] = value;
  }
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      const upper = key.toUpperCase();
      if (!OVERRIDE_ENV_ALLOWLIST.has(upper)) continue;
      if (LEGACY_UPSTREAM_KEYS.has(upper) && upper !== "CREW_API_KEY" && upper !== "REA_VLM_API_KEY") continue;
      env[key] = value;
    }
  }
  // Belt and braces: no allowlisted base variable is secret-like; nothing
  // outside the adaptor allowlist may remain under a legacy upstream name.
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (LEGACY_UPSTREAM_KEYS.has(upper) && upper !== "CREW_API_KEY" && upper !== "REA_VLM_API_KEY") {
      delete env[key];
    }
  }
  return env;
}

/** Variables allowed after `buildChildEnv` when the adaptor is active. */
export function isAdaptorEnvKey(key: string): boolean {
  return OVERRIDE_ENV_ALLOWLIST.has(key.toUpperCase());
}
