import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";

import VideoReRenderModal from "./VideoReRenderModal";
import VideoBreakdownModal from "./VideoBreakdownModal";
import VideoNarrationModal from "./VideoNarrationModal";

/** The narration dialog's two server calls, stubbed per test. */
const narrationApi = vi.hoisted(() => ({
  projects: vi.fn(),
  getStoryboard: vi.fn(),
  saveStoryboard: vi.fn(),
}));

vi.mock("../api/modules/productLibrary", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../api/modules/productLibrary",
  );
  return {
    ...actual,
    productLibraryApi: {
      ...(actual.productLibraryApi as Record<string, unknown>),
      projects: narrationApi.projects,
      getStoryboard: narrationApi.getStoryboard,
      saveStoryboard: narrationApi.saveStoryboard,
    },
  };
});

const narrationHttp = vi.hoisted(() => ({
  renderNarration: vi.fn(),
  downloadNarrationClips: vi.fn(),
}));

vi.mock("../api/videoNarration", () => ({
  renderNarration: narrationHttp.renderNarration,
  downloadNarrationClips: narrationHttp.downloadNarrationClips,
}));

const localRender = vi.hoisted(() => vi.fn());

/**
 * The server timezone the breakdown dialog reads for its run timestamps.
 *
 * Left unmocked, the hook fires a real request on every mount and the test
 * worker waits for it.
 */
const settingsApi = vi.hoisted(() => ({
  timezone: vi.fn(async () => ({ timezone: "Asia/Shanghai" })),
}));

vi.mock("../api/modules/settings", () => ({
  octopSettingsApi: { timezone: settingsApi.timezone },
}));

vi.mock("../api/localLibrary", () => ({
  localLibrary: { renderLocal: localRender },
}));

/**
 * The two video dialogs of the customer desktop shell.
 *
 * Both talk to a local MCP server through the shell bridge. When the tool is
 * not configured yet, the dialog has to offer the one-click preset — without
 * it the customer is stuck: the compact navigation has no external-app group,
 * so the drawer is the only way to configure anything.
 */

