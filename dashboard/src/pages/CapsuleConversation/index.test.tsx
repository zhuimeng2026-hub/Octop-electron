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
import { LocalLibraryBridgeError } from "../../api/localLibrary";
import CapsuleConversation from "./index";

const libraryApi = vi.hoisted(() => ({
  available: true,
  capsuleDraft: vi.fn(),
}));
const v1Invoke = vi.hoisted(() => vi.fn());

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

vi.mock("../../api/localLibrary", () => {
  class MockLocalLibraryBridgeError extends Error {
    readonly code: string;
    constructor(code: string) {
      super(code);
      this.name = "LocalLibraryBridgeError";
      this.code = code;
    }
  }
  return {
    LocalLibraryBridgeError: MockLocalLibraryBridgeError,
    isLocalLibraryAvailable: () => libraryApi.available,
    localLibrary: { capsuleDraft: libraryApi.capsuleDraft },
  };
});

const brief = "做一个 15 秒城市通勤短片";
const context = {
  product: {
    id: "p1",
    name: "通勤双肩包",
    model: "C-01",
    sellingPoints: ["轻量", "防水"],
  },
  assets: [
    { id: "a1", mediaType: "image/jpeg", usage: "正面" },
    { id: "a2", mediaType: "image/jpeg" },
  ],
};
const libraryDraft = {
  revision: 1,
  brief,
  aspectRatio: "9:16",
  shots: [
    {
      id: "s1",
      seconds: 5,
      description: `商品：通勤双肩包；卖点：轻量、防水；${brief}（镜头 1）`,
    },
    { id: "s2", seconds: 5, description: `${brief}（镜头 2）` },
    { id: "s3", seconds: 5, description: `${brief}（镜头 3）` },
  ],
};
const v1Draft = {
  revision: 1,
  brief,
  aspectRatio: "9:16",
  shots: [
    { id: "s1", seconds: 5, description: `${brief}（镜头 1）` },
    { id: "s2", seconds: 5, description: `${brief}（镜头 2）` },
    { id: "s3", seconds: 5, description: `${brief}（镜头 3）` },
  ],
};

function installV1Bridge() {
  (window as unknown as Record<string, unknown>).octopCapsuleConversation = {
    invoke: v1Invoke,
  };
}

async function requestFirstDraft() {
  fireEvent.change(screen.getByLabelText("视频简报"), {
    target: { value: brief },
  });
  fireEvent.click(screen.getByRole("button", { name: /^发\s*送$/u }));
  fireEvent.click(screen.getByRole("button", { name: "9:16 竖屏" }));
}

