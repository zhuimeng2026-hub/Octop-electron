import { describe, expect, it, vi, beforeEach } from "vitest";

import {
  handoffBreakdown,
  handoffBreakdownToStudio,
  pickBreakdownHandoff,
  readHandoffError,
  readWorkspaceDir,
} from "./capHandoff";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  check: vi.fn(),
  loadReaVideoEntry: vi.fn(async () => ({
    id: "rea",
    name: "rea-video",
    path: "",
  })),
  exportStoryboard: vi.fn(async () => null as string | null),
}));

vi.mock("./externalApps", () => ({
  invokeExternalApp: mocks.invoke,
  listExternalApps: vi.fn(async () => []),
}));

vi.mock("../utils/desktopBridge", () => ({
  getDesktopBridge: () => ({
    capsuleWorkspaces: { check: mocks.check },
  }),
}));

vi.mock("./capsuleCinema", () => ({
  loadCapsuleCinemaEntry: vi.fn(async () => ({
    id: "studio",
    name: "Capsule Cinema",
    path: "/studio",
  })),
}));

vi.mock("./reaVideo", () => ({
  loadReaVideoEntry: mocks.loadReaVideoEntry,
  exportReaVideoStoryboard: mocks.exportStoryboard,
  // Keep the real path guard: the degradation cases depend on it.
  isStudioStoryboardPath: (path: string) =>
    /^([a-z]:\/|\/).*\/output\/[^/]+\/storyboard\.json$/i.test(path),
}));

const entry = { id: "studio", name: "Capsule Cinema", path: "/studio" };

describe("capHandoff", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.check.mockResolvedValue(true);
    mocks.loadReaVideoEntry.mockResolvedValue({
      id: "rea",
      name: "rea-video",
      path: "",
    });
    mocks.exportStoryboard.mockResolvedValue(null);
  });

  it("reads the workspace from the studio envelope", () => {
    expect(
      readWorkspaceDir({
        ok: true,
        code: "",
        message: "",
        data: { ok: true, data: { workspace_dir: "/studio/output/run_01" } },
      }),
    ).toBe("/studio/output/run_01");
    // Some branches report it one level up.
    expect(
      readWorkspaceDir({
        ok: true,
        code: "",
        message: "",
        data: { ok: true, workspace_dir: "/studio/output/run_02" },
      }),
    ).toBe("/studio/output/run_02");
    expect(readWorkspaceDir(null)).toBe("");
  });

  it("reads the studio's own failure message", () => {
    expect(
      readHandoffError({
        ok: true,
        code: "",
        message: "",
        data: { ok: false, error: { message: "规划失败" } },
      }),
    ).toBe("规划失败");
    expect(
      readHandoffError({
        ok: true,
        code: "",
        message: "",
        data: { ok: false, error: "直接字符串" },
      }),
    ).toBe("直接字符串");
    // A successful call has no error to report.
    expect(
      readHandoffError({
        ok: true,
        code: "",
        message: "",
        data: { ok: true, data: {} },
      }),
    ).toBe("");
  });

  it("asks the studio for a storyboard only, so no provider is paid for", async () => {
    mocks.invoke.mockResolvedValue({
      ok: true,
      code: "",
      message: "",
      data: { ok: true, data: { workspace_dir: "/studio/output/run_01" } },
    });

    const result = await handoffBreakdownToStudio(entry, {
      verdict: "混合制作：实拍 70%",
      targetDuration: 30,
      aspectRatio: "9:16",
    });

    expect(result.ok).toBe(true);
    expect(result.workspaceDir).toBe("/studio/output/run_01");
    expect(mocks.invoke).toHaveBeenCalledWith("studio", {
      tool: "produce_video",
      payload: {
        requirements: "混合制作：实拍 70%",
        storyboard_only: true,
        target_duration: 30,
        aspect_ratio: "9:16",
      },
      timeoutMs: expect.any(Number),
    });
  });

  it("reports a failed handoff instead of throwing", async () => {
    mocks.invoke.mockResolvedValue({
      ok: true,
      code: "",
      message: "",
      data: {
        ok: false,
        error: { message: "workspace_dir must stay under ..." },
      },
    });

    const result = await handoffBreakdownToStudio(entry, { verdict: "x" });
    expect(result.ok).toBe(false);
    expect(result.workspaceDir).toBe("");
    expect(result.error).toBe("workspace_dir must stay under ...");
  });

  it("does not accept a workspace the studio reported for a failed run", async () => {
    // The studio reports the directory it created even when the run failed.
    // Reading only the path would hand the user a workspace with no
    // storyboard in it.
    mocks.invoke.mockResolvedValue({
      ok: true,
      code: "",
      message: "",
      data: {
        ok: false,
        error: { message: "规划任务未返回有效JSON" },
        data: {
          success: false,
          workspace_dir: "/studio/output/general_video_20260101",
          error:
            "规划任务 plan_video_production 未返回有效JSON；原始响应: Connection error.",
        },
      },
    });

    const result = await handoffBreakdownToStudio(entry, { verdict: "x" });
    expect(result.ok).toBe(false);
    expect(result.workspaceDir).toBe("");
    expect(result.error).toBe("规划任务未返回有效JSON");
  });

  it("does not accept a directory that holds no storyboard", async () => {
    mocks.invoke.mockResolvedValue({
      ok: true,
      code: "",
      message: "",
      data: { ok: true, data: { workspace_dir: "/studio/output/run_01" } },
    });
    mocks.check.mockResolvedValue(false);

    const result = await handoffBreakdownToStudio(entry, { verdict: "x" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("WORKSPACE_INCOMPLETE");
  });
});

