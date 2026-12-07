import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import CapsuleAgentPanel, { proposalToDraft } from "./CapsuleAgentPanel";
import type { CapsuleAgentPlanResult } from "../utils/desktopBridge";

const mocks = vi.hoisted(() => ({ plan: vi.fn() }));
const WORKSPACE = "D:\\studio\\output\\run_01";

const shots = [
  { id: "scene_01", start_ms: 0, end_ms: 4000, label: "开场" },
  { id: "scene_02", start_ms: 4000, end_ms: 8000, label: "橘猫" },
];

function installBridge(plan: typeof mocks.plan) {
  (window as unknown as Record<string, unknown>).octopDesktop = {
    externalApps: { capsuleAgentPlan: plan },
  };
}

const ready: CapsuleAgentPlanResult = {
  ok: true,
  status: "ready",
  data: {
    revision: "rev-1",
    proposal: {
      kind: "voice",
      shot_id: "scene_02",
      shot_label: "橘猫",
      language: "zh",
      voice_id: "windows/zh-CN/Xiaoxiao",
      dialogue: { scene_02: "你好" },
      paid: false,
      rationale: "免费音色",
    },
  },
  issues: [],
};

const ambiguous: CapsuleAgentPlanResult = {
  ok: false,
  status: "needs_disambiguation",
  data: {
    revision: "rev-1",
    candidates: shots.map((shot) => ({
      shot_id: shot.id,
      label: shot.label,
      start_ms: shot.start_ms,
      end_ms: shot.end_ms,
    })),
  },
  issues: ["没听清是哪个镜头，请点选。"],
};

describe("CapsuleAgentPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installBridge(mocks.plan);
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).octopDesktop;
  });

  it("converts a proposal into the exact CapsuleEditDialog draft", () => {
    expect(proposalToDraft(ready)).toEqual({
      kind: "voice",
      shot_id: "scene_02",
      prompt: undefined,
      rect: undefined,
      voice_id: "windows/zh-CN/Xiaoxiao",
      language: "zh",
      dialogue: { scene_02: "你好" },
    });
    const workspace: CapsuleAgentPlanResult = {
      ok: true,
      status: "ready",
      data: {
        revision: "r",
        proposal: {
          kind: "video",
          paid: false,
          rationale: "x",
          scope: "workspace",
        },
      },
      issues: [],
    };
    expect(proposalToDraft(workspace)).toBeNull();
  });

  it("plans read-only and adopts without triggering preview", async () => {
    const adopted = vi.fn();
    const preview = vi.fn();
    installBridge(Object.assign(mocks.plan, {}));
    (window as unknown as Record<string, unknown>).octopDesktop = {
      externalApps: {
        capsuleAgentPlan: mocks.plan.mockResolvedValue(ready),
        capsuleEdit: preview,
      },
    };
    render(
      <CapsuleAgentPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        shots={shots}
        onAdopt={adopted}
      />,
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "这段配音太机械" },
    });
    fireEvent.click(screen.getByText("生成提案（只读）"));
    await waitFor(() => expect(screen.getByText("免费音色")).toBeTruthy());
    expect(mocks.plan).toHaveBeenCalledWith(
      "studio",
      WORKSPACE,
      "这段配音太机械",
      "scene_01",
    );
    fireEvent.click(screen.getByText("采纳并填写编辑表单"));
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(adopted.mock.calls[0][0].kind).toBe("voice");
    expect(preview).not.toHaveBeenCalled();
  });

  it("lists candidates and never guesses a shot", async () => {
    mocks.plan.mockResolvedValue(ambiguous);
    const selected = vi.fn();
    render(
      <CapsuleAgentPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        shots={shots}
        onSelectShot={selected}
      />,
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "橘猫端面" },
    });
    fireEvent.click(screen.getByText("生成提案（只读）"));
    await waitFor(() =>
      expect(screen.getByText("没听清是哪个镜头，请点选。")).toBeTruthy(),
    );
    expect(screen.queryByText("采纳并填写编辑表单")).toBeNull();
    expect(screen.getAllByText(/橘猫/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText("开场 · 00:00.000–00:04.000"));
    expect(selected).toHaveBeenCalledWith("scene_01");
  });
});
