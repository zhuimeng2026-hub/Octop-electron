import type { ExternalAppErrorCode } from "../../shared/ipc-contract";

/**
 * Declarative extension manifest (`octop-extension.json`).
 *
 * An application describes itself in this file instead of asking the shell to
 * hardcode its name, command and tools. The shell only understands the
 * protocol declared here — it never branches on an application id, so adding
 * an extension never requires a change to the shell's TypeScript.
 *
 * The parser is strict and total: it never throws on hostile JSON. Every
 * failure is returned with a machine-readable code the UI can explain.
 */

export const MANIFEST_FILE_NAME = "octop-extension.json";
export const CURRENT_SCHEMA_VERSION = 1;

export interface LocalizedText {
  zh?: string;
  en?: string;
}

export interface ExtensionCapabilities {
  tools: boolean;
  resources: boolean;
  prompts: boolean;
}

export interface StdioTransport {
  type: "stdio";
  command: string;
  args: string[];
}

export interface HttpTransport {
  type: "streamable_http";
  url: string;
  headers: Record<string, string>;
}

export type ExtensionTransport = StdioTransport | HttpTransport;

/** The `kind` this round supports. Kept as a type so future kinds are explicit. */
export type ExtensionKind = "mcp";

/** A validated extension manifest, safe to hand to the registry. */
export interface ExtensionManifest {
  schemaVersion: 1;
  id: string;
  name: LocalizedText;
  description?: LocalizedText;
  version?: string;
  icon?: string;
  kind: ExtensionKind;
  transport: ExtensionTransport;
  workingDirectory: string;
  capabilities: ExtensionCapabilities;
}

export type ManifestFailureCode =
  | "MANIFEST_INVALID"
  | "MANIFEST_VERSION_UNSUPPORTED"
  | "TRANSPORT_UNSUPPORTED"
  | "MCP_HTTP_FORBIDDEN";

export type ParseManifestResult =
  | { ok: true; manifest: ExtensionManifest }
  | { ok: false; code: ManifestFailureCode; message: string };

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const ICON_PATTERN = /^[a-z0-9-]{1,32}$/;
const PLACEHOLDER_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const MAX_NAME_LEN = 60;
const MAX_DESCRIPTION_LEN = 200;
const MAX_ARGS = 32;
const MAX_HEADER_VALUE_LEN = 512;
const MAX_HEADERS = 32;

/** Parse a manifest from an unknown value (usually `JSON.parse` output). */
export function parseExtensionManifest(raw: unknown): ParseManifestResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("MANIFEST_INVALID", "manifest 必须是一个 JSON 对象");
  }
  const m = raw as Record<string, unknown>;

  // Unknown schema versions are never guessed at — a future manifest may
  // change field meaning, so accepting it silently would be worse than a
  // clear rejection.
  if (m.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    return fail(
      "MANIFEST_VERSION_UNSUPPORTED",
      `不支持的 manifest 版本：${String(m.schemaVersion)}（当前只支持 ${CURRENT_SCHEMA_VERSION}）`,
    );
  }

  const id = m.id;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    return fail("MANIFEST_INVALID", "manifest.id 必须是 2–64 位小写字母、数字或连字符，且以字母或数字开头");
  }

  const name = parseLocalizedText(m.name, MAX_NAME_LEN);
  if (!name) {
    return fail("MANIFEST_INVALID", "manifest.name 必须提供 zh 或 en，且不超过 60 字符");
  }

  if (m.kind !== "mcp") {
    return fail("MANIFEST_INVALID", `manifest.kind 必须是 "mcp"，实际为 ${String(m.kind)}`);
  }

  const transport = parseTransport(m.transport);
  if (!transport.ok) return transport;

  const description = m.description === undefined
    ? undefined
    : parseLocalizedText(m.description, MAX_DESCRIPTION_LEN);
  if (m.description !== undefined && !description) {
    return fail("MANIFEST_INVALID", "manifest.description 必须是 zh/en 文本对象且不超过 200 字符");
  }

  if (m.version !== undefined && (typeof m.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(m.version))) {
    return fail("MANIFEST_INVALID", "manifest.version 必须是语义化版本字符串");
  }
  if (m.icon !== undefined && (typeof m.icon !== "string" || !ICON_PATTERN.test(m.icon))) {
    return fail("MANIFEST_INVALID", "manifest.icon 必须是 1–32 位小写字母、数字或连字符");
  }

  const workingDirectory = m.workingDirectory === undefined ? "." : m.workingDirectory;
  if (typeof workingDirectory !== "string" || !workingDirectory.trim()) {
    return fail("MANIFEST_INVALID", "manifest.workingDirectory 必须是非空字符串");
  }

  return {
    ok: true,
    manifest: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id,
      name,
      ...(description ? { description } : {}),
      ...(typeof m.version === "string" ? { version: m.version } : {}),
      ...(typeof m.icon === "string" ? { icon: m.icon } : {}),
      kind: "mcp",
      transport: transport.transport,
      workingDirectory,
      capabilities: parseCapabilities(m.capabilities),
    },
  };
}

