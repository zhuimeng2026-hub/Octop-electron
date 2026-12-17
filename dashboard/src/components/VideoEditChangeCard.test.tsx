import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import VideoEditChangeCard from "./VideoEditChangeCard";
import type { LocalRemakeEditPlan } from "../utils/desktopBridge";

const key = "videoBreakdown.localRemake.changeCard";

const plan: LocalRemakeEditPlan = {
  ok: true,
  source: "model",
  issues: [],
  changes: [
    {
      shotId: 1,
      captionBefore: "登机箱也能装下一周行李",
      captionAfter: "登机箱 25 寸也能装下一周行李",
      dialogueBefore: "这是第一句台词",
      dialogueAfter: "这是第一句台词",
      rationale: "按要求补上尺寸。",
    },
    {
      shotId: 2,
      captionBefore: "第二镜的字幕",
      captionAfter: "第二镜的字幕",
      dialogueBefore: "这是第二句台词",
      dialogueAfter: "这是改过的第二句台词",
      rationale: "结尾配音改成点击查看尺寸。",
    },
  ],
};

describe("video edit change card", () => {
  it("shows the wording before and after, per shot", () => {
    render(
      <VideoEditChangeCard
        plan={plan}
        busy={false}
        onApply={() => {}}
        onAdjust={() => {}}
      />,
    );
    // The wording that is being replaced, and what it becomes.
    expect(screen.getByText("登机箱也能装下一周行李")).toBeTruthy();
    expect(screen.getByText("登机箱 25 寸也能装下一周行李")).toBeTruthy();
    expect(screen.getByText("这是改过的第二句台词")).toBeTruthy();
    // Each shot is named on its own, and the labels say which kind of
    // wording is being changed.
    expect(screen.getAllByText(`${key}.shot`).length).toBe(2);
    expect(screen.getByText(`${key}.caption`)).toBeTruthy();
    expect(screen.getByText(`${key}.dialogue`)).toBeTruthy();
  });

  it("hands the two actions back to the caller", () => {
    const onApply = vi.fn();
    const onAdjust = vi.fn();
    render(
      <VideoEditChangeCard
        plan={plan}
        busy={false}
        onApply={onApply}
        onAdjust={onAdjust}
      />,
    );
    fireEvent.click(screen.getByText(`${key}.applyAndRender`));
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText(`${key}.adjust`));
    expect(onAdjust).toHaveBeenCalledTimes(1);
  });

  it("says so when the plan proposed nothing", () => {
    render(
      <VideoEditChangeCard
        plan={{
          ok: false,
          changes: [],
          issues: ["没能看出要改哪几个镜头。"],
          source: "rules",
        }}
        busy={false}
        onApply={() => {}}
        onAdjust={() => {}}
      />,
    );
    expect(screen.getByText(`${key}.noChange`)).toBeTruthy();
    expect(screen.getByText("没能看出要改哪几个镜头。")).toBeTruthy();
  });

  it("marks the version the applied changes landed in", () => {
    render(
      <VideoEditChangeCard
        plan={plan}
        busy={false}
        applied={2}
        onApply={() => {}}
        onAdjust={() => {}}
      />,
    );
    expect(screen.getByText(`${key}.applied`)).toBeTruthy();
  });

  it("leaves a wording the change did not touch out of the card", () => {
    render(
      <VideoEditChangeCard
        plan={{
          ok: true,
          source: "rules",
          issues: [],
          changes: [
            {
              shotId: 1,
              captionBefore: "一样的字幕",
              captionAfter: "一样的字幕",
              dialogueBefore: "一样的台词",
              dialogueAfter: "一样的台词",
              rationale: "",
            },
          ],
        }}
        busy={false}
        onApply={() => {}}
        onAdjust={() => {}}
      />,
    );
    expect(screen.getByText(`${key}.noWording`)).toBeTruthy();
    expect(screen.queryByText(`${key}.caption`)).toBeNull();
  });
});
