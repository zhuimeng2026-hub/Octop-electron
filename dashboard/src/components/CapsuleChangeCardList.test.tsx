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

const motionCard: CapsuleChangeCard = {
  shotId: "scene_03",
  shotLabel: "夜色街道",
  changes: [{ field: "video", before: "", after: "让角色从画面左侧跑向右侧" }],
  rationale: "第三镜的镜头太闷。",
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
    expect(screen.getByText("今天也营业。")).toBeTruthy();
    // The line shows twice: as the subtitle that is re-burned and as the
    // line itself.
    expect(screen.getAllByText("今天也照常营业。")).toHaveLength(2);
    expect(screen.getByText("台词太生硬。")).toBeTruthy();
    // The subtitle is re-burned from the line the edit writes, so the card
    // shows that line and not a second wording it cannot write.
    expect(screen.queryByText("今天也照常营业")).toBeNull();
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

  it("reads a motion change as a clip regenerated from the shot's own still", () => {
    const adopted = vi.fn();
    render(
      <CapsuleChangeCardList
        cards={[motionCard]}
        source="model"
        onAdopt={adopted}
      />,
    );
    expect(screen.getByText(`${key}.video`)).toBeTruthy();
    expect(screen.getByText("让角色从画面左侧跑向右侧")).toBeTruthy();
    fireEvent.click(screen.getByText(`${key}.adoptVideo`));
    expect(adopted).toHaveBeenCalledWith({
      kind: "video",
      shot_id: "scene_03",
      mode: "image",
      prompt: "让角色从画面左侧跑向右侧",
    });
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

  it("adopts with the voice and the language the card names", () => {
    const adopted = vi.fn();
    render(
      <CapsuleChangeCardList
        cards={[
          { ...wordingCard, voiceId: "windows/Xiaoxiao", language: "zh" },
        ]}
        source="model"
        onAdopt={adopted}
      />,
    );
    fireEvent.click(screen.getByText(`${key}.adoptWording`));
    expect(adopted).toHaveBeenCalledWith({
      kind: "voice_captions",
      shot_id: "scene_02",
      voice_id: "windows/Xiaoxiao",
      language: "zh",
      dialogue: { scene_02: "今天也照常营业。" },
    });
  });

  it("keeps an English line in English", () => {
    const adopted = vi.fn();
    const englishCard: CapsuleChangeCard = {
      shotId: "scene_04",
      shotLabel: "街道",
      changes: [
        {
          field: "dialogue",
          before: "Open today.",
          after: "Still open today.",
        },
      ],
      rationale: "Too stiff.",
      voiceId: "windows/en-US-Jenny",
      language: "en",
    };
    render(
      <CapsuleChangeCardList
        cards={[englishCard]}
        source="model"
        onAdopt={adopted}
      />,
    );
    fireEvent.click(screen.getByText(`${key}.adoptWording`));
    expect(adopted).toHaveBeenCalledWith({
      kind: "voice_captions",
      shot_id: "scene_04",
      voice_id: "windows/en-US-Jenny",
      language: "en",
      dialogue: { scene_04: "Still open today." },
    });
  });

  it("refuses adoption while the studio is busy", () => {
    const adopted = vi.fn();
    render(
      <CapsuleChangeCardList
        cards={[wordingCard]}
        source="model"
        disabled
        onAdopt={adopted}
      />,
    );
    const button = screen.getByText(`${key}.adoptWording`).closest("button");
    expect(button?.disabled).toBe(true);
    fireEvent.click(screen.getByText(`${key}.adoptWording`));
    expect(adopted).not.toHaveBeenCalled();
  });

  it("offers nothing to adopt when the card carries no wording", () => {
    const adopted = vi.fn();
    render(
      <CapsuleChangeCardList
        cards={[
          {
            shotId: "scene_05",
            shotLabel: "空卡",
            changes: [{ field: "dialogue", before: "今天也营业。", after: "" }],
            rationale: "本地规则只定位到镜头。",
          },
        ]}
        source="rules"
        onAdopt={adopted}
      />,
    );
    expect(screen.queryByText(`${key}.adoptWording`)).toBeNull();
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
