// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * D7 safety gate, asserted at the config level (PRD §4.3).
 *
 * `vite.config.ts` is the only place that decides whether the debug endpoint
 * exists. These cases drive the exported config factory the same way Vite does
 * and pin the three things that make D7 safe: it needs `serve` + development
 * (never build/preview), it demands an `http:` loopback API target on the
 * dedicated 5174 port, and the endpoint is simply absent otherwise.
 *
 * Paths are relative because this file lives in `src/test/`; vitest resolves
 * `../../vite.config.ts` to the project root config.
 */

type ConfigEnv = { command: "serve" | "build"; mode: string; isPreview?: boolean };

interface ResolvedConfig {
  define: Record<string, string>;
  plugins: { name: string }[];
  server?: { host?: string; port?: number; strictPort?: boolean };
}

const BASE_ENV = {
  OCTOP_DEV_SKIP_WECHAT_LOGIN: "1",
  VITE_DEV_PORT: "5174",
  VITE_API_TARGET: "http://127.0.0.1:8088",
  OCTOP_DEV_LOGIN_USERNAME: "tester",
  OCTOP_DEV_LOGIN_PASSWORD: "secret",
};

const TOUCHED = [
  ...Object.keys(BASE_ENV),
  "OCTOP_HOME",
  "OCTOP_DESKTOP_BACKEND_URL",
  "VITE_API_PORT",
];

async function loadConfig(
  env: Record<string, string>,
  configEnv: ConfigEnv,
): Promise<ResolvedConfig> {
  const saved = new Map<string, string | undefined>();
  for (const key of TOUCHED) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(env)) process.env[key] = value;

  try {
    vi.resetModules();
    const mod = (await import("../../vite.config.ts")) as unknown as {
      default:
        | ResolvedConfig
        | ((env: ConfigEnv) => ResolvedConfig);
    };
    const resolved =
      typeof mod.default === "function" ? mod.default(configEnv) : mod.default;
    return resolved;
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function pluginNames(config: ResolvedConfig): string[] {
  return config.plugins.map((plugin) => plugin.name);
}

/** `define` is JSON-encoded, so the flag arrives as `"true"` / `"false"`. */
function debugFlag(config: ResolvedConfig): string {
  const raw = config.define.OCTOP_DEV_SKIP_WECHAT_LOGIN;
  expect(raw).toBeDefined();
  return raw;
}

describe("D7 Vite config gate", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it("registers the debug endpoint for serve + development on the loopback target", async () => {
    const config = await loadConfig(BASE_ENV, {
      command: "serve",
      mode: "development",
    });

    expect(debugFlag(config)).toBe("true");
    expect(pluginNames(config)).toContain("octop-dev-login");
  });

  it("pins 127.0.0.1:5174 with strictPort", async () => {
    const config = await loadConfig(BASE_ENV, {
      command: "serve",
      mode: "development",
    });

    expect(config.server?.host).toBe("127.0.0.1");
    expect(config.server?.port).toBe(5174);
    expect(config.server?.strictPort).toBe(true);
  });

  it("stays off when the switch is not exactly 1", async () => {
    for (const value of ["0", "", "true", "yes"]) {
      const config = await loadConfig(
        { ...BASE_ENV, OCTOP_DEV_SKIP_WECHAT_LOGIN: value },
        { command: "serve", mode: "development" },
      );
      expect(debugFlag(config), `value=${JSON.stringify(value)}`).toBe("false");
      expect(pluginNames(config)).not.toContain("octop-dev-login");
    }
  });

  it("stays off for a production build even with the flag set", async () => {
    const config = await loadConfig(BASE_ENV, {
      command: "build",
      mode: "production",
    });

    expect(debugFlag(config)).toBe("false");
    expect(pluginNames(config)).not.toContain("octop-dev-login");
  });

  it("stays off for preview and for a non-development serve mode", async () => {
    const preview = await loadConfig(
      { ...BASE_ENV, VITE_DEV_PORT: "5173" },
      { command: "serve", mode: "development", isPreview: true },
    );
    expect(debugFlag(preview)).toBe("false");
    expect(pluginNames(preview)).not.toContain("octop-dev-login");

    const prodServe = await loadConfig(
      { ...BASE_ENV, VITE_DEV_PORT: "5173" },
      { command: "serve", mode: "production" },
    );
    expect(debugFlag(prodServe)).toBe("false");
    expect(pluginNames(prodServe)).not.toContain("octop-dev-login");
  });

  it("refuses to start when the API target is not a loopback http root", async () => {
    // A remote deployment must never be reachable through the debug path: the
    // test account lives only on the developer's own instance.
    for (const target of [
      "https://ocbot.aixifs.com/videogen",
      "http://192.168.1.10:8088",
      "http://127.0.0.1:8088/videogen",
    ]) {
      await expect(
        loadConfig(
          { ...BASE_ENV, VITE_API_TARGET: target },
          { command: "serve", mode: "development" },
        ),
        target,
      ).rejects.toThrow(/loopback/i);
    }
  });

  it("refuses to start without an explicit API target", async () => {
    await expect(
      loadConfig(
        { ...BASE_ENV, VITE_API_TARGET: "" },
        { command: "serve", mode: "development" },
      ),
    ).rejects.toThrow(/loopback|VITE_API_TARGET/i);
  });

  it("refuses a dev port other than 5174", async () => {
    await expect(
      loadConfig(
        { ...BASE_ENV, VITE_DEV_PORT: "5173" },
        { command: "serve", mode: "development" },
      ),
    ).rejects.toThrow(/5174/);
  });
});
