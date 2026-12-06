import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import CapsuleStoryboardPanel from "./CapsuleStoryboardPanel";

/**
 * The storyboard review panel.
 *
 * A handoff to the studio produces a shot list and nothing else — no
 * picture, no cost. This panel is what makes that list visible, so the user
 * can decide whether the plan is worth rendering before the studio spends
 * anything.
 */

function installBridge(overrides: Record<string, unknown> = {}) {
  const readStoryboard = vi.fn(async () => ({
    total: 2,
    scenes: [
      {
        sceneId: 1,
        description: "开场：城市清晨",
        duration: 4,
        imagePrompt: "清晨的城市街道",
        videoPrompt: "A city street at dawn",
        hasImage: false,
        hasVideo: false,
      },
      {
        sceneId: 2,
        description: "主角出场",
        duration: 6,
        imagePrompt: "a woman walks in",
        videoPrompt: "she walks slowly",
        hasImage: true,
        hasVideo: false,
      },
    ],
  }));
  (window as unknown as Record<string, unknown>).octopDesktop = {
    capsuleWorkspaces: {
      list: vi.fn(async () => []),
      check: vi.fn(async () => true),
      readStoryboard,
    },
    ...overrides,
  };
  return { readStoryboard };
}

describe("CapsuleStoryboardPanel", () => {
  beforeEach(() => {
    installBridge();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).octopDesktop;
    // ``clearAllMocks`` rather than ``restoreAllMocks``: the shared setup
    // installs ``window.matchMedia`` as a ``vi.fn()`` with an implementation,
    // and restoring would strip it — antd's Table then reads ``undefined``
    // out of the media query list and throws.
    vi.clearAllMocks();
  });

  it("shows the shot list the shell read", async () => {
    render(
      <CapsuleStoryboardPanel
        appId="studio"
        workspaceDir="D:\\studio\\output\\run_01"
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("开场：城市清晨")).toBeTruthy();
    });
    expect(screen.getByText("主角出场")).toBeTruthy();
    // The shot numbers are the ids the studio's own repair_scene accepts.
    expect(screen.getByText("#1")).toBeTruthy();
    expect(screen.getByText("#2")).toBeTruthy();
    expect(screen.getByText("4s")).toBeTruthy();
    // The prompt is what the studio would send to the model.
    expect(screen.getByText("清晨的城市街道")).toBeTruthy();
  });

  it("marks a shot that already has media apart from one that is only planned", async () => {
    render(
      <CapsuleStoryboardPanel
        appId="studio"
        workspaceDir="D:\\studio\\output\\run_01"
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("已有画面")).toBeTruthy();
    });
    expect(screen.getByText("仅分镜")).toBeTruthy();
  });

  it("reports an empty storyboard instead of an empty table", async () => {
    installBridge({
      capsuleWorkspaces: {
        list: vi.fn(async () => []),
        check: vi.fn(async () => true),
        readStoryboard: vi.fn(async () => ({ total: 0, scenes: [] })),
      },
    });
    render(
      <CapsuleStoryboardPanel
        appId="studio"
        workspaceDir="D:\\studio\\output\\run_01"
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("这个工作区的分镜表是空的。")).toBeTruthy();
    });
  });

  it("stays out of the way on a shell that cannot read the storyboard", async () => {
    (window as unknown as Record<string, unknown>).octopDesktop = {
      capsuleWorkspaces: {
        list: vi.fn(async () => []),
        check: vi.fn(async () => true),
      },
    };
    render(
      <CapsuleStoryboardPanel
        appId="studio"
        workspaceDir="D:\\studio\\output\\run_01"
      />,
    );
    // No table, no error: the older shell simply cannot offer the review.
    expect(screen.queryByText("开场：城市清晨")).toBeNull();
  });

  it("hands the picked scene to the caller", async () => {
    const onTryScene = vi.fn();
    render(
      <CapsuleStoryboardPanel
        appId="studio"
        workspaceDir="D:\\studio\\output\\run_01"
        onTryScene={onTryScene}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("开场：城市清晨")).toBeTruthy();
    });
    const buttons = screen.getAllByText("试做此镜");
    buttons[0]?.click();
    expect(onTryScene).toHaveBeenCalledTimes(1);
    expect(onTryScene.mock.calls[0]?.[0]).toMatchObject({
      sceneId: 1,
      description: "开场：城市清晨",
    });
  });
});
