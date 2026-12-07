import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import CapsuleSceneTryPanel from "./CapsuleSceneTryPanel";

/**
 * Trying one shot on its own.
 *
 * Regenerating a single scene costs a fraction of a full render, so it is
 * the cheapest way to find out whether the studio's style fits the plan.
 */

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listExternalApps: vi.fn(async () => []),
  readSceneMedia: vi.fn(),
}));

vi.mock("../api/externalApps", () => ({
  invokeExternalApp: mocks.invoke,
  listExternalApps: mocks.listExternalApps,
}));

vi.mock("../api/capsuleCinema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/capsuleCinema")>();
  return {
    ...actual,
    loadCapsuleCinemaEntry: vi.fn(async () => ({
      id: "studio",
      name: "Capsule Cinema",
      path: "D:\\capsule-cinema",
    })),
  };
});

const WORKSPACE = "D:\\studio\\output\\run_01";

const scene = {
  sceneId: 2,
  description: "主角出场",
  duration: 6,
  imagePrompt: "a woman walks in",
  videoPrompt: "she walks slowly",
  hasImage: false,
  hasVideo: false,
};

function installBridge() {
  (window as unknown as Record<string, unknown>).octopDesktop = {
    capsuleWorkspaces: {
      list: vi.fn(async () => []),
      check: vi.fn(async () => true),
      readStoryboard: vi.fn(async () => ({ total: 1, scenes: [scene] })),
      readSceneMedia: mocks.readSceneMedia,
    },
  };
}

describe("CapsuleSceneTryPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installBridge();
    mocks.invoke.mockResolvedValue({
      ok: true,
      code: "",
      message: "",
      data: {
        ok: true,
        data: {
          image_path:
            "D:\\studio\\output\\run_01\\work\\images\\scene_02_v1.png",
          video_path:
            "D:\\studio\\output\\run_01\\work\\videos\\scene_02_v1.mp4",
        },
      },
    });
    mocks.readSceneMedia.mockImplementation(
      async (_appId: string, _workspace: string, path: string) => ({
        filename: path.split(/[\\/]/).pop() ?? "",
        kind: path.endsWith(".png") ? "image" : "video",
        size: 1024,
        modifiedAt: 1,
        playbackUrl: path.endsWith(".png")
          ? "octop://app/video/scene/token-image"
          : "octop://app/video/scene/token-video",
      }),
    );
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).octopDesktop;
  });

  it("shows the shot's prompts so they can be adjusted before spending money", async () => {
    render(
      <CapsuleSceneTryPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        scene={scene}
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(
        (screen.getByDisplayValue("a woman walks in") as HTMLTextAreaElement)
          .value,
      ).toBe("a woman walks in");
    });
    expect(
      (screen.getByDisplayValue("she walks slowly") as HTMLTextAreaElement)
        .value,
    ).toBe("she walks slowly");
  });

  it("asks the studio for that one scene only", async () => {
    render(
      <CapsuleSceneTryPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        scene={scene}
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("生成这一个镜头")).toBeTruthy();
    });
    fireEvent.click(screen.getByText("生成这一个镜头"));

    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledTimes(1);
    });
    const [appId, options] = mocks.invoke.mock.calls[0];
    expect(appId).toBe("studio");
    expect(options.tool).toBe("repair_scene");
    expect(options.payload.scene_id).toBe(2);
    expect(options.payload.workspace_dir).toBe(WORKSPACE);
  });

  it("shows the media the studio produced", async () => {
    render(
      <CapsuleSceneTryPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        scene={scene}
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("生成这一个镜头")).toBeTruthy();
    });
    fireEvent.click(screen.getByText("生成这一个镜头"));

    await waitFor(() => {
      expect(
        screen.getAllByText("镜头 #2 已生成，结果如下。").length,
      ).toBeGreaterThan(0);
    });
    const image = document.querySelector("img") as HTMLImageElement | null;
    const video = document.querySelector("video") as HTMLVideoElement | null;
    expect(image?.getAttribute("src")).toBe(
      "octop://app/video/scene/token-image",
    );
    expect(video?.getAttribute("src")).toBe(
      "octop://app/video/scene/token-video",
    );
  });

  it("reports a failed run instead of pretending it worked", async () => {
    mocks.invoke.mockResolvedValue({
      ok: true,
      code: "",
      message: "",
      data: { ok: false, error: { message: "分镜 2 缺少图片 prompt" } },
    });
    render(
      <CapsuleSceneTryPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        scene={scene}
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("生成这一个镜头")).toBeTruthy();
    });
    fireEvent.click(screen.getByText("生成这一个镜头"));

    await waitFor(() => {
      expect(screen.getByText("分镜 2 缺少图片 prompt")).toBeTruthy();
    });
    expect(screen.queryAllByText("镜头 #2 已生成，结果如下。")).toHaveLength(0);
  });
});