function parseTransport(raw: unknown):
  | { ok: true; transport: ExtensionTransport }
  | { ok: false; code: ManifestFailureCode; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("MANIFEST_INVALID", "manifest.transport 必须是对象");
  }
  const t = raw as Record<string, unknown>;
  if (t.type === "stdio") {
    if (typeof t.command !== "string" || !t.command.trim()) {
      return fail("MANIFEST_INVALID", "stdio transport 必须提供 command");
    }
    const args = t.args === undefined ? [] : t.args;
    if (!Array.isArray(args) || args.length > MAX_ARGS || args.some((a) => typeof a !== "string")) {
      return fail("MANIFEST_INVALID", `stdio transport.args 必须是字符串数组且不超过 ${MAX_ARGS} 项`);
    }
    return {
      ok: true,
      transport: { type: "stdio", command: t.command, args: args as string[] },
    };
  }
  if (t.type === "streamable_http") {
    if (typeof t.url !== "string" || !t.url.trim()) {
      return fail("MANIFEST_INVALID", "streamable_http transport 必须提供 url");
    }
    if (!isAllowedTransportUrl(t.url)) {
      return fail("MCP_HTTP_FORBIDDEN", `不安全的 MCP 地址：${t.url}（只允许 https，或本机的 http）`);
    }
    const headers = parseHeaders(t.headers);
    if (!headers.ok) return headers;
    return {
      ok: true,
      transport: { type: "streamable_http", url: t.url, headers: headers.headers },
    };
  }
  return fail(
    "TRANSPORT_UNSUPPORTED",
    `不支持的 transport.type：${String(t.type)}（支持 stdio / streamable_http）`,
  );
}

function parseHeaders(raw: unknown):
  | { ok: true; headers: Record<string, string> }
  | { ok: false; code: ManifestFailureCode; message: string } {
  if (raw === undefined) return { ok: true, headers: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("MANIFEST_INVALID", "transport.headers 必须是对象");
  }
  const headers: Record<string, string> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) {
    return fail("MANIFEST_INVALID", `transport.headers 不能超过 ${MAX_HEADERS} 项`);
  }
  for (const [key, value] of entries) {
    if (typeof value !== "string" || value.length > MAX_HEADER_VALUE_LEN) {
      return fail("MANIFEST_INVALID", `transport.headers.${key} 必须是字符串且不超过 ${MAX_HEADER_VALUE_LEN} 字符`);
    }
    headers[key] = value;
  }
  return { ok: true, headers };
}

function parseLocalizedText(raw: unknown, maxLen: number): LocalizedText | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const text = raw as Record<string, unknown>;
  const result: LocalizedText = {};
  for (const lang of ["zh", "en"] as const) {
    const value = text[lang];
    if (value === undefined) continue;
    if (typeof value !== "string" || !value.trim() || value.length > maxLen) return null;
    result[lang] = value;
  }
  return result.zh !== undefined || result.en !== undefined ? result : null;
}

function parseCapabilities(raw: unknown): ExtensionCapabilities {
  const caps = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  return {
    tools: caps.tools === true,
    resources: caps.resources === true,
    prompts: caps.prompts === true,
  };
}

/** Display name in the requested language, falling back to the other one. */
export function manifestDisplayName(manifest: ExtensionManifest, locale: "zh" | "en" = "zh"): string {
  return manifest.name[locale] ?? manifest.name.en ?? manifest.name.zh ?? manifest.id;
}

/**
 * Whether a transport URL is safe to connect to.
 *
 * Only https is allowed for remote hosts. Plain http is confined to the
 * loopback interfaces — the shell never tunnels an internal address out.
 */
export function isAllowedTransportUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
}

/**
 * Resolve `${ENV_VAR}` placeholders in header values at runtime.
 *
 * The manifest on disk keeps the placeholder, never a real secret. A missing
 * variable resolves to an empty value rather than leaking the placeholder
 * text to a remote server.
 */
export function resolveHeaderPlaceholders(
  headers: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    resolved[key] = value.replace(PLACEHOLDER_PATTERN, (_, name: string) => env[name] ?? "");
  }
  return resolved;
}

/** True when the manifest declares a transport type the shell can drive. */
export function isSupportedTransport(manifest: ExtensionManifest): boolean {
  return manifest.transport.type === "stdio" || manifest.transport.type === "streamable_http";
}

/** Codes from this module that belong to the shared error-code union. */
export type ManifestErrorCode = Extract<
  ExternalAppErrorCode,
  "MANIFEST_INVALID" | "MANIFEST_VERSION_UNSUPPORTED" | "MANIFEST_NOT_FOUND" | "TRANSPORT_UNSUPPORTED" | "MCP_HTTP_FAILED" | "MCP_HTTP_FORBIDDEN"
>;

function fail(
  code: ManifestFailureCode,
  message: string,
): { ok: false; code: ManifestFailureCode; message: string } {
  return { ok: false, code, message };
}
