import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoReRenderModal from "./VideoReRenderModal";

const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  resolve: vi.fn(),
  checkWorkspace: vi.fn(),
  open: vi.fn(),
  listWorkspaces: vi.fn(),
  pickDirectory: vi.fn(),
  findRemakeWorkspace: vi.fn(),
  localRemake: vi.fn(),
  repair: vi.fn(),
  listShots: vi.fn(),
  remakeShell: false,
  legacyShell: false,
  entry: { id: "studio", name: "Capsule Cinema", path: "/studio" },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate }),
}));
vi.mock("../api/capsuleCinema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/capsuleCinema")>()),
  loadCapsuleCinemaEntry: async () => mocks.entry,
  listCapsuleShots: mocks.listShots,
  repairScene: mocks.repair,
}));
vi.mock("../api/externalApps", () => ({ invokeExternalApp: mocks.render }));
vi.mock("../utils/desktopBridge", () => {
  const bridge = {
    externalApps: {},
    capsuleWorkspaces: { list: mocks.listWorkspaces },
    openDirectoryPicker: mocks.pickDirectory,
    rerenderResult: {
      checkWorkspace: mocks.checkWorkspace,
      resolve: mocks.resolve,
      open: mocks.open,
    },
  };
  const legacyBridge = { externalApps: bridge.externalApps };
  const remakeBridge = {
    ...bridge,
    reaVideoResult: {
      findRemakeWorkspace: mocks.findRemakeWorkspace,
      localRemake: mocks.localRemake,
    },
  };
  return {
    getBillingBridge: () => null,
    getDesktopBridge: () =>
      mocks.legacyShell
        ? legacyBridge
        : mocks.remakeShell
        ? remakeBridge
        : bridge,
  };
});
vi.mock("./ExternalAppPresets", () => ({ default: () => null }));
vi.mock("../utils/antdMessage", () => ({
  message: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 42 }),
}));

function translate(key: string) {
  return key;
}

const output = {
  path: "/studio/output/run1/release/final_video.mp4",
  filename: "final_video.mp4",
  playbackUrl: "octop://app/video/rerender/test-capability",
  fingerprint: "fresh-output",
  size: 1024,
  modifiedAt: Date.now(),
};

function openDialog() {
  const onClose = vi.fn();
  const view = render(<VideoReRenderModal open onClose={onClose} />);
  return { ...view, onClose };
}

async function startRender() {
  const start = await screen.findByRole("button", {
    name: "videoReRender.start",
  });
  await waitFor(() => expect(start).toBeEnabled());
  expect(mocks.render).not.toHaveBeenCalled();
  fireEvent.click(start);
}

