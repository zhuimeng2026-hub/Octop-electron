import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import zh from "../../locales/zh.json";
import CapsuleCreateWorkbench from "./index";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate }),
}));

function translate(key: string, options?: Record<string, unknown>) {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, segment) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[segment]
          : undefined,
      zh,
    );
  return String(value ?? options?.defaultValue ?? key).replace(
    /\{\{(\w+)\}\}/g,
    (match, name: string) => String(options?.[name] ?? match),
  );
}

vi.mock("../../api/request", () => ({
  getAuthToken: () => "token-1",
}));

vi.mock("../../api/localLibrary", () => ({
  isLocalLibraryAvailable: () => false,
  localLibrary: {
    listProducts: vi.fn(async () => []),
    productAssets: vi.fn(async () => []),
    previewUrl: vi.fn(async () => null),
  },
}));

const quote = {
  control: "budget",
  status: "ok",
  quoteId: "quote-1",
  model: "model-a",
  effectiveMaxTokens: 4096,
  pricingVersion: 1,
  quotaPerCredit: 100,
  estimatedQuota: 10,
  estimatedCredits: "0.1",
  availableQuota: 1000,
  availableCredits: "10",
  walletCredits: "10",
  appLimitRemainingCredits: "10",
  heldCredits: "0",
  shortfallQuota: null,
  shortfallCredits: null,
  shortfallScope: null,
  sufficient: true,
  asOf: null,
  submittable: true,
};

const billing = {
  taskId: "task-1",
  callId: "call-1",
  status: "payment_required",
  quote,
};

const project = {
  id: "0c5f9a1e-2a7e-4f5e-9d3f-1d2e3f4a5b6c",
  turns: [
    {
      text: "做一个 15 秒城市通勤短片",
      draft: {
        revision: 1,
        brief: "做一个 15 秒城市通勤短片",
        aspectRatio: "9:16",
        shots: [
          { id: "s1", seconds: 5, description: "清晨地铁进站" },
          { id: "s2", seconds: 5, description: "通勤人群走过闸机" },
        ],
      },
      billing,
    },
  ],
  jobs: [],
};

function installBridge() {
  (window as unknown as Record<string, unknown>).octopCapsuleCreate = {
    invoke,
  };
}

describe("CapsuleCreateWorkbench", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    invoke.mockImplementation(
      async (_token: string, request: { op: string }) => {
        if (request.op === "list") return { ok: true, projects: [] };
        if (request.op === "quote")
          return {
            ok: true,
            projectId: project.id,
            billing,
            expiresAt: 9_999_999_999_999,
          };
        if (request.op === "confirm") return { ok: true, project };
        return { ok: false, code: "INVALID_INPUT" };
      },
    );
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).octopCapsuleCreate;
  });

  it("shows the unavailable notice and exits when the bridge is absent", () => {
    const onExit = vi.fn();
    render(
      <CapsuleCreateWorkbench
        accountKey="42"
        projectKey="draft:inbox"
        onExit={onExit}
      />,
    );
    expect(screen.getByText("原创视频工作台不可用")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回原向导" }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("quotes first and confirms with the quote id before showing the storyboard", async () => {
    installBridge();
    render(
      <CapsuleCreateWorkbench
        accountKey="42"
        projectKey="draft:inbox"
        onExit={vi.fn()}
      />,
    );

    const brief = await screen.findByLabelText("原创视频简报");
    fireEvent.change(brief, {
      target: { value: "做一个 15 秒城市通勤短片" },
    });
    fireEvent.click(screen.getByRole("button", { name: "获取报价" }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("token-1", {
        op: "quote",
        expectedRevision: 0,
        text: "做一个 15 秒城市通勤短片",
        aspectRatio: "9:16",
      });
    });
    // Nothing was confirmed before the user clicked the quote confirmation.
    expect(
      invoke.mock.calls.some(([, request]) => request.op === "confirm"),
    ).toBe(false);

    const confirmButton = await screen.findByRole("button", {
      name: /确认调用（预估 0\.1 积分）/,
    });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("token-1", {
        op: "confirm",
        projectId: project.id,
        expectedRevision: 0,
        quoteId: "quote-1",
        confirmed: true,
      });
    });
    expect(await screen.findByText("清晨地铁进站")).toBeTruthy();
    expect(screen.getByText("通勤人群走过闸机")).toBeTruthy();
    expect(screen.getAllByText("版本 1").length).toBeGreaterThan(0);
  });

  it("maps a failure code to localized text and keeps the workbench usable", async () => {
    installBridge();
    invoke.mockImplementation(
      async (_token: string, request: { op: string }) => {
        if (request.op === "list") return { ok: true, projects: [] };
        return { ok: false, code: "STALE_REVISION" };
      },
    );
    render(
      <CapsuleCreateWorkbench
        accountKey="42"
        projectKey="draft:inbox"
        onExit={vi.fn()}
      />,
    );
    const brief = await screen.findByLabelText("原创视频简报");
    fireEvent.change(brief, { target: { value: "城市通勤短片" } });
    fireEvent.click(screen.getByRole("button", { name: "获取报价" }));
    expect(
      await screen.findByText("版本已过期：请重新读取项目后再试。"),
    ).toBeTruthy();
  });
});
