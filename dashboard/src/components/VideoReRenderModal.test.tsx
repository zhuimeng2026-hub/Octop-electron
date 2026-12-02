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
});