describe("VideoReRenderModal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.legacyShell = false;
    mocks.remakeShell = false;
    const getComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
      getComputedStyle(element),
    );
    localStorage.setItem("octop:capsule-cinema:workspace-dir", "run1");
    mocks.render.mockResolvedValue({
      ok: true,
      data: { ok: true, data: { output_path: output.path } },
    });
    mocks.resolve.mockImplementation(
      async (_app, _workspace, _path, startedAt) => (startedAt ? output : null),
    );
    mocks.open.mockResolvedValue(true);
    mocks.listWorkspaces.mockResolvedValue([]);
    mocks.checkWorkspace.mockResolvedValue("ready");
    mocks.listShots.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("shows the result in place after an explicit start and reveals the file", async () => {
    const { onClose } = openDialog();
    await startRender();

    await waitFor(() =>
      expect(screen.getByText(output.filename)).toBeVisible(),
    );
    expect(screen.getByRole("dialog").querySelector("video")).toHaveAttribute(
      "src",
      output.playbackUrl,
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.render).toHaveBeenCalledWith(
      mocks.entry.id,
      expect.objectContaining({
        tool: "reassemble_workspace",
        payload: { workspace_dir: "/studio/output/run1" },
      }),
    );
    expect(mocks.resolve).toHaveBeenLastCalledWith(
      mocks.entry.id,
      "/studio/output/run1",
      output.path,
      expect.any(Number),
      expect.any(Object),
    );

    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    fireEvent.click(screen.getByRole("button", { name: "videoReRender.play" }));
    expect(play).toHaveBeenCalledOnce();

    fireEvent.click(
      screen.getByRole("button", { name: "videoReRender.showInFolder" }),
    );
    await waitFor(() =>
      expect(mocks.open).toHaveBeenCalledWith(
        "studio",
        "/studio/output/run1",
        output.path,
        "reveal",
      ),
    );
  });

  it("explains that a planning-only project needs shot clips before rendering", async () => {
    mocks.checkWorkspace.mockResolvedValue("planningOnly");
    openDialog();
    await startRender();

    expect(
      await screen.findByText("videoReRender.workspace.planningOnly"),
    ).toBeInTheDocument();
    expect(mocks.checkWorkspace).toHaveBeenCalledWith(
      "studio",
      "/studio/output/run1",
    );
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it("opens the local editor from the original re-render dialog for a saved remake project", async () => {
    mocks.remakeShell = true;
    mocks.checkWorkspace.mockResolvedValue("planningOnly");
    mocks.findRemakeWorkspace.mockResolvedValue({
      appId: "rea-video",
      jobId: "job-1",
      outDir: "/breakdown",
    });
    mocks.localRemake.mockResolvedValue({
      status: "ready",
      state: {
        draft: {
          aspect: "9:16",
          resolution: 720,
          fit: "pad",
          musicVolume: 0.2,
          musicSource: "none",
          shots: [],
        },
        sourceAvailable: true,
        videoIds: [],
        voiceIds: [],
        hasMusic: false,
        hasReferenceDialogue: false,
        hasReferenceMusic: false,
      },
    });
    openDialog();

    fireEvent.click(
      await screen.findByRole("button", {
        name: "videoBreakdown.localRemake.title",
      }),
    );
    await waitFor(() =>
      expect(mocks.localRemake).toHaveBeenCalledWith(
        "rea-video",
        "job-1",
        "/breakdown",
        { action: "load" },
        "studio",
      ),
    );
    expect(
      await screen.findByRole("button", {
        name: "videoBreakdown.localRemake.render",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("videoReRender.title")).toBeNull();
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it.each([
    [
      "Command exited with code 1.",
      { ok: false, error: "Command exited with code 1." },
    ],
    [
      "Video assembly failed",
      {
        ok: true,
        data: { status: "failed", message: "Video assembly failed" },
      },
    ],
  ])(
    "shows the studio error (%s) despite successful MCP delivery",
    async (error, data) => {
      mocks.render.mockResolvedValue({ ok: true, data });
      openDialog();
      await startRender();

      // The alert text reaches the DOM before antd's appear animation has
      // settled its styles, so a bare findByText can observe the element
      // before it is visible. Poll the visibility, like the other assertions
      // in this file do.
      await waitFor(() => expect(screen.getByText(error)).toBeVisible());
      expect(screen.queryByText("videoReRender.outputMissing")).toBeNull();
      expect(mocks.resolve).toHaveBeenCalledTimes(1);
    },
  );

  it("restores the previous result without another render and retains it if a new result is missing", async () => {
    const view = openDialog();
    await startRender();
    await waitFor(() =>
      expect(screen.getByText(output.filename)).toBeVisible(),
    );
    view.unmount();

    mocks.resolve.mockImplementation(
      async (_app, _workspace, _path, startedAt) => (startedAt ? null : output),
    );
    openDialog();
    await waitFor(() =>
      expect(screen.getByText(output.filename)).toBeVisible(),
    );
    expect(
      screen.getByRole("heading", { name: "videoReRender.previousResult" }),
    ).toBeVisible();
    expect(mocks.render).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: "videoReRender.again" }),
    );
    expect(
      await screen.findByText("videoReRender.outputMissing"),
    ).toBeVisible();
    expect(screen.getByText(output.filename)).toBeVisible();
  });

  it("reports a previous result that is no longer available", async () => {
    localStorage.setItem(
      "octop:capsule-cinema:last-result:42",
      JSON.stringify({
        appId: "studio",
        workspaceDir: "/studio/output/run1",
        path: output.path,
        filename: output.filename,
        fingerprint: output.fingerprint,
        completedAt: Date.now(),
      }),
    );
    mocks.resolve.mockResolvedValue(null);
    openDialog();

    expect(
      await screen.findByText("videoReRender.previousUnavailable"),
    ).toBeInTheDocument();
    expect(
      (await screen.findByRole("dialog")).querySelector("video"),
    ).toBeNull();
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it("keeps re-rendering available in a desktop shell without an inline preview bridge", async () => {
    mocks.legacyShell = true;
    const { onClose } = openDialog();
    await startRender();

    await waitFor(() =>
      expect(
        screen.getByText("videoReRender.previewUnavailable"),
      ).toBeVisible(),
    );
    expect(mocks.render).toHaveBeenCalledOnce();
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("drops a remembered workspace that belongs to another studio", async () => {
    // A breakdown folder left behind by another tool. The studio would
    // refuse it, so the dialog drops it instead of offering a choice that
    // cannot work — and it says so rather than failing silently.
    localStorage.setItem(
      "octop:capsule-cinema:workspace-dir",
      "D:/rea-video/out",
    );
    openDialog();

    expect(
      await screen.findByText("videoReRender.workspaceDropped"),
    ).toBeInTheDocument();
    // The unusable path is not offered as a selection any more.
    expect(
      (await screen.findByRole("dialog")).querySelector("input")?.value,
    ).toBe("");

    fireEvent.click(
      await screen.findByRole("button", { name: "videoReRender.start" }),
    );
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it("offers the studio's own workspaces as choices", async () => {
    // The list comes from the shell, which scans the studio's output tree.
    mocks.listWorkspaces.mockResolvedValue([
      {
        path: "/studio/output/run_01",
        name: "run_01",
        hasVideo: true,
        modifiedAt: 2,
      },
      {
        path: "/studio/output/run_02",
        name: "run_02",
        hasVideo: false,
        modifiedAt: 1,
      },
    ]);
    openDialog();

    // The picker replaces the free-text field when workspaces are known.
    const picker = await screen.findByRole("combobox");
    fireEvent.mouseDown(picker);
    // Both workspaces are offered; a workspace without a finished video is
    // marked as such.
    await waitFor(() =>
      expect(screen.getAllByText(/run_01/).length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText(/run_02/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/videoReRender\.workspaceNoVideo/).length,
    ).toBeGreaterThan(0);
  });

  it("falls back to typing a path when the studio has no workspace to offer", async () => {
    mocks.listWorkspaces.mockResolvedValue([]);
    openDialog();

    // Without a list there is nothing to pick, so the path field stays.
    expect(
      (await screen.findByRole("dialog")).querySelector("input"),
    ).not.toBeNull();
  });

  it("refuses a picked folder outside the studio as soon as it is picked", async () => {
    mocks.pickDirectory.mockResolvedValue("D:/rea-video/out");
    const view = openDialog();
    const dialog = await screen.findByRole("dialog");
    await screen.findByText("videoReRender.studioFound");

    fireEvent.click(
      await screen.findByRole("button", {
        name: "videoReRender.pickFolder",
      }),
    );

    expect(
      await screen.findByText("videoReRender.workspaceOutsideOutput"),
    ).toBeInTheDocument();
    // The rejected path never becomes the selection or a remembered one.
    expect(dialog.querySelector("input")?.value).toBe("run1");
    expect(
      localStorage.getItem("octop:capsule-cinema:workspace-dir:42"),
    ).toBeNull();
    view.unmount();
  });

  it("accepts a picked folder inside the studio and remembers it", async () => {
    mocks.pickDirectory.mockResolvedValue("/studio/output/run2");
    openDialog();
    await screen.findByText("videoReRender.studioFound");

    fireEvent.click(
      await screen.findByRole("button", {
        name: "videoReRender.pickFolder",
      }),
    );

    await waitFor(() =>
      expect(
        localStorage.getItem("octop:capsule-cinema:workspace-dir:42"),
      ).toBe("/studio/output/run2"),
    );
    expect(
      screen.queryByText("videoReRender.workspaceOutsideOutput"),
    ).toBeNull();
  });

  it("rejects a typed path outside the studio when the field loses focus", async () => {
    // No remembered path means the free-text field is rendered instead of
    // the workspace picker.
    localStorage.clear();
    openDialog();
    await screen.findByText("videoReRender.studioFound");
    const dialog = await screen.findByRole("dialog");
    const input = dialog.querySelector("input");
    expect(input).not.toBeNull();

    fireEvent.change(input!, { target: { value: "D:/rea-video/out" } });
    fireEvent.blur(input!);

    expect(
      await screen.findByText("videoReRender.workspaceOutsideOutput"),
    ).toBeInTheDocument();
    expect(
      localStorage.getItem("octop:capsule-cinema:workspace-dir:42"),
    ).toBeNull();
  });

  it("reports the studio's own failure instead of looking for a missing video", async () => {
    // The studio answers a failed render with `ok: false` inside a call the
    // transport considered fine. That verdict has to reach the user.
    mocks.render.mockResolvedValue({
      ok: true,
      data: {
        ok: false,
        status: "failed",
        data: {},
        issues: [],
        error: "Command exited with code 1.",
        stderr_tail:
          "错误：workspace_dir must be under D:\\capsule-cinema\\output",
      },
    });
    openDialog();

    fireEvent.click(
      await screen.findByRole("button", { name: "videoReRender.start" }),
    );

    expect(
      await screen.findByText("Command exited with code 1."),
    ).toBeInTheDocument();
    // Only the pre-render baseline check may resolve; no finished output is
    // ever looked up or opened after the studio reported a failure.
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
    expect(mocks.resolve.mock.calls[0][4]).toEqual({ baselineOnly: true });
    expect(mocks.open).not.toHaveBeenCalled();
    expect(screen.queryByText("videoReRender.outputMissing")).toBeNull();
  });

  it("offers to regenerate a single shot of the selected workspace", async () => {
    // The studio repairs one shot at a time; the page lists the shots and
    // pre-fills the prompts the studio would reuse.
    mocks.listShots.mockResolvedValue([
      {
        id: 1,
        label: "opening shot",
        hasVideo: true,
        imagePrompt: "a cat",
        videoPrompt: "a cat walking",
      },
      {
        id: 2,
        label: "closing shot",
        hasVideo: false,
        imagePrompt: "a dog",
        videoPrompt: "a dog running",
      },
    ]);
    mocks.repair.mockResolvedValue({ ok: true, data: { ok: true } });
    openDialog();

    expect(
      await screen.findByText("videoReRender.repairTitle"),
    ).toBeInTheDocument();
    expect(await screen.findByDisplayValue("a cat")).toBeInTheDocument();
    expect(screen.getByDisplayValue("a cat walking")).toBeInTheDocument();
    expect(mocks.listShots).toHaveBeenCalledWith(
      mocks.entry,
      "/studio/output/run1",
    );

    // Confirming the action sends the shot id and the edited prompts.
    fireEvent.change(screen.getByDisplayValue("a cat walking"), {
      target: { value: "a cat running" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "videoReRender.repairAction" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "videoReRender.repairConfirmOk",
      }),
    );

    await waitFor(() =>
      expect(mocks.repair).toHaveBeenCalledWith(
        mocks.entry,
        expect.objectContaining({
          workspaceDir: "/studio/output/run1",
          sceneId: 1,
          videoPrompt: "a cat running",
        }),
      ),
    );
    expect(
      await screen.findByText("videoReRender.repairDone"),
    ).toBeInTheDocument();
  });

  it("reports a shot repair the studio refused", async () => {
    mocks.listShots.mockResolvedValue([
      {
        id: 1,
        label: "opening shot",
        hasVideo: true,
        imagePrompt: "a cat",
        videoPrompt: "a cat walking",
      },
    ]);
    mocks.repair.mockResolvedValue({
      ok: true,
      data: {
        ok: false,
        status: "failed",
        error: "Missing required env var: ARK_API_KEY",
        stderr_tail: "错误：图片生成失败（engine=volcengine-seedream）",
      },
    });
    openDialog();

    fireEvent.click(
      await screen.findByRole("button", {
        name: "videoReRender.repairAction",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "videoReRender.repairConfirmOk",
      }),
    );

    expect(
      await screen.findByText("Missing required env var: ARK_API_KEY"),
    ).toBeInTheDocument();
    expect(screen.queryByText("videoReRender.repairDone")).toBeNull();
  });
});
