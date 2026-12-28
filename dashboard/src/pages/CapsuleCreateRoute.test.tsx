import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import zh from "../locales/zh.json";

const navigate = vi.hoisted(() => vi.fn());
const useCurrentUser = vi.hoisted(() => vi.fn());
const workbenchProps = vi.hoisted(() => ({ current: null as unknown }));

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

vi.mock("./CapsuleCreate", () => ({
  default: (props: unknown) => {
    workbenchProps.current = props;
    return <div data-testid="workbench" />;
  },
}));

vi.mock("../layouts/PageShell", () => ({
  default: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="page-shell">{children}</div>
  ),
}));

import CapsuleCreateRoute from "./CapsuleCreateRoute";

describe("CapsuleCreateRoute", () => {
  beforeEach(() => {
    cleanup();
    navigate.mockClear();
  });

  it("waits for the signed-in user before rendering the workbench", () => {
    useCurrentUser.mockReturnValue(null);
    render(<CapsuleCreateRoute />);
    expect(screen.queryByTestId("workbench")).toBeNull();
  });

  it("passes the account key, a stable project key and an exit handler", () => {
    useCurrentUser.mockReturnValue({ id: 42 });
    const { rerender } = render(<CapsuleCreateRoute />);

    expect(screen.getByTestId("workbench")).toBeTruthy();
    const first = workbenchProps.current as {
      accountKey: string;
      projectKey: string;
      onExit: () => void;
    };
    expect(first.accountKey).toBe("42");
    expect(first.projectKey).toBe("capsule-create");

    // The project key must not change between renders: the workbench resets
    // its in-flight work whenever it does.
    rerender(<CapsuleCreateRoute />);
    const second = workbenchProps.current as { projectKey: string };
    expect(second.projectKey).toBe(first.projectKey);

    first.onExit();
    expect(navigate).toHaveBeenCalledWith("/local-video-wizard");
  });
});