describe("CapsuleConversation library context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    libraryApi.available = true;
    installV1Bridge();
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>)
      .octopCapsuleConversation;
  });

  it("routes drafts and edits through capsuleDraft, shows the context and clears it on switch", async () => {
    libraryApi.capsuleDraft.mockResolvedValueOnce({
      ok: true,
      simulation: true,
      draft: libraryDraft,
      context,
    });
    const view = render(
      <CapsuleConversation
        projectKey="draft:p1:a1,a2"
        productId="p1"
        assetIds={["a1", "a2"]}
        onExit={vi.fn()}
      />,
    );

    expect(screen.getByText("素材库上下文（模拟）")).toBeTruthy();
    expect(screen.getByText(/已带入素材库选择/)).toBeTruthy();

    await requestFirstDraft();
    await waitFor(() => {
      expect(libraryApi.capsuleDraft).toHaveBeenCalledWith(
        { op: "draft", brief, aspectRatio: "9:16" },
        "p1",
        ["a1", "a2"],
      );
    });
    expect(v1Invoke).not.toHaveBeenCalled();

    expect(await screen.findByText("商品：通勤双肩包")).toBeTruthy();
    expect(screen.getByText("型号：C-01")).toBeTruthy();
    expect(screen.getByText("卖点：轻量、防水")).toBeTruthy();
    expect(screen.getByText("素材 a1：正面")).toBeTruthy();
    expect(
      screen.getByText("素材 a2：image/jpeg（未填写用途或描述）"),
    ).toBeTruthy();
    expect(screen.getByText(/图片不会发送给模型/)).toBeTruthy();

    const editedDraft = {
      ...libraryDraft,
      revision: 2,
      shots: libraryDraft.shots.map((shot) =>
        shot.id === "s2" ? { ...shot, description: "改成雨天" } : shot,
      ),
    };
    libraryApi.capsuleDraft.mockResolvedValueOnce({
      ok: true,
      simulation: true,
      draft: editedDraft,
      context,
    });
    fireEvent.click(screen.getByRole("button", { name: "选择镜头 s2" }));
    fireEvent.change(
      screen.getByLabelText("描述这个镜头要改成什么，例如：改成雨天"),
      { target: { value: "改成雨天" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "发送修改" }));

    await waitFor(() => {
      expect(libraryApi.capsuleDraft).toHaveBeenCalledTimes(2);
    });
    expect(libraryApi.capsuleDraft).toHaveBeenLastCalledWith(
      {
        op: "edit",
        draft: libraryDraft,
        expectedRevision: 1,
        sceneId: "s2",
        text: "改成雨天",
      },
      "p1",
      ["a1", "a2"],
    );
    expect(screen.getByText("商品：通勤双肩包")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "确认当前分镜（本地）" }),
    );
    expect(screen.getByText("已确认（本地）")).toBeTruthy();

    view.rerender(
      <CapsuleConversation
        projectKey="draft:p1:a1"
        productId="p1"
        assetIds={["a1"]}
        onExit={vi.fn()}
      />,
    );
    expect(screen.queryByText("已确认（本地）")).toBeNull();
    expect(screen.queryByText("商品：通勤双肩包")).toBeNull();
    expect(screen.getByText("分镜预览会在生成后显示在这里。")).toBeTruthy();
  });

  it("keeps the v1 bridge path when no library selection is attached", async () => {
    v1Invoke.mockResolvedValueOnce({
      ok: true,
      simulation: true,
      draft: v1Draft,
    });
    render(<CapsuleConversation projectKey="draft:inbox:" onExit={vi.fn()} />);
    expect(screen.queryByText("素材库上下文（模拟）")).toBeNull();

    await requestFirstDraft();
    await waitFor(() => {
      expect(v1Invoke).toHaveBeenCalledWith({
        op: "draft",
        brief,
        aspectRatio: "9:16",
      });
    });
    expect(libraryApi.capsuleDraft).not.toHaveBeenCalled();
    expect(await screen.findByText(/已生成模拟分镜/)).toBeTruthy();
  });

  it("maps library error codes to localized messages", async () => {
    libraryApi.capsuleDraft.mockRejectedValueOnce(
      new LocalLibraryBridgeError("AUTH_REQUIRED"),
    );
    render(
      <CapsuleConversation
        projectKey="draft:p1:a1"
        productId="p1"
        assetIds={["a1"]}
        onExit={vi.fn()}
      />,
    );
    await requestFirstDraft();
    expect(
      (await screen.findAllByText("请先登录后再使用素材库上下文。")).length,
    ).toBeGreaterThan(0);

    libraryApi.capsuleDraft.mockResolvedValueOnce({
      ok: false,
      code: "PRODUCT_NOT_FOUND",
    });
    fireEvent.click(screen.getByRole("button", { name: "9:16 竖屏" }));
    expect(
      (
        await screen.findAllByText(
          "商品不存在或已被删除，请返回原向导重新选择商品。",
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  it("drops late replies after the selection changes", async () => {
    let resolveReply: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveReply = resolve;
    });
    libraryApi.capsuleDraft.mockReturnValueOnce(pending);
    const view = render(
      <CapsuleConversation
        projectKey="draft:p1:a1"
        productId="p1"
        assetIds={["a1"]}
        onExit={vi.fn()}
      />,
    );
    await requestFirstDraft();
    await waitFor(() => {
      expect(libraryApi.capsuleDraft).toHaveBeenCalledTimes(1);
    });

    view.rerender(
      <CapsuleConversation
        projectKey="draft:p1:a2"
        productId="p1"
        assetIds={["a2"]}
        onExit={vi.fn()}
      />,
    );
    await act(async () => {
      resolveReply({
        ok: true,
        simulation: true,
        draft: libraryDraft,
        context,
      });
      await pending;
    });

    expect(screen.queryByText("商品：通勤双肩包")).toBeNull();
    expect(screen.queryByText(/已生成模拟分镜/)).toBeNull();
    expect(screen.getByText("分镜预览会在生成后显示在这里。")).toBeTruthy();
  });
});
