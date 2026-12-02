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
  open: vi.fn(),
  listWorkspaces: vi.fn(),
  legacyShell: false,
  entry: { id: "studio", name: "Capsule Cinema", path: "/studio" },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate }),
}));
vi.mock("../api/capsuleCinema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/capsuleCinema")>()),
  loadCapsuleCinemaEntry: async () => mocks.entry,
  reassembleWorkspace: mocks.render,
}));
vi.mock("../utils/desktopBridge", () => {
  const bridge = {
    externalApps: {},
    capsuleWorkspaces: { list: mocks.listWorkspaces },
    rerenderResult: { resolve: mocks.resolve, open: mocks.open },
  };
  const legacyBridge = { externalApps: bridge.externalApps };
  return {
    getDesktopBridge: () => (mocks.legacyShell ? legacyBridge : bridge),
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
    const getComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
      getComputedStyle(element),
    );
    localStorage.setItem("octop:capsule-cinema:workspace-dir", "run1");
    mocks.render.mockResolvedValue({
      ok: true,
      data: { output_path: output.path },
    });
    mocks.resolve.mockImplementation(
      async (_app, _workspace, _path, startedAt) => (startedAt ? output : null),
    );
    mocks.open.mockResolvedValue(true);
    mocks.listWorkspaces.mockResolvedValue([]);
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
      mocks.entry,
      "/studio/output/run1",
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
    localStorage.setItem("octop:capsule-cinema:workspace-dir", "D:/rea-video/out");
    openDialog();

    expect(await screen.findByText("videoReRender.workspaceDropped")).toBeInTheDocument();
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
      { path: "/studio/output/run_01", name: "run_01", hasVideo: true, modifiedAt: 2 },
      { path: "/studio/output/run_02", name: "run_02", hasVideo: false, modifiedAt: 1 },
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
    expect(screen.getAllByText(/videoReRender\.workspaceNoVideo/).length).toBeGreaterThan(0);
  });

  it("falls back to typing a path when the studio has no workspace to offer", async () => {
    mocks.listWorkspaces.mockResolvedValue([]);
    openDialog();

    // Without a list there is nothing to pick, so the path field stays.
    expect(
      (await screen.findByRole("dialog")).querySelector("input"),
    ).not.toBeNull();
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
        stderr_tail: "错误：workspace_dir must be under D:\\capsule-cinema\\output",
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
});
