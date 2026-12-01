import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import DesktopMinimalNav from "./DesktopMinimalNav";

/**
 * The customer-facing desktop shell renders this compact nav instead of the
 * full sidebar. Its whole product surface is these six rows, so a missing
 * entry is a silent feature loss in the shipped client — exactly the bug
 * that hid the re-render and breakdown entries.
 *
 * The test setup's `t` returns the translation key, so the assertions use
 * the keys rather than the rendered Chinese text.
 */
describe("DesktopMinimalNav", () => {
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
});
