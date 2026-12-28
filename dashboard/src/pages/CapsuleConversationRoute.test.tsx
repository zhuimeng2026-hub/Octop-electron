import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import zh from "../locales/zh.json";

const navigate = vi.hoisted(() => vi.fn());
const useCurrentUser = vi.hoisted(() => vi.fn());
const conversationProps = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const value = key
        .split(".")
        .reduce<unknown>(
          (node, segment) =>
            node && typeof node === "object"
              ? (node as Record<string, unknown>)[segment]
              : undefined,
          zh,
        );
      return String(value ?? options?.defaultValue ?? key);
    },
  }),
}));

vi.mock("../hooks/useCurrentUser", () => ({ useCurrentUser }));

vi.mock("./CapsuleConversation", () => ({
  default: (props: unknown) => {
    conversationProps.current = props;
    return <div data-testid="conversation" />;
  },
}));

vi.mock("../layouts/PageShell", () => ({
  default: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="page-shell">{children}</div>
  ),
}));

import CapsuleConversationRoute from "./CapsuleConversationRoute";

describe("CapsuleConversationRoute", () => {
  beforeEach(() => {
    cleanup();
    navigate.mockClear();
  });

  it("waits for the signed-in user before rendering the conversation", () => {
    useCurrentUser.mockReturnValue(null);
    render(<CapsuleConversationRoute />);
    expect(screen.queryByTestId("conversation")).toBeNull();
  });

  it("runs in text-only mode: no product pick from the sidebar", () => {
    useCurrentUser.mockReturnValue({ id: 7 });
    render(<CapsuleConversationRoute />);

    expect(screen.getByTestId("conversation")).toBeTruthy();
    const props = conversationProps.current as {
      projectKey: string;
      productId: string;
      assetIds: string[];
      onExit: () => void;
    };
    expect(props.productId).toBe("");
    expect(props.assetIds).toEqual([]);
    // The project key carries the account, so switching accounts starts a
    // separate conversation.
    expect(props.projectKey).toBe("capsule-conversation:7");

    props.onExit();
    expect(navigate).toHaveBeenCalledWith("/local-video-wizard");
  });
});
