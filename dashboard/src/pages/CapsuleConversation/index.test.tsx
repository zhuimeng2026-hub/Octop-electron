import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zh from "../../locales/zh.json";

const createInvoke = vi.hoisted(() => vi.fn());
const libraryApi = vi.hoisted(() => ({
  available: true,
  productAssets: vi.fn(),
}));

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
  return String(value ?? key).replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    String(options?.[name] ?? match),
  );
}

vi.mock("../../api/request", () => ({
  getAuthToken: () => "jwt-test",
}));

vi.mock("../../api/localLibrary", () => ({
  isLocalLibraryAvailable: () => libraryApi.available,
  localLibrary: { productAssets: libraryApi.productAssets },
}));

vi.mock("../../components/BillingQuoteConfirm", () => ({
  default: ({
    onConfirm,
    busy,
  }: {
    onConfirm: (ack: { quoteId: string }) => void;
    busy: boolean;
  }) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => onConfirm({ quoteId: "quote-1" })}
    >
      确认报价
    </button>
  ),
}));

vi.mock("../../components/BillingStatus", () => ({
  default: () => <span>billing-setup</span>,
}));

import CapsuleConversation from "./index";

const draftV1 = {
  revision: 1,
  brief: "做一个 15 秒城市通勤短片",
  aspectRatio: "9:16" as const,
  shots: [
    { id: "s1", seconds: 10, description: "地铁站晨光", kind: "video" },
    { id: "s2", seconds: 5, description: "闸机刷卡", kind: "still" },
  ],
};
const draftV2 = {
  ...draftV1,
  revision: 2,
  shots: draftV1.shots.map((shot) =>
    shot.id === "s2" ? { ...shot, description: "改成雨天" } : shot,
  ),
};
const billing = {
  taskId: "task-1",
  callId: "call-1",
  status: "payment_required",
  quote: {
    quoteId: "quote-1",
    pricingVersion: 1,
    estimatedQuota: 10,
    estimatedCredits: "1",
    submittable: true,
  },
};
const quoteReply = {
  ok: true,
  projectId: "proj-1",
  billing,
  expiresAt: Date.now() + 300000,
};
const projectReply = (project: Record<string, unknown>) => ({
  ok: true,
  project,
});

function installBridge() {
  (window as unknown as Record<string, unknown>).octopCapsuleCreate = {
    invoke: createInvoke,
  };
}

function submitBrief(brief = "做一个 15 秒城市通勤短片") {
  fireEvent.change(screen.getByLabelText("视频简报"), {
    target: { value: brief },
  });
  fireEvent.click(screen.getByRole("button", { name: /^发\s*送$/u }));
}

