import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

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

  const setup = () => {
    const handlers = {
      navigate: vi.fn(),
      reRender: vi.fn(),
      breakdown: vi.fn(),
      externalApps: vi.fn(),
    };
    render(
      <DesktopMinimalNav
        currentPath="/local-video-wizard"
        onNavigate={handlers.navigate}
        onReRender={handlers.reRender}
        onBreakdown={handlers.breakdown}
        onExternalApps={handlers.externalApps}
      />,
    );
    return handlers;
  };

  it("renders every entry the customer shell needs", () => {
    setup();
    // Three route entries.
    expect(screen.getByText("nav.videoProduction")).toBeTruthy();
    expect(screen.getByText("nav.localLibrary")).toBeTruthy();
    expect(screen.getByText("nav.videoEnvironment")).toBeTruthy();
    // Three action entries — the ones the full sidebar owns.
    expect(screen.getByText("nav.videoReRender")).toBeTruthy();
    expect(screen.getByText("nav.videoBreakdown")).toBeTruthy();
    // This entry carries a fallback, so the mock renders the fallback text.
    expect(screen.getByText("外部应用")).toBeTruthy();
  });

  it("marks the current route as the active page", () => {
    setup();
    const active = screen.getByText("nav.videoProduction").closest("button");
    expect(active?.getAttribute("aria-current")).toBe("page");
    const inactive = screen.getByText("nav.localLibrary").closest("button");
    expect(inactive?.getAttribute("aria-current")).toBeNull();
  });

  it("navigates for route entries", () => {
    const handlers = setup();
    fireEvent.click(screen.getByText("nav.localLibrary"));
    expect(handlers.navigate).toHaveBeenCalledWith("/local-library");
  });

  it("opens the re-render dialog instead of navigating", () => {
    const handlers = setup();
    fireEvent.click(screen.getByText("nav.videoReRender"));
    expect(handlers.reRender).toHaveBeenCalledTimes(1);
    expect(handlers.navigate).not.toHaveBeenCalled();
  });

  it("opens the breakdown dialog instead of navigating", () => {
    const handlers = setup();
    fireEvent.click(screen.getByText("nav.videoBreakdown"));
    expect(handlers.breakdown).toHaveBeenCalledTimes(1);
    expect(handlers.navigate).not.toHaveBeenCalled();
  });

  it("opens the external-application drawer instead of navigating", () => {
    const handlers = setup();
    fireEvent.click(screen.getByText("外部应用"));
    expect(handlers.externalApps).toHaveBeenCalledTimes(1);
    expect(handlers.navigate).not.toHaveBeenCalled();
  });

  it("keeps the signed-in user's name and avatar in the bottom footer", () => {
    accountMock.user = { display_name: "微信昵称" };
    setup();
    const footer = screen.getByTestId("account-footer");
    expect(footer.textContent).toBe("微信昵称");
    expect(footer.getAttribute("data-placement")).toBe("sidebar");
  });
});
