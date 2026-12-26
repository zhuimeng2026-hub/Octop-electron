import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import CapsuleAgentPanel, { proposalToDraft } from "./CapsuleAgentPanel";
import type { CapsuleAgentPlanResult } from "../utils/desktopBridge";

const mocks = vi.hoisted(() => ({
  plan: vi.fn(),
  read: vi.fn(),
  cards: vi.fn(),
}));
const WORKSPACE = "D:\\studio\\output\\run_01";

const shots = [
  { id: "scene_01", start_ms: 0, end_ms: 4000, label: "开场" },
  { id: "scene_02", start_ms: 4000, end_ms: 8000, label: "橘猫" },
];

function installBridge() {
  (window as unknown as Record<string, unknown>).octopDesktop = {
    externalApps: {
      capsuleAgentPlan: mocks.plan,
      capsuleAgentChangeCards: mocks.cards,
      capsuleEdit: mocks.read,
    },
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

describe("CapsuleAgentPanel intent guidance", () => {
  it("tells the user how to write the intent for both paths", async () => {
    installBridge();
    render(
      <CapsuleAgentPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        onAdopt={vi.fn()}
      />,
    );

    // The panel has two paths with different requirements, so it says which
    // is which instead of leaving the user to guess from an error.
    expect(screen.getByText(/提案：先点选上面的镜头/)).toBeTruthy();
    expect(screen.getByText(/改动卡：说/)).toBeTruthy();
  });
});

describe("CapsuleAgentPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.read.mockResolvedValue({
      ok: true,
      status: "ok",
      data: { revision: "r", shots },
      issues: [],
    });
    mocks.plan.mockResolvedValue(ready);
    installBridge();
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
      mode: undefined,
    });
    // A clip the Agent asked to start from a still must reach the studio as
    // such, not as a text-to-video request.
    expect(
      proposalToDraft({
        ok: true,
        status: "ready",
        data: {
          revision: "r",
          proposal: {
            kind: "video",
            shot_id: "scene_02",
            mode: "image",
            prompt: "让橘猫跑起来",
            paid: false,
            rationale: "x",
          },
        },
        issues: [],
      }),
    ).toEqual({
      kind: "video",
      shot_id: "scene_02",
      prompt: "让橘猫跑起来",
      rect: undefined,
      voice_id: undefined,
      language: undefined,
      dialogue: undefined,
      mode: "image",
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
    mocks.read.mockResolvedValue({
      ok: true,
      status: "ok",
      data: { revision: "r", shots },
      issues: [],
    });
    installBridge();
    render(
      <CapsuleAgentPanel
        appId="studio"
        workspaceDir={WORKSPACE}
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
      // The planner reaches the relay with the signed-in token; there is no
      // session in this test, so the slot stays empty.
      undefined,
    );
    fireEvent.click(screen.getByText("采纳并填写编辑表单"));
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(adopted.mock.calls[0][0].kind).toBe("voice");
    expect(mocks.read).toHaveBeenCalledWith("studio", WORKSPACE, {
      action: "read",
    });
    expect(mocks.read).not.toHaveBeenCalledWith(
      "studio",
      WORKSPACE,
      expect.objectContaining({ action: "preview" }),
    );
  });

  it("lists candidates and never guesses a shot", async () => {
    mocks.plan.mockResolvedValue(ambiguous);
    render(<CapsuleAgentPanel appId="studio" workspaceDir={WORKSPACE} />);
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
    await waitFor(() =>
      expect(mocks.plan.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
    expect(
      mocks.plan.mock.calls.slice(1).every((call) => call[3] === "scene_01"),
    ).toBe(true);
  });

  it("plans change cards without touching the proposal path", async () => {
    mocks.cards.mockResolvedValue({
      ok: true,
      status: "ready",
      cards: [
        {
          shotId: "scene_02",
          shotLabel: "橘猫",
          changes: [
            { field: "dialogue", before: "你好", after: "今天也照常营业。" },
          ],
          rationale: "台词太生硬。",
        },
      ],
      issues: [],
      source: "model",
    });
    const adopted = vi.fn();
    render(
      <CapsuleAgentPanel
        appId="studio"
        workspaceDir={WORKSPACE}
        onAdopt={adopted}
      />,
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "把第二个镜头的台词改口语一点" },
    });
    fireEvent.click(screen.getByText("生成改动卡（只读）"));
    await waitFor(() =>
      expect(screen.getByText("今天也照常营业。")).toBeTruthy(),
    );
    // The card path is its own channel: the single-shot proposal is not
    // planned behind the user's back.
    expect(mocks.cards).toHaveBeenCalledTimes(1);
    expect(mocks.plan).not.toHaveBeenCalled();
    // Adopting one card fills the edit form; nothing is executed yet.
    fireEvent.click(screen.getByText("capsuleAgent.changeCard.adoptWording"));
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(adopted.mock.calls[0][0]).toEqual({
      kind: "voice_captions",
      shot_id: "scene_02",
      language: "zh",
      dialogue: { scene_02: "今天也照常营业。" },
    });
    // Planning the cards never asks the studio to generate anything.
    expect(mocks.read).not.toHaveBeenCalledWith(
      "studio",
      WORKSPACE,
      expect.objectContaining({ action: "preview" }),
    );
  });
});
