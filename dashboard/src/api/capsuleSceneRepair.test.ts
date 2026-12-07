import { describe, expect, it, vi, beforeEach } from "vitest";

import { readSceneMediaPaths, repairScene } from "./capsuleCinema";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("./externalApps", () => ({
  invokeExternalApp: mocks.invoke,
  listExternalApps: vi.fn(async () => []),
}));

const entry = {
  id: "studio",
  name: "Capsule Cinema",
  path: "D:\\capsule-cinema",
};

describe("repairScene", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks the studio for one scene, not the whole video", async () => {
    mocks.invoke.mockResolvedValue({ ok: true, data: { ok: true, data: {} } });

    await repairScene(entry, {
      workspaceDir: "D:\\capsule-cinema\\output\\run_01",
      sceneId: 3,
    });

    expect(mocks.invoke).toHaveBeenCalledWith("studio", {
      tool: "repair_scene",
      payload: {
        workspace_dir: "D:\\capsule-cinema\\output\\run_01",
        scene_id: 3,
      },
      timeoutMs: expect.any(Number),
    });
  });

  it("passes replacement prompts and the skip flag through", async () => {
    mocks.invoke.mockResolvedValue({ ok: true, data: { ok: true, data: {} } });

    await repairScene(entry, {
      workspaceDir: "run_01",
      sceneId: 1,
      imagePrompt: "a stiller morning",
      videoPrompt: "slower pan",
      skipImage: true,
    });

    const payload = mocks.invoke.mock.calls[0][1].payload;
    expect(payload.image_prompt).toBe("a stiller morning");
    expect(payload.video_prompt).toBe("slower pan");
    expect(payload.skip_image).toBe(true);
  });
});

describe("readSceneMediaPaths", () => {
  it("reads the paths the studio reported", () => {
    const paths = readSceneMediaPaths({
      ok: true,
      code: "",
      message: "",
      data: {
        ok: true,
        data: {
          image_path:
            "D:\\studio\\output\\run_01\\work\\images\\scene_01_v1.png",
          video_path:
            "D:\\studio\\output\\run_01\\work\\videos\\scene_01_v1.mp4",
        },
      },
    });
    expect(paths.imagePath).toContain("scene_01_v1.png");
    expect(paths.videoPath).toContain("scene_01_v1.mp4");
  });

  it("reads the paths from the outer envelope too", () => {
    const paths = readSceneMediaPaths({
      ok: true,
      code: "",
      message: "",
      data: {
        ok: true,
        image_path: "D:\\studio\\output\\run_01\\work\\images\\scene_02_v1.png",
      },
    });
    expect(paths.imagePath).toContain("scene_02_v1.png");
    expect(paths.videoPath).toBeUndefined();
  });

  it("reports nothing when the studio said nothing", () => {
    expect(readSceneMediaPaths(null)).toEqual({});
    expect(
      readSceneMediaPaths({
        ok: true,
        code: "",
        message: "",
        data: { ok: true, data: {} },
      }),
    ).toEqual({});
  });
});
