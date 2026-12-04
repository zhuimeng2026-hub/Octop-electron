import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type {
  ExternalAppConfig,
  ExternalAppEntry,
  ExternalAppPresetInfo,
} from "../utils/desktopBridge";
import ExternalAppsDrawer, { parseArgs } from "./ExternalAppsDrawer";

describe("parseArgs", () => {
  it("returns an empty list for empty input", () => {
    expect(parseArgs("")).toEqual([]);
    expect(parseArgs(undefined)).toEqual([]);
    expect(parseArgs("   ")).toEqual([]);
  });

  it("splits arguments on whitespace", () => {
    expect(parseArgs("--fast --verbose")).toEqual(["--fast", "--verbose"]);
  });

  it("keeps a quoted argument together", () => {
    expect(parseArgs('--title "two words"')).toEqual(["--title", "two words"]);
  });

  it("collapses repeated whitespace", () => {
    expect(parseArgs("  a   b  ")).toEqual(["a", "b"]);
  });

  it("keeps a quoted argument that contains a space in the middle", () => {
    expect(parseArgs('"C:\\Program Files\\app.exe" --flag')).toEqual([
      "C:\\Program Files\\app.exe",
      "--flag",
    ]);
  });
});

/** A preset the shell reports as installed, shaped like the real one. */
const REA_VIDEO_PRESET: ExternalAppPresetInfo = {
  id: "preset-rea-video",
  name: "rea-video",
  path: "D:\\rea-video",
  command: "D:\\rea-video\\.venv\\Scripts\\python.exe",
  script: "scripts/rea_video_mcp.py",
  description: "逐镜头视频拆解（MCP）",
  available: true,
};

/** The entry the shell writes for {@link REA_VIDEO_PRESET}. */
function presetEntry(): ExternalAppEntry {
  return {
    id: REA_VIDEO_PRESET.id,
    name: REA_VIDEO_PRESET.name,
    kind: "mcp",
    path: REA_VIDEO_PRESET.path,
    command: REA_VIDEO_PRESET.command,
    args: [REA_VIDEO_PRESET.script],
    cwd: REA_VIDEO_PRESET.path,
    description: REA_VIDEO_PRESET.description,
    enabled: true,
    validation: { ok: true },
  } as ExternalAppEntry;
}

/**
 * Install a fake shell bridge whose store actually behaves like the real one:
 * saving a preset makes it show up in the list, which is what lets the
 * drawer's own reload be observed.
 */
function installBridge(initial: ExternalAppEntry[] = []) {
  let stored = [...initial];
  const save = vi.fn(async (config: ExternalAppConfig) => {
    stored = [
      {
        ...config,
        id: config.id || "ext_manual",
        validation: { ok: true },
      } as ExternalAppEntry,
    ];
    return stored;
  });
  const list = vi.fn(async () => stored);

  (
    window as unknown as {
      octopDesktop: { externalApps: Record<string, unknown> };
    }
  ).octopDesktop = {
    externalApps: {
      list,
      save,
      remove: vi.fn(async () => []),
      validate: vi.fn(async () => ({ ok: true })),
      invoke: vi.fn(),
      tools: vi.fn(async () => []),
      presets: vi.fn(async () => [REA_VIDEO_PRESET]),
    },
  };

  return { save, list };
}

describe("ExternalAppsDrawer presets", () => {
  beforeEach(() => {
    installBridge();
  });

  afterEach(() => {
    delete (window as unknown as { octopDesktop?: unknown }).octopDesktop;
  });

  it("offers one-click configuration for an available preset", async () => {
    render(<ExternalAppsDrawer open onClose={() => {}} />);

    expect(
      await screen.findByText("检测到可自动配置的应用"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(REA_VIDEO_PRESET.path, { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "自动配置" }),
    ).toBeInTheDocument();
  });

  it("saves the preset and reloads its own list", async () => {
    const user = userEvent.setup();
    const { save, list } = installBridge();
    render(<ExternalAppsDrawer open onClose={() => {}} />);

    await user.click(await screen.findByRole("button", { name: "自动配置" }));

    // The entry is written through the shared preset path, unchanged.
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toMatchObject({
      id: REA_VIDEO_PRESET.id,
      kind: "mcp",
      command: REA_VIDEO_PRESET.command,
      args: [REA_VIDEO_PRESET.script],
    });

    // The drawer reloads, so the newly configured application shows up in
    // the list it already told the user was saved.
    await waitFor(() => expect(list).toHaveBeenCalled());
    // The configured application now appears as an entry of the list.
    expect(await screen.findByText("MCP")).toBeInTheDocument();
  });

  it("reports the fresh list to the parent in controlled mode", async () => {
    const user = userEvent.setup();
    const { list } = installBridge();
    const onChanged = vi.fn();
    render(
      <ExternalAppsDrawer
        open
        onClose={() => {}}
        entries={[]}
        onChanged={onChanged}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "自动配置" }));

    // The parent owns the list here, so it — not the drawer's own state —
    // has to be told about the written entry.
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(onChanged.mock.calls[0][0]).toEqual([presetEntry()]);
    expect(list).toHaveBeenCalled();
  });
});
