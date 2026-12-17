import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import CapsuleStudioProfilePanel from "./CapsuleStudioProfilePanel";

/**
 * The studio's own report about itself.
 *
 * The re-render screen used to show nothing about the agent: a folder picker
 * and a render button. These tests pin the behaviour that the studio's
 * capabilities are visible before anything is spent, and that a partial
 * answer is still shown rather than hidden.
 */

const mocks = vi.hoisted(() => ({
  profile: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string, options?: Record<string, unknown>) => {
      const text = fallback ?? key;
      return text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
        String(options?.[name] ?? ""),
      );
    },
  }),
}));

function installBridge() {
  (window as unknown as Record<string, unknown>).octopDesktop = {
    externalApps: {
      capsuleStudioProfile: mocks.profile,
    },
  };
}

describe("CapsuleStudioProfilePanel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    installBridge();
  });

  it("shows the studio's readiness and what it can make", async () => {
    mocks.profile.mockResolvedValue({
      ok: true,
      planningModelConfigured: true,
      ffmpegOk: true,
      recipeCount: 2,
      recipes: [
        {
          name: "x_lai_animal_fable",
          displayName: "动物寓言",
          summary: "一只会说话的猫讲寓言。",
          category: "story",
          requiredInputs: ["topic"],
        },
      ],
      capabilities: [
        { category: "image_generation", ready: ["seedream"], unlock: [] },
        { category: "video_generation", ready: [], unlock: ["seedance"] },
      ],
    });

    render(<CapsuleStudioProfilePanel appId="studio" />);

    await waitFor(() =>
      expect(screen.getByText("影棚 Agent 能力")).toBeTruthy(),
    );
    expect(screen.getByText("规划模型已就绪")).toBeTruthy();
    expect(screen.getByText("FFmpeg 就绪")).toBeTruthy();
    // The recipe count is the studio's own number, not a guess.
    expect(screen.getByText("2 个配方")).toBeTruthy();
    // A provider that already works, and one that needs more configuration.
    // The name and the provider share one text node, so the matcher is a
    // pattern rather than an exact string.
    expect(screen.getByText(/image_generation/)).toBeTruthy();
    expect(screen.getByText(/seedream/)).toBeTruthy();
    expect(screen.getByText(/video_generation/)).toBeTruthy();
    expect(screen.getByText(/seedance/)).toBeTruthy();
  });

  it("says so when the studio has no planning model", async () => {
    mocks.profile.mockResolvedValue({
      ok: true,
      planningModelConfigured: false,
      ffmpegOk: true,
      recipeCount: 0,
      recipes: [],
      capabilities: [],
    });

    render(<CapsuleStudioProfilePanel appId="studio" />);

    await waitFor(() =>
      expect(screen.getByText("规划模型未配置")).toBeTruthy(),
    );
  });

  it("keeps the parts that answered when one tool failed", async () => {
    mocks.profile.mockResolvedValue({
      ok: false,
      planningModelConfigured: true,
      ffmpegOk: false,
      recipeCount: 0,
      recipes: [],
      capabilities: [],
      error: "boom",
    });

    render(<CapsuleStudioProfilePanel appId="studio" />);

    await waitFor(() => expect(screen.getByText("boom")).toBeTruthy());
    // The part that did answer is still reported.
    expect(screen.getByText("规划模型已就绪")).toBeTruthy();
    expect(screen.getByText("缺少 FFmpeg")).toBeTruthy();
  });

  it("does nothing without an app id", () => {
    render(<CapsuleStudioProfilePanel appId="" />);
    expect(mocks.profile).not.toHaveBeenCalled();
  });
});
