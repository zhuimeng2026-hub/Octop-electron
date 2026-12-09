import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import CapsulePreviewStage from "./CapsulePreviewStage";

const source = { kind: "video" as const, url: "source.mp4", label: "原片" };
const keyframe = { kind: "image" as const, url: "key.png", label: "关键帧" };
const candidate = {
  kind: "image" as const,
  url: "cand.png",
  label: "image_region",
};
const result = {
  kind: "video" as const,
  url: "out.mp4",
  label: "成片",
};

describe("CapsulePreviewStage", () => {
  it("shows the state it is given", () => {
    render(
      <CapsulePreviewStage
        open
        state="keyframe"
        onStateChange={vi.fn()}
        onClose={vi.fn()}
        source={source}
        keyframe={keyframe}
        candidates={[candidate]}
        result={result}
      />,
    );

    // The keyframe is on screen, and the four states are offered.
    expect(screen.getByAltText("关键帧")).toBeTruthy();
    expect(screen.getByText("原片")).toBeTruthy();
    expect(screen.getByText("成片")).toBeTruthy();
  });

  it("switches between the four states", () => {
    const onStateChange = vi.fn();
    render(
      <CapsulePreviewStage
        open
        state="keyframe"
        onStateChange={onStateChange}
        onClose={vi.fn()}
        source={source}
        keyframe={keyframe}
        candidates={[candidate]}
        result={result}
      />,
    );

    fireEvent.click(screen.getByText("成片"));
    expect(onStateChange).toHaveBeenCalledWith("result");
  });

  it("disables a state that has nothing to show", () => {
    render(
      <CapsulePreviewStage
        open
        state="keyframe"
        onStateChange={vi.fn()}
        onClose={vi.fn()}
        keyframe={keyframe}
      />,
    );

    // Nothing was rendered yet, so the source, the candidate and the cut are
    // offered but greyed out rather than hidden.
    const disabled = screen.getByText("成片").closest(".ant-segmented-item");
    expect(disabled?.className).toContain("disabled");
  });

  it("lists the candidates when the candidate state is on", () => {
    render(
      <CapsulePreviewStage
        open
        state="candidate"
        onStateChange={vi.fn()}
        onClose={vi.fn()}
        candidates={[
          candidate,
          { kind: "video" as const, url: "cand2.mp4", label: "video" },
        ]}
      />,
    );

    expect(screen.getByAltText("image_region")).toBeTruthy();
    expect(screen.getByText("video")).toBeTruthy();
  });
});