describe("pickBreakdownHandoff", () => {
  it("hands over the remake project: it is the one the dialog can render", () => {
    expect(
      pickBreakdownHandoff(
        "/studio/output/remake-0123456789abcdef0123",
        "/studio/output/run_01",
      ),
    ).toEqual({
      kind: "remake",
      workspaceDir: "/studio/output/remake-0123456789abcdef0123",
    });
  });

  it("falls back to the studio's shot list when there is no remake project", () => {
    expect(pickBreakdownHandoff("", "/studio/output/run_01")).toEqual({
      kind: "studio",
      workspaceDir: "/studio/output/run_01",
    });
  });

  it("hands over nothing when neither artifact exists", () => {
    expect(pickBreakdownHandoff("", "")).toBeNull();
  });
});

describe("handoffBreakdown storyboard export", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.check.mockResolvedValue(true);
    mocks.loadReaVideoEntry.mockResolvedValue({
      id: "rea",
      name: "rea-video",
      path: "",
    });
    mocks.exportStoryboard.mockResolvedValue(null);
  });

  function studioSuccess() {
    return {
      ok: true,
      code: "",
      message: "",
      data: { ok: true, data: { workspace_dir: "/studio/output/run_01" } },
    };
  }

  it("passes a valid exported storyboard_path to the studio", async () => {
    mocks.exportStoryboard.mockResolvedValue(
      "/studio/output/run_01/storyboard.json",
    );
    mocks.invoke.mockResolvedValue(studioSuccess());

    const result = await handoffBreakdown({
      verdict: "混合制作",
      breakdownDir: "/out/ref",
    });

    expect(result.ok).toBe(true);
    expect(mocks.exportStoryboard).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rea" }),
      "/out/ref",
      // No product picked: the third slot stays undefined, which is what the
      // studio treats as a plain remake.
      undefined,
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      "studio",
      expect.objectContaining({
        payload: expect.objectContaining({
          storyboard_path: "/studio/output/run_01/storyboard.json",
        }),
      }),
    );
  });

  it("falls back to text-only when the export fails", async () => {
    mocks.exportStoryboard.mockResolvedValue(null);
    mocks.invoke.mockResolvedValue(studioSuccess());

    const result = await handoffBreakdown({
      verdict: "混合制作",
      breakdownDir: "/out/ref",
    });

    expect(result.ok).toBe(true);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "studio",
      expect.objectContaining({
        payload: expect.not.objectContaining({
          storyboard_path: expect.anything(),
        }),
      }),
    );
  });

  it("rejects a storyboard path outside the studio output tree", async () => {
    mocks.exportStoryboard.mockResolvedValue("/tmp/storyboard.json");
    mocks.invoke.mockResolvedValue(studioSuccess());

    const result = await handoffBreakdown({
      verdict: "x",
      breakdownDir: "/out/ref",
    });

    expect(result.ok).toBe(true);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "studio",
      expect.objectContaining({
        payload: expect.not.objectContaining({
          storyboard_path: expect.anything(),
        }),
      }),
    );
  });

  it("uses a caller-provided storyboardPath without exporting", async () => {
    mocks.invoke.mockResolvedValue(studioSuccess());

    await handoffBreakdown({
      verdict: "x",
      storyboardPath: "/studio/output/run_01/storyboard.json",
    });

    expect(mocks.exportStoryboard).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith(
      "studio",
      expect.objectContaining({
        payload: expect.objectContaining({
          storyboard_path: "/studio/output/run_01/storyboard.json",
        }),
      }),
    );
  });
});