describe("CapsuleConversation real LLM end-to-end flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    libraryApi.available = true;
    libraryApi.productAssets.mockResolvedValue([
      {
        id: "a1",
        filename: "front.jpg",
        mediaType: "image/jpeg",
        usage: "scene",
      },
      { id: "a2", filename: "hero.png", mediaType: "image/png", usage: "hero" },
    ]);
    installBridge();
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        if (request.op === "list") return { ok: true, projects: [] };
        return { ok: false, code: "INVALID_INPUT" };
      },
    );
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).octopCapsuleCreate;
  });

  it("runs quote -> LLM draft -> LLM shot edit -> produce -> export MP4", async () => {
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        switch (request.op) {
          case "list":
            return { ok: true, projects: [] };
          case "quote":
            return quoteReply;
          case "confirm": {
            const turnV1 = {
              text: "做一个 15 秒城市通勤短片",
              draft: draftV1,
              billing: { status: "settled" },
            };
            const turnV2 = {
              text: "改成雨天",
              draft: draftV2,
              sceneId: "s2",
              billing: { status: "settled" },
            };
            return projectReply({
              id: "proj-1",
              turns:
                request.expectedRevision === 0 ? [turnV1] : [turnV1, turnV2],
              jobs: [],
            });
          }
          case "produce":
            return projectReply({
              id: "proj-1",
              turns: [
                {
                  text: "做一个 15 秒城市通勤短片",
                  draft: draftV2,
                  billing: { status: "settled" },
                },
              ],
              jobs: [{ id: "job-1", revision: 2, status: "completed" }],
            });
          case "export":
            return { ok: true };
          default:
            return { ok: false, code: "INVALID_INPUT" };
        }
      },
    );

    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:1"
        onExit={vi.fn()}
        productId="p1"
        assetIds={["a1", "a2"]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          "已带入原向导的主商品、素材与主图；主图会在生产时真实使用。",
        ),
      ).toBeTruthy();
    });

    submitBrief();
    fireEvent.click(screen.getByRole("button", { name: "9:16 竖屏" }));
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "quote",
        expectedRevision: 0,
        text: "做一个 15 秒城市通勤短片",
        aspectRatio: "9:16",
        selection: {
          productId: "p1",
          assetIds: ["a1", "a2"],
          mainImageId: "a1",
        },
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "确认报价" }));
    expect(await screen.findByText("地铁站晨光")).toBeTruthy();
    expect(screen.getByText("视频")).toBeTruthy();
    expect(screen.getByText("静帧")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "选择镜头 s2" }));
    fireEvent.change(
      screen.getByLabelText("描述这个镜头要改成什么，例如：改成雨天"),
      {
        target: { value: "改成雨天" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "发给 LLM 修改" }));
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "quote",
        projectId: "proj-1",
        expectedRevision: 1,
        text: "改成雨天",
        aspectRatio: "9:16",
        sceneId: "s2",
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "确认报价" }));
    expect(await screen.findByText("版本对比：v1 → v2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "确认当前分镜" }));
    expect(screen.getByText("已确认（本版）")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("本次生产积分上限"), {
      target: { value: "8" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "开始生成视频" }));
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "produce",
        projectId: "proj-1",
        expectedRevision: 2,
        confirmed: true,
        maxCredits: "8",
      });
    });
    fireEvent.click(
      await screen.findByRole("button", { name: /导\s*出\s*MP4/u }),
    );
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "export",
        projectId: "proj-1",
        jobId: "job-1",
      });
    });
  });

  it("detects an explicit aspect ratio and localizes v2 errors with reconciliation actions", async () => {
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        if (request.op === "list") return { ok: true, projects: [] };
        if (request.op === "quote")
          return { ok: false, code: "TASK_BUDGET_UNAVAILABLE" };
        if (request.op === "reconcile")
          return { ok: true, project: { id: "proj-1", turns: [], jobs: [] } };
        return { ok: false, code: "INVALID_INPUT" };
      },
    );
    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:2"
        onExit={vi.fn()}
      />,
    );
    submitBrief("做一个 16:9 横屏短片");
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "quote",
        expectedRevision: 0,
        text: "做一个 16:9 横屏短片",
        aspectRatio: "16:9",
      });
    });
    expect(
      (await screen.findAllByText(/打包版暂不开放付费生产/)).length,
    ).toBeGreaterThan(0);
  });

  it("drops late replies after projectKey changes", async () => {
    let resolveQuote: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveQuote = resolve;
    });
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        if (request.op === "list") return { ok: true, projects: [] };
        return pending;
      },
    );
    const view = render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:3"
        onExit={vi.fn()}
      />,
    );
    submitBrief();
    fireEvent.click(screen.getByRole("button", { name: "9:16 竖屏" }));
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledTimes(2);
    });
    view.rerender(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:4"
        onExit={vi.fn()}
      />,
    );
    await act(async () => {
      resolveQuote(quoteReply);
      await pending;
    });
    expect(screen.queryByText("确认报价")).toBeNull();
    expect(
      screen.getByText("分镜预览会在 LLM 生成后显示在这里。"),
    ).toBeTruthy();
  });

  it("shows the account app-access denial instead of the generic quote error", async () => {
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        if (request.op === "list") return { ok: true, projects: [] };
        if (request.op === "quote")
          return { ok: false, code: "APP_ACCESS_DENIED" };
        return { ok: false, code: "INVALID_INPUT" };
      },
    );
    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:6"
        onExit={vi.fn()}
      />,
    );
    submitBrief("做一个 16:9 横屏短片");
    expect(
      (await screen.findAllByText(/当前账号没有使用本应用的权限/)).length,
    ).toBeGreaterThan(0);
  });

  it("shows the unknown-task guard as a friendly warning with next steps", async () => {
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        if (request.op === "list") return { ok: true, projects: [] };
        if (request.op === "quote")
          return { ok: false, code: "RECONCILE_REQUIRED" };
        return { ok: false, code: "INVALID_INPUT" };
      },
    );
    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:7"
        onExit={vi.fn()}
      />,
    );
    submitBrief("做一个 16:9 横屏短片");
    expect(
      (await screen.findAllByText(/上一次付费任务的结果还没确认/)).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/核对产物/).length).toBeGreaterThan(0);
  });

  it("points to the reconcile banner and disables new actions for an unknown paid job", async () => {
    localStorage.setItem(
      "octop.capsule-conversation.last-project.u1",
      "proj-unknown",
    );
    const unknownProject = {
      id: "proj-unknown",
      turns: [
        {
          text: "做一个 15 秒城市通勤短片",
          draft: draftV1,
          billing: { status: "settled" },
        },
      ],
      jobs: [{ id: "job-u", revision: 1, status: "unknown" }],
      uncertain: { jobId: "job-u" },
    };
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        if (request.op === "list")
          return { ok: true, projects: ["proj-unknown"] };
        if (request.op === "read") return { ok: true, project: unknownProject };
        return { ok: false, code: "INVALID_INPUT" };
      },
    );
    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:8"
        onExit={vi.fn()}
      />,
    );
    expect(
      await screen.findByText("上一次付费任务的结果还没确认"),
    ).toBeTruthy();
    expect(screen.getByText(/项目已暂停新操作/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "核对产物" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "确认放弃并继续" })).toBeTruthy();
  });

  it("auto-detects an image-only brief and renders generated images with an image export", async () => {
    const imageDraft = {
      revision: 1,
      brief: "生成一张皮卡丘的图片",
      aspectRatio: "9:16" as const,
      mode: "image" as const,
      shots: [
        {
          id: "s1",
          kind: "still" as const,
          seconds: 1,
          description: "黄色电气鼠在森林里",
        },
      ],
    };
    const imageUrl = `octop://app/video/creation-image/${"a".repeat(64)}`;
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        switch (request.op) {
          case "list":
            return { ok: true, projects: [] };
          case "quote":
            return quoteReply;
          case "confirm":
            return projectReply({
              id: "proj-img",
              turns: [
                {
                  text: "生成一张皮卡丘的图片",
                  draft: imageDraft,
                  billing: { status: "settled" },
                },
              ],
              jobs: [],
            });
          case "produce":
            return projectReply({
              id: "proj-img",
              turns: [
                {
                  text: "生成一张皮卡丘的图片",
                  draft: imageDraft,
                  billing: { status: "settled" },
                },
              ],
              jobs: [
                {
                  id: "job-img",
                  revision: 1,
                  status: "completed",
                  imageUrls: [imageUrl],
                },
              ],
            });
          case "export":
            return { ok: true };
          default:
            return { ok: false, code: "INVALID_INPUT" };
        }
      },
    );
    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:9"
        onExit={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("视频简报"), {
      target: { value: "生成一张皮卡丘的图片" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^发\s*送$/u }));
    fireEvent.click(await screen.findByRole("button", { name: "9:16 竖屏" }));
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "quote",
        expectedRevision: 0,
        text: "生成一张皮卡丘的图片",
        aspectRatio: "9:16",
        mode: "image",
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "确认报价" }));
    expect(await screen.findByText("黄色电气鼠在森林里")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认当前分镜" }));
    fireEvent.change(screen.getByLabelText("本次生产积分上限"), {
      target: { value: "5" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "开始生成图片" }));
    const preview = await screen.findByAltText("生成图片 1");
    expect(preview.getAttribute("src")).toBe(imageUrl);
    fireEvent.click(screen.getByRole("button", { name: /导\s*出\s*图\s*片/u }));
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "export",
        projectId: "proj-img",
        jobId: "job-img",
      });
    });
  });

  it("lets the user pick image mode explicitly for a text-only brief", async () => {
    createInvoke.mockImplementation(
      async (_token: string, request: Record<string, unknown>) => {
        if (request.op === "list") return { ok: true, projects: [] };
        if (request.op === "quote") return quoteReply;
        return { ok: false, code: "INVALID_INPUT" };
      },
    );
    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:10"
        onExit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "图片" }));
    fireEvent.change(screen.getByLabelText("视频简报"), {
      target: { value: "做一个 16:9 横屏作品" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^发\s*送$/u }));
    await waitFor(() => {
      expect(createInvoke).toHaveBeenCalledWith("jwt-test", {
        op: "quote",
        expectedRevision: 0,
        text: "做一个 16:9 横屏作品",
        aspectRatio: "16:9",
        mode: "image",
      });
    });
  });

  it("shows unavailable when the real bridge is missing", () => {
    delete (window as unknown as Record<string, unknown>).octopCapsuleCreate;
    render(
      <CapsuleConversation
        accountKey="u1"
        projectKey="wizard:5"
        onExit={vi.fn()}
      />,
    );
    expect(screen.getByText("对话式工作台不可用")).toBeTruthy();
  });
});