/** One preset as the shell reports it. */
function shellPreset(overrides: Record<string, unknown> = {}) {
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

/** A minimal shell bridge: only the external-app surface is needed. */
function installBridge(overrides: Record<string, unknown> = {}) {
  const list = vi.fn(async () => []);
  const save = vi.fn(async () => []);
  const invoke = vi.fn(async () => ({ ok: true, data: {} }));
  const openFilePicker = vi.fn(async () => "C:\\videos\\a.mp4");
  const presets = vi.fn(async () => [
    shellPreset({
      id: "preset-capsule-cinema",
      name: "胶囊影棚",
      path: "D:\\capsule-cinema",
      command: "D:\\capsule-cinema\\.venv\\Scripts\\python.exe",
      script: "scripts/mcp_server.py",
      description: "视频合成与重新渲染（MCP）",
    }),
    shellPreset(),
  ]);
  (window as unknown as Record<string, unknown>).octopDesktop = {
    externalApps: { list, save, invoke, remove: vi.fn(), presets },
    openFilePicker,
    ...overrides,
  };
  return { list, save, invoke, presets, openFilePicker };
}

describe("video dialogs", () => {
  beforeEach(() => {
    installBridge();
  });

  afterEach(() => {
    // These dialogs stay mounted in test children; unmount them before the
    // shell bridge disappears or the next case renders a stale tree.
    cleanup();
    delete (window as unknown as Record<string, unknown>).octopDesktop;
    vi.restoreAllMocks();
  });

  it("the breakdown dialog offers the one-click preset when the tool is missing", async () => {
    render(<VideoBreakdownModal open onClose={() => {}} />);
    // The preset block only renders once the lookup finished and found nothing.
    await waitFor(() => {
      expect(screen.getByText("检测到可自动配置的应用")).toBeTruthy();
    });
    expect(screen.getByText("胶囊影棚")).toBeTruthy();
    expect(screen.getByText("rea-video")).toBeTruthy();
    expect(screen.getAllByText("自动配置")).toHaveLength(2);
  });

  it("the breakdown dialog fills the window instead of a centred card", () => {
    render(<VideoBreakdownModal open onClose={() => {}} />);
    const dialog = document.querySelector(".ant-modal");
    expect(dialog).toBeTruthy();
    // The report is long — the dialog takes the whole width and carries the
    // fullscreen class that turns the body into the scrolling region.
    expect((dialog as HTMLElement).style.width).toBe("100vw");
    const root = document.querySelector(".ant-modal-root");
    expect(root?.className).toContain("fullscreen");
  });

  it("the re-render dialog offers the one-click preset when the tool is missing", async () => {
    render(<VideoReRenderModal open onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByText("检测到可自动配置的应用")).toBeTruthy();
    });
    expect(screen.getByText("胶囊影棚")).toBeTruthy();
    expect(screen.getByText("rea-video")).toBeTruthy();
  });

  it("writing a preset goes through the shell bridge and reports the result", async () => {
    const { save } = installBridge();
    save.mockResolvedValue([
      {
        id: "preset-capsule-cinema",
        name: "胶囊影棚",
        kind: "mcp",
        path: "D:\\capsule-cinema",
        enabled: true,
        validation: { ok: true, code: "ok", message: "" },
      },
    ]);

    render(<VideoBreakdownModal open onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getAllByText("自动配置").length).toBeGreaterThan(0);
    });

    const buttons = screen.getAllByText("自动配置");
    buttons[0].click();

    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
    });
    const written = save.mock.calls[0][0] as Record<string, unknown>;
    expect(written.id).toBe("preset-capsule-cinema");
    expect(written.kind).toBe("mcp");
    // The path comes from the shell, so it works wherever the project lives.
    expect(written.path).toBe("D:\\capsule-cinema");
    // The interpreter is absolute so the shell can spawn it, and the MCP
    // server script travels in the arguments.
    expect(String(written.command)).toContain("python.exe");
    expect(written.args).toEqual(["scripts/mcp_server.py"]);
    expect(written.cwd).toBe("D:\\capsule-cinema");
  });

  it("hides the preset block once the tool is configured", async () => {
    const { presets } = installBridge();
    installBridge({
      externalApps: {
        list: vi.fn(async () => [
          {
            id: "preset-rea-video",
            name: "rea-video",
            kind: "mcp",
            path: "D:\\rea-video",
            enabled: true,
            validation: { ok: true, code: "ok", message: "" },
          },
        ]),
        save: vi.fn(async () => []),
        invoke: vi.fn(async () => ({ ok: true, data: {} })),
        remove: vi.fn(),
        presets,
      },
    });

    render(<VideoBreakdownModal open onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.queryByText("检测到可自动配置的应用")).toBeNull();
    });
  });

  it("shows the start button in a loading state while the call runs", async () => {
    let release: (() => void) | null = null;
    const invoke = vi.fn(
      () =>
        new Promise<{ ok: boolean; data: Record<string, unknown> }>(
          (resolve) => {
            release = () =>
              resolve({
                ok: true,
                data: { job_id: "job-1", out_dir: "C:\\out" },
              });
          },
        ),
    );
    const { presets, openFilePicker } = installBridge();
    installBridge({
      openFilePicker,
      externalApps: {
        list: vi.fn(async () => [
          {
            id: "preset-rea-video",
            name: "rea-video",
            kind: "mcp",
            path: "D:\\rea-video",
            enabled: true,
            validation: { ok: true, code: "ok", message: "" },
          },
        ]),
        save: vi.fn(async () => []),
        invoke,
        remove: vi.fn(),
        presets,
      },
    });

    render(<VideoBreakdownModal open onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByText("videoBreakdown.start")).toBeTruthy();
    });

    const startButton = screen
      .getByText("videoBreakdown.start")
      .closest("button");
    expect(startButton?.className).not.toContain("ant-btn-loading");

    fireEvent.click(screen.getByText("videoBreakdown.pickFile"));
    await waitFor(() => expect(openFilePicker).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("videoBreakdown.start"));

    // The button has to show the loading state while the MCP call is in
    // flight — a ref would not re-render, so this asserts on real state.
    await waitFor(() => {
      expect(
        screen.getByText("videoBreakdown.start").closest("button")?.className,
      ).toContain("ant-btn-loading");
    });

    release?.();
    await waitFor(() => {
      expect(
        screen.getByText("videoBreakdown.start").closest("button")?.className,
      ).not.toContain("ant-btn-loading");
    });
  });

  it("refuses to start when the output directory is not usable", async () => {
    // The check happens before the tool is started: a job that writes into a
    // directory that cannot be written to dies on its first write, and the
    // user is left with a failure nobody can explain.
    const invoke = vi.fn(async () => ({ ok: true, data: {} }));
    const { presets, openFilePicker } = installBridge();
    installBridge({
      openFilePicker,
      outputDirectory: {
        get: vi.fn(async () => ({ outputRoot: "D:\\Out" })),
        set: vi.fn(async () => ({ outputRoot: "D:\\Out" })),
        validate: vi.fn(async () => ({
          ok: false,
          code: "NOT_WRITABLE",
          message: "目录不可写：D:\\Out",
          path: "D:\\Out",
        })),
      },
      externalApps: {
        list: vi.fn(async () => [
          {
            id: "preset-rea-video",
            name: "rea-video",
            kind: "mcp",
            path: "D:\\rea-video",
            enabled: true,
            validation: { ok: true, code: "ok", message: "" },
          },
        ]),
        save: vi.fn(async () => []),
        invoke,
        remove: vi.fn(),
        presets,
      },
    });

    render(<VideoBreakdownModal open onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByText("videoBreakdown.start")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("videoBreakdown.pickFile"));
    await waitFor(() => expect(openFilePicker).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("videoBreakdown.start"));

    await waitFor(() => {
      expect(screen.getByText(/目录不可写/)).toBeTruthy();
    });
    // The tool was never asked to start a job.
    expect(invoke).not.toHaveBeenCalledWith(
      "preset-rea-video",
      expect.objectContaining({ tool: "start_breakdown" }),
    );
  });

  it("lists the breakdowns the tool remembers and switches to an old one", async () => {
    // A breakdown run outside the app leaves its result on disk but never in
    // the dialog's own storage, so the dialog has to ask the tool what it
    // knows. Without this the old job is invisible and unusable.
    const invoke = vi.fn(async (_id: string, args: { tool?: string }) => {
      if (args.tool === "list_jobs") {
        return {
          ok: true,
          data: {
            ok: true,
            op: "list_jobs",
            data: {
              jobs: [
                {
                  job_id: "job-old",
                  status: "completed",
                  video: "D:\\videos\\old.mp4",
                  out_dir: "D:\\rea-video\\out\\old",
                },
                {
                  job_id: "job-new",
                  status: "completed",
                  video: "D:\\videos\\new.mp4",
                  out_dir: "D:\\rea-video\\out\\new",
                },
              ],
            },
          },
        };
      }
      if (args.tool === "get_job") {
        return {
          ok: true,
          data: {
            ok: true,
            op: "get_job",
            data: {
              job_id: "job-old",
              status: "completed",
              out_dir: "D:\\rea-video\\out\\old",
              summary: "旧任务的结果",
            },
          },
        };
      }
      return { ok: true, data: {} };
    });
    const { presets } = installBridge();
    installBridge({
      externalApps: {
        list: vi.fn(async () => [
          {
            id: "preset-rea-video",
            name: "rea-video",
            kind: "mcp",
            path: "D:\\rea-video",
            enabled: true,
            validation: { ok: true, code: "ok", message: "" },
          },
        ]),
        save: vi.fn(async () => []),
        invoke,
        remove: vi.fn(),
        presets,
      },
    });

    render(<VideoBreakdownModal open onClose={() => {}} />);

    // The history is listed, both jobs, by their video name. The list lives
    // in a collapsed panel, so it is opened first.
    await waitFor(() => {
      expect(
        screen.getAllByText("videoBreakdown.history.title").length,
      ).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByText("videoBreakdown.history.title")[0]);
    await waitFor(() => {
      expect(screen.getByText("old.mp4")).toBeTruthy();
    });
    expect(screen.getByText("new.mp4")).toBeTruthy();

    // Choosing an old job pulls its full state in.
    fireEvent.click(screen.getByText("old.mp4"));
    await waitFor(() => {
      expect(
        invoke.mock.calls.some(
          (call) =>
            (call[1] as { tool?: string } | undefined)?.tool === "get_job",
        ),
      ).toBe(true);
    });
  });
});
