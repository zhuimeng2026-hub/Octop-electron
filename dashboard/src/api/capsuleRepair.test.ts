import { describe, expect, it, vi } from "vitest";

import { repairScene, unwrapCapsuleCinemaResult } from "./capsuleCinema";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("./externalApps", () => ({
  invokeExternalApp: mocks.invoke,
  listExternalApps: vi.fn(async () => []),
  listManagedComponents: vi.fn(async () => []),
}));

vi.mock("../utils/desktopBridge", () => ({
  getDesktopBridge: () => undefined,
}));

const entry = { id: "studio", name: "Capsule Cinema", path: "/studio" };

describe("repairScene", () => {
  it("sends the shot id and only the prompts the caller set", async () => {
    mocks.invoke.mockResolvedValue({ ok: true, data: { ok: true } });
    await repairScene(entry, {
      workspaceDir: "/studio/output/run_01",
      sceneId: "2",
      videoPrompt: "a dog running",
    });
    expect(mocks.invoke).toHaveBeenCalledWith("studio", {
      tool: "repair_scene",
      payload: {
        workspace_dir: "/studio/output/run_01",
        scene_id: "2",
        video_prompt: "a dog running",
      },
      timeoutMs: expect.any(Number),
    });
  });

  it("carries skip_image when the caller keeps the existing image", async () => {
    mocks.invoke.mockResolvedValue({ ok: true, data: { ok: true } });
    await repairScene(entry, {
      workspaceDir: "/studio/output/run_01",
      sceneId: "1",
      skipImage: true,
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      "studio",
      expect.objectContaining({
        payload: expect.objectContaining({ skip_image: true }),
      }),
    );
  });
});

describe("unwrapCapsuleCinemaResult", () => {
  it("surfaces the studio's stderr tail for an actionable failure", () => {
    // A failing wrapper script puts the reason on stderr while the envelope
    // only carries "Command exited with code 1.".
    const outcome = unwrapCapsuleCinemaResult({
      ok: true,
      code: "",
      message: "调用成功",
      data: {
        ok: false,
        status: "failed",
        error: "Command exited with code 1.",
        stderr_tail:
          "错误：图片生成失败：Missing required env var: ARK_API_KEY",
      },
    });
    expect(outcome?.ok).toBe(false);
    expect(outcome?.error).toBe("Command exited with code 1.");
    expect(outcome?.stderrTail).toContain("ARK_API_KEY");
  });
});
