import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import VideoNarrationModal from "./VideoNarrationModal";

/**
 * The dialog's gate: nothing renders unless the storyboard is confirmed, and
 * the reason is shown instead of a dead button.
 *
 * The server calls are mocked away; what matters here is that the confirmation
 * state is read from the draft, not assumed from "the project exists".
 */

const api = vi.hoisted(() => ({
  projects: vi.fn(),
  getStoryboard: vi.fn(),
  saveStoryboard: vi.fn(),
  renderNarration: vi.fn(),
  downloadNarrationClips: vi.fn(),
}));

vi.mock("../api/modules/productLibrary", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../api/modules/productLibrary",
  );
  return {
    ...actual,
    productLibraryApi: {
      ...(actual.productLibraryApi as Record<string, unknown>),
      projects: api.projects,
      getStoryboard: api.getStoryboard,
      saveStoryboard: api.saveStoryboard,
    },
  };
});

vi.mock("../api/videoNarration", () => ({
  renderNarration: api.renderNarration,
  downloadNarrationClips: api.downloadNarrationClips,
}));

// The shell is what makes the edit possible at all: the renderer is local.
beforeAll(() => {
  (window as unknown as Record<string, unknown>).octopDesktop = {};
});
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).octopDesktop;
});

describe("narration dialog", () => {
  it("shows the unconfirmed reason and refuses to render", async () => {
    localStorage.setItem("octop:video-narration:project", "p1");
    api.projects.mockResolvedValue({
      items: [{ id: "p1", product_id: "prod", name: "通勤包", snapshot: {} }],
    });
    api.getStoryboard.mockResolvedValue({
      project_id: "p1",
      request: {},
      confirmed: false,
      script: {
        title: "通勤包",
        fps: 30,
        width: 1080,
        height: 1920,
        scenes: [{ id: "s1", type: "title", duration: 3, subtitle: "旧文案" }],
      },
    });

    render(<VideoNarrationModal open onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByDisplayValue("旧文案")).toBeTruthy();
    });
    // The confirmation gate: the reason is spelled out and the action is off.
    expect(screen.getByText("videoNarration.unconfirmed")).toBeTruthy();
    expect(screen.getByText("videoNarration.title")).toBeTruthy();
    const start = screen.getByText("videoNarration.start").closest("button");
    expect(start?.hasAttribute("disabled")).toBe(true);
  });
});
