import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

import DesktopMinimalNav from "./DesktopMinimalNav";

describe("DesktopMinimalNav", () => {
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

  it("renders exactly six entries in the two intended groups", () => {
    setup();
    const start = screen.getByRole("region", { name: "nav.minimalStart" });
    const tools = screen.getByRole("region", { name: "nav.minimalTools" });
    expect(within(start).getAllByRole("button")).toHaveLength(2);
    expect(within(tools).getAllByRole("button")).toHaveLength(4);
    [
      "nav.videoProduction",
      "nav.localLibrary",
      "nav.videoEnvironment",
      "nav.videoReRender",
      "nav.videoBreakdown",
      "外部应用",
    ].forEach((label) => expect(screen.getAllByText(label)).toHaveLength(1));
  });

  it.each([
    ["/local-video-wizard", "nav.videoProduction"],
    ["/local-library", "nav.localLibrary"],
    ["/video-environment", "nav.videoEnvironment"],
  ])("marks only the %s route active", (path, label) => {
    setup(path);
    expect(screen.getByText(label).closest("button")?.getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByRole("button").filter((button) => button.getAttribute("aria-current") === "page")).toHaveLength(1);
  });

  it("places the video environment route in Tools", () => {
    setup();
    const tools = screen.getByRole("region", { name: "nav.minimalTools" });
    expect(within(tools).getByText("nav.videoEnvironment")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "nav.minimalStart" })).queryByText("nav.videoEnvironment")).toBeNull();
  });

  it("navigates for each route entry", () => {
    const handlers = setup();
    fireEvent.click(screen.getByText("nav.localLibrary"));
    fireEvent.click(screen.getByText("nav.videoEnvironment"));
    expect(handlers.navigate).toHaveBeenNthCalledWith(1, "/local-library");
    expect(handlers.navigate).toHaveBeenNthCalledWith(2, "/video-environment");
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

  it("keeps the active route visually distinct without using a primary button", () => {
    setup();
    const active = screen.getByText("nav.videoProduction").closest("button");
    expect(active?.getAttribute("aria-current")).toBe("page");
    expect(active?.className).not.toContain("ant-btn-primary");
    expect(active?.style.background).toBe("var(--fn-bg-secondary)");
  });
});
