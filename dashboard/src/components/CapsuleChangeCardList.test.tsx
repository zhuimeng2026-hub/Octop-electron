import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import CapsuleChangeCardList, { draftsFromCard } from "./CapsuleChangeCardList";
import type { CapsuleChangeCard } from "../utils/desktopBridge";

const key = "capsuleAgent.changeCard";

const wordingCard: CapsuleChangeCard = {
  shotId: "scene_02",
  shotLabel: "橘猫",
  changes: [
    { field: "caption", before: "今天也营业", after: "今天也照常营业" },
    { field: "dialogue", before: "今天也营业。", after: "今天也照常营业。" },
  ],
  rationale: "台词太生硬。",
};

const pictureCard: CapsuleChangeCard = {
  shotId: "scene_03",
  shotLabel: "夜色街道",
  changes: [
    {
      field: "image_prompt",
      before: "旧的画面描述",
      after: "修复角色手部变形",
    },
  ],
  rationale: "第三镜角色手部变形。",
};

describe("CapsuleChangeCardList", () => {
  it("shows the wording before and after, the old text struck through", () => {
    render(
      <CapsuleChangeCardList
        cards={[wordingCard]}
        source="model"
        onAdopt={vi.fn()}
      />,
    );
    // The wording that is being replaced, and what it becomes.
    expect(screen.getByText("今天也营业")).toBeTruthy();
    expect(screen.getByText("今天也照常营业")).toBeTruthy();
    expect(screen.getByText("今天也营业。")).toBeTruthy();
    expect(screen.getByText("今天也照常营业。")).toBeTruthy();
    expect(screen.getByText("台词太生硬。")).toBeTruthy();
    // Each field is named, so the user knows which wording changes.
    expect(screen.getByText(`${key}.caption`)).toBeTruthy();
    expect(screen.getByText(`${key}.dialogue`)).toBeTruthy();
  });

  it("reads a picture change as an addition, not a replacement", () => {
    render(
      <CapsuleChangeCardList
        cards={[pictureCard]}
        source="model"
        onAdopt={vi.fn()}
      />,
    );
    // The label says the picture is added, so the user is not looking for a
    // struck-through line that was never there.
    expect(screen.getByText(`${key}.imagePrompt`)).toBeTruthy();
    expect(screen.getByText("修复角色手部变形")).toBeTruthy();
    // The earlier wording is not shown at all — not even struck through.
    expect(screen.queryByText("旧的画面描述")).toBeNull();
    expect(screen.queryByText(`${key}.empty`)).toBeNull();
  });

  it("adopts one card at a time", () => {
    const adopted = vi.fn();
    render(
      <CapsuleChangeCardList
        cards={[wordingCard, pictureCard]}
        source="model"
        onAdopt={adopted}
      />,
    );
    fireEvent.click(screen.getByText(`${key}.adoptWording`));
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(adopted).toHaveBeenCalledWith({
      kind: "voice_captions",
      shot_id: "scene_02",
      language: "zh",
      dialogue: { scene_02: "今天也照常营业。" },
    });
  });

  it("gives a picture change its own adoption", () => {
    const adopted = vi.fn();
    render(
      <CapsuleChangeCardList
        cards={[pictureCard]}
        source="model"
        onAdopt={adopted}
      />,
    );
    fireEvent.click(screen.getByText(`${key}.adoptPicture`));
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(adopted).toHaveBeenCalledWith({
      kind: "image_region",
      shot_id: "scene_03",
      prompt: "修复角色手部变形",
      rect: { x: 0, y: 0, width: 1, height: 1 },
    });
  });

  it("says so when no change could be proposed", () => {
    render(<CapsuleChangeCardList cards={[]} onAdopt={vi.fn()} />);
    expect(screen.getByText(`${key}.noChange`)).toBeTruthy();
  });

  it("turns a card into the edit forms the studio can run", () => {
    // One card, one kind of work: the studio runs one edit kind at a time.
    expect(draftsFromCard(wordingCard)).toEqual([
      {
        kind: "voice_captions",
        shot_id: "scene_02",
        language: "zh",
        dialogue: { scene_02: "今天也照常营业。" },
      },
    ]);
    expect(draftsFromCard(pictureCard)).toEqual([
      {
        kind: "image_region",
        shot_id: "scene_03",
        prompt: "修复角色手部变形",
        rect: { x: 0, y: 0, width: 1, height: 1 },
      },
    ]);
    // A card asking for both needs one adoption per kind.
    expect(
      draftsFromCard({
        ...wordingCard,
        changes: [...wordingCard.changes, ...pictureCard.changes],
      }),
    ).toHaveLength(2);
  });
});
