import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  EXTERNAL_APP_PRESETS,
  listUnconfiguredPresets,
  presetToConfig,
} from "./externalAppPresets";

/** A bridge that stands in for the Electron preload surface. */
function fakeBridge(externalApps: unknown) {
  return {
    externalApps,
  } as unknown as NonNullable<Window["octopDesktop"]>;
}

describe("external app presets", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("knows the two video tools this build depends on", () => {
    const names = EXTERNAL_APP_PRESETS.map((preset) => preset.name);
    expect(names).toContain("胶囊影棚");
    expect(names).toContain("rea-video");
  });

  it("builds an MCP entry that runs the server script", () => {
    const preset = EXTERNAL_APP_PRESETS.find((p) => p.name === "rea-video");
    expect(preset).toBeTruthy();
    const config = presetToConfig(preset!);
    expect(config.kind).toBe("mcp");
    // The interpreter is absolute so the shell can execute it directly.
    expect(config.command).toMatch(/^[A-Za-z]:\\.*python\.exe$/);
    // The script goes into the arguments, and cwd is the project root.
    expect(config.args).toEqual([preset!.script]);
    expect(config.cwd).toBe(preset!.path);
    expect(config.enabled).toBe(true);
  });

  it("lists every preset when nothing is configured", async () => {
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([]),
      save: vi.fn(),
    });
    await expect(listUnconfiguredPresets()).resolves.toHaveLength(
      EXTERNAL_APP_PRESETS.length,
    );
  });

  it("hides a preset that is already configured", async () => {
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([
        { id: EXTERNAL_APP_PRESETS[0].id },
        { id: EXTERNAL_APP_PRESETS[1].id },
      ]),
      save: vi.fn(),
    });
    await expect(listUnconfiguredPresets()).resolves.toEqual([]);
  });
});
