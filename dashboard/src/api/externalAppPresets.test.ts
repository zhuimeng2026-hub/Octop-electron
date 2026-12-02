import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  listExternalAppPresets,
  listUnconfiguredPresets,
  presetToConfig,
} from "./externalAppPresets";

/** A bridge that stands in for the Electron preload surface. */
function fakeBridge(externalApps: unknown) {
  return {
    externalApps,
  } as unknown as NonNullable<Window["octopDesktop"]>;
}

/** One preset as the shell reports it. */
function preset(overrides: Record<string, unknown> = {}) {
  return {
    id: "preset-rea-video",
    name: "rea-video",
    path: "D:\\rea-video",
    command: "D:\\rea-video\\.venv\\Scripts\\python.exe",
    script: "scripts/rea_video_mcp.py",
    description: "逐镜头视频拆解（MCP）",
    available: true,
    ...overrides,
  };
}

describe("external app presets", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("reads the preset list from the shell", async () => {
    const presets = vi.fn().mockResolvedValue([preset()]);
    window.octopDesktop = fakeBridge({ presets });
    await expect(listExternalAppPresets()).resolves.toHaveLength(1);
    expect(presets).toHaveBeenCalled();
  });

  it("returns nothing when the shell has no preset surface", async () => {
    window.octopDesktop = fakeBridge({ list: vi.fn().mockResolvedValue([]) });
    await expect(listExternalAppPresets()).resolves.toEqual([]);
  });

  it("builds an MCP entry that runs the server script", () => {
    const config = presetToConfig(preset() as never);
    expect(config.kind).toBe("mcp");
    // The interpreter is absolute so the shell can execute it directly.
    expect(config.command).toMatch(/^[A-Za-z]:\\.*python\.exe$/);
    // The script goes into the arguments, and cwd is the project root.
    expect(config.args).toEqual(["scripts/rea_video_mcp.py"]);
    expect(config.cwd).toBe("D:\\rea-video");
    expect(config.enabled).toBe(true);
  });

  it("lists every preset when nothing is configured", async () => {
    window.octopDesktop = fakeBridge({
      presets: vi.fn().mockResolvedValue([preset()]),
      list: vi.fn().mockResolvedValue([]),
      save: vi.fn(),
    });
    await expect(listUnconfiguredPresets()).resolves.toHaveLength(1);
  });

  it("hides a preset that is already configured", async () => {
    window.octopDesktop = fakeBridge({
      presets: vi.fn().mockResolvedValue([preset()]),
      list: vi.fn().mockResolvedValue([{ id: "preset-rea-video" }]),
      save: vi.fn(),
    });
    await expect(listUnconfiguredPresets()).resolves.toEqual([]);
  });

  it("hides a preset that is not installed on this machine", async () => {
    window.octopDesktop = fakeBridge({
      presets: vi
        .fn()
        .mockResolvedValue([
          preset({ available: false, path: "", command: "" }),
        ]),
      list: vi.fn().mockResolvedValue([]),
      save: vi.fn(),
    });
    await expect(listUnconfiguredPresets()).resolves.toEqual([]);
  });
});
