import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

import DesktopMinimalNav from "./DesktopMinimalNav";

/** The account footer comes from AuthGuard's current-user context. */
const accountMock = vi.hoisted(() => ({
  user: null as { display_name: string } | null,
}));

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => accountMock.user,
  useSetCurrentUser: () => vi.fn(),
}));

vi.mock("../../components/AvatarDropdown", () => ({
  default: ({
    user,
    placement,
  }: {
    user: { display_name: string } | null;
    placement: string;
  }) => (
    <div data-testid="account-footer" data-placement={placement}>
      {user?.display_name ?? "—"}
    </div>
  ),
}));

/**
 * The customer-facing desktop shell renders this compact nav instead of the
 * full sidebar. Its whole product surface is these rows plus the account
 * footer, so a missing entry is a silent feature loss in the shipped client —
 * exactly the bug that hid the re-render and breakdown entries.
 *
 * The test setup's `t` returns the translation key, so the assertions use
 * the keys rather than the rendered Chinese text.
 */
describe("DesktopMinimalNav", () => {
  beforeEach(() => {
    accountMock.user = null;
  });

  const setup = (currentPath = "/local-video-wizard") => {
    const handlers = {
      navigate: vi.fn(),
      reRender: vi.fn(),
      breakdown: vi.fn(),
      externalApps: vi.fn(),
    };
    render(
      <DesktopMinimalNav
        currentPath={currentPath}
        onNavigate={handlers.navigate}
        onReRender={handlers.reRender}
        onBreakdown={handlers.breakdown}
        onExternalApps={handlers.externalApps}
      />,
    );
    return handlers;
  };

  it("renders exactly seven entries in the two intended groups", () => {
    setup();
    const start = screen.getByRole("region", { name: "nav.minimalStart" });
    const tools = screen.getByRole("region", { name: "nav.minimalTools" });
    expect(
      within(start)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "nav.videoProduction",
      "nav.microDrama",
      "nav.localLibrary",
    ]);
    expect(within(tools).getAllByRole("button")).toHaveLength(4);
    [
      "nav.videoProduction",
      "nav.microDrama",
      "nav.localLibrary",
      "nav.videoEnvironment",
      "nav.videoReRender",
      "nav.videoBreakdown",
      "外部应用",
    ].forEach((label) => expect(screen.getAllByText(label)).toHaveLength(1));
  });

  it.each([
    ["/local-video-wizard", "nav.videoProduction"],
    ["/micro-drama", "nav.microDrama"],
    ["/micro-drama/", "nav.microDrama"],
    ["/micro-drama/review", "nav.microDrama"],
    ["/micro-drama/review/?tab=approval", "nav.microDrama"],
    ["/local-library", "nav.localLibrary"],
    ["/video-environment", "nav.videoEnvironment"],
  ])("marks only the %s route active", (path, label) => {
    setup(path);
    expect(
      screen
        .getByRole("button", { name: label })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "page"),
    ).toHaveLength(1);
  });

  it("places the video environment route in Tools", () => {
    setup();
    const tools = screen.getByRole("region", { name: "nav.minimalTools" });
    expect(within(tools).getByText("nav.videoEnvironment")).toBeTruthy();
    expect(
      within(
        screen.getByRole("region", { name: "nav.minimalStart" }),
      ).queryByText("nav.videoEnvironment"),
    ).toBeNull();
  });

  it("navigates for each route entry", () => {
    const handlers = setup();
    fireEvent.click(screen.getByText("nav.localLibrary"));
    fireEvent.click(screen.getByText("nav.videoEnvironment"));
    expect(handlers.navigate).toHaveBeenNthCalledWith(1, "/local-library");
    expect(handlers.navigate).toHaveBeenNthCalledWith(2, "/video-environment");
  });

  it("opens the micro drama page from its single entry", () => {
    const handlers = setup();
    fireEvent.click(screen.getByRole("button", { name: "nav.microDrama" }));
    expect(handlers.navigate).toHaveBeenCalledTimes(1);
    expect(handlers.navigate).toHaveBeenCalledWith("/micro-drama");
  });

  it.each([
    ["nav.videoReRender", "reRender"],
    ["nav.videoBreakdown", "breakdown"],
    ["外部应用", "externalApps"],
  ] as const)("opens the %s action without navigating", (label, handler) => {
    const handlers = setup();
    fireEvent.click(screen.getByText(label));
    expect(handlers[handler]).toHaveBeenCalledTimes(1);
    expect(handlers.navigate).not.toHaveBeenCalled();
  });

  it("keeps action rows free of aria-current", () => {
    setup("/micro-drama/review");
    ["nav.videoReRender", "nav.videoBreakdown", "外部应用"].forEach((label) => {
      expect(
        screen.getByText(label).closest("button")?.getAttribute("aria-current"),
      ).toBeNull();
    });
  });

  it("keeps the active route visually distinct without using a primary button", () => {
    setup();
    const active = screen.getByText("nav.videoProduction").closest("button");
    expect(active?.getAttribute("aria-current")).toBe("page");
    expect(active?.className).not.toContain("ant-btn-primary");
    expect(active?.style.background).toBe("var(--fn-bg-secondary)");
  });

  it("keeps the signed-in user's name and avatar in the bottom footer", () => {
    accountMock.user = { display_name: "微信昵称" };
    setup();
    const footer = screen.getByTestId("account-footer");
    expect(footer.textContent).toBe("微信昵称");
    expect(footer.getAttribute("data-placement")).toBe("sidebar");
  });
});
