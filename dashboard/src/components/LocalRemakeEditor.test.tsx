import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LocalRemakeEditor from "./LocalRemakeEditor";
import type {
  LocalRemakeEditorResult,
  LocalRemakeEditorState,
} from "../utils/desktopBridge";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const key = "videoBreakdown.localRemake";

function state(): LocalRemakeEditorState {
  return {
    draft: {
      aspect: "9:16",
      resolution: 720,
      fit: "pad",
      dialogueVolume: 1,
      musicVolume: 0.2,
      musicSource: "reference",
      shots: [1, 2].map((id) => ({
        id,
        duration: 2,
        caption: "",
        video: "source",
        dialogue: "",
        dialogueSource: "reference",
      })),
    },
    sourceAvailable: true,
    videoIds: [],
    voiceIds: [],
    hasMusic: false,
    hasReferenceDialogue: true,
    hasReferenceMusic: true,
  };
}

function open(request: ReturnType<typeof vi.fn>) {
  return render(<LocalRemakeEditor onClose={vi.fn()} request={request} />);
}

afterEach(cleanup);

describe("LocalRemakeEditor preview loop", () => {
  it("offers a full-screen preview and another render of the same draft", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: {
        ...state(),
        preview: {
          playbackUrl: "octop://app/video/rerender/abc",
          filename: "local-remake.mp4",
          version: 2,
        },
        versions: [
          {
            version: 1,
            relativePath: "release/v1/local-remake.mp4",
            rendered: true,
            size: 1024,
            modifiedAt: 1,
          },
          {
            version: 2,
            relativePath: "release/v2/local-remake.mp4",
            rendered: true,
            size: 2048,
            modifiedAt: 2,
          },
        ],
      },
    } satisfies LocalRemakeEditorResult);
    render(
      <LocalRemakeEditor
        onClose={vi.fn()}
        request={request}
        studioWorkspaceDir="D:\\studio\\output\\remake-abc"
      />,
    );
    await screen.findByLabelText(`${key}.dialogueVolume`);

    // The preview is a first-class thing, not a footnote.
    expect(screen.getByText(`${key}.fullScreenPreview`)).toBeTruthy();
    expect(screen.getByText(`${key}.renderAgain`)).toBeTruthy();
    // The renders this project has produced are listed, so the user can see
    // that every round keeps its version.
    expect(screen.getAllByText(`${key}.versionRow`).length).toBeGreaterThan(0);
  });

  it("renders another version from the current draft", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: {
        ...state(),
        preview: {
          playbackUrl: "octop://app/video/rerender/abc",
          filename: "local-remake.mp4",
          version: 2,
        },
      },
    } satisfies LocalRemakeEditorResult);
    render(<LocalRemakeEditor onClose={vi.fn()} request={request} />);
    await screen.findByLabelText(`${key}.dialogueVolume`);

    fireEvent.click(screen.getByText(`${key}.renderAgain`));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ action: "render" }),
      ),
    );
  });
});

describe("LocalRemakeEditor studio bridge", () => {
  it("offers the studio's agent page for the same project", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: state(),
    } satisfies LocalRemakeEditorResult);
    render(
      <LocalRemakeEditor
        onClose={vi.fn()}
        request={request}
        studioWorkspaceDir="D:\\studio\\output\\remake-abc"
      />,
    );
    await screen.findByLabelText(`${key}.dialogueVolume`);

    expect(screen.getByText(`${key}.openStudioAgent`)).toBeTruthy();
    expect(screen.getByText(`${key}.openStudioAgentHint`)).toBeTruthy();
  });

  it("keeps the wording-only editor clean when there is no studio project", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: state(),
    } satisfies LocalRemakeEditorResult);
    open(request);
    await screen.findByLabelText(`${key}.dialogueVolume`);

    expect(screen.queryByText(`${key}.openStudioAgent`)).toBeNull();
  });
});

describe("LocalRemakeEditor audio controls", () => {
  it("shows dialogue and background as separate adjustable groups", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: state(),
    } satisfies LocalRemakeEditorResult);
    open(request);

    await screen.findByLabelText(`${key}.dialogueVolume`);
    expect(screen.getAllByText(`${key}.dialogueGroup`).length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getAllByText(`${key}.backgroundGroup`).length,
    ).toBeGreaterThan(0);
    expect(screen.getByLabelText(`${key}.dialogueVolume`)).toHaveValue("100");
    expect(screen.getByLabelText(`${key}.musicVolume`)).toHaveValue("20");
    const backgroundInput = screen
      .getAllByLabelText(`${key}.backgroundSource`)
      .find((element) => element.tagName === "INPUT");
    expect(backgroundInput).toBeDefined();
    fireEvent.mouseDown(backgroundInput!);
    await waitFor(() =>
      expect(
        screen.getAllByText(`${key}.originalAmbience`).length,
      ).toBeGreaterThan(0),
    );
    expect(screen.queryByText(`${key}.missingCount`)).toBeNull();
  });

  it("saves dialogue and background volumes independently", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: state(),
    } satisfies LocalRemakeEditorResult);
    open(request);
    await screen.findByLabelText(`${key}.dialogueVolume`);

    fireEvent.change(screen.getByLabelText(`${key}.dialogueVolume`), {
      target: { value: "30" },
    });
    fireEvent.blur(screen.getByLabelText(`${key}.dialogueVolume`));
    fireEvent.click(screen.getByText(`${key}.save`));

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "save",
          draft: expect.objectContaining({ dialogueVolume: 0.3 }),
        }),
      ),
    );
  });

  it("fills the window and exposes every editable group with defaults", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: state(),
    } satisfies LocalRemakeEditorResult);
    open(request);
    await screen.findByLabelText(`${key}.dialogueVolume`);

    expect(await screen.findByRole("dialog")).toHaveStyle({ width: "100vw" });
    expect(screen.getAllByLabelText(`${key}.aspect`).length).toBeGreaterThan(0);
    expect(
      screen.getAllByLabelText(`${key}.resolution`).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByLabelText(`${key}.fit`).length).toBeGreaterThan(0);
    expect(
      screen.getAllByLabelText(`${key}.dialogueSourceAll`).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByLabelText(`${key}.backgroundSource`).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByLabelText(`${key}.shotDialogueVolume`)).toHaveLength(
      2,
    );
    expect(
      screen
        .getAllByLabelText(`${key}.shotMusicSource`)
        .filter((element) => element.tagName === "DIV"),
    ).toHaveLength(2);
    expect(screen.getAllByLabelText(`${key}.shotMusicVolume`)).toHaveLength(2);
    expect(
      screen.getAllByLabelText(`${key}.shotDialogueVolume`)[0],
    ).toHaveValue("100");
    expect(screen.getAllByLabelText(`${key}.shotMusicVolume`)[0]).toHaveValue(
      "20",
    );
  });

  it("saves per-shot sound and music settings", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: state(),
    } satisfies LocalRemakeEditorResult);
    open(request);
    const volumes = await screen.findAllByLabelText(
      `${key}.shotDialogueVolume`,
    );

    fireEvent.change(volumes[0], { target: { value: "45" } });
    fireEvent.blur(volumes[0]);
    const musicVolumes = screen.getAllByLabelText(`${key}.shotMusicVolume`);
    fireEvent.change(musicVolumes[1], { target: { value: "8" } });
    fireEvent.blur(musicVolumes[1]);
    fireEvent.click(screen.getByText(`${key}.save`));

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "save",
          draft: expect.objectContaining({
            shots: [
              expect.objectContaining({ dialogueVolume: 0.45 }),
              expect.objectContaining({ musicVolume: 0.08 }),
            ],
          }),
        }),
      ),
    );
  });
});

describe("LocalRemakeEditor product picture", () => {
  it("puts the product photo into every shot the breakdown named", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: {
        ...state(),
        product: {
          name: "a bag",
          sellingPoints: [],
          images: ["D:/bag.jpg"],
          shots: [],
          suggestedShots: [2],
        },
      },
    } satisfies LocalRemakeEditorResult);
    open(request);

    // The button names how many shots it will touch.
    const button = await screen.findByText(`${key}.applyProductAll`);
    expect(button).toBeTruthy();

    fireEvent.click(button);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "applyProductAll",
          image: "D:/bag.jpg",
        }),
      ),
    );
  });

  it("offers no bulk button when the breakdown named no shot", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: {
        ...state(),
        product: {
          name: "a bag",
          sellingPoints: [],
          images: ["D:/bag.jpg"],
          shots: [],
          suggestedShots: [],
        },
      },
    } satisfies LocalRemakeEditorResult);
    open(request);

    await screen.findByText(`${key}.shotList`);
    expect(screen.queryByText(`${key}.applyProductAll`)).toBeNull();
  });

  it("does not offer a shot the editor already handled", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "ready",
      state: {
        ...state(),
        product: {
          name: "a bag",
          sellingPoints: [],
          images: ["D:/bag.jpg"],
          shots: [1],
          suggestedShots: [1],
        },
      },
    } satisfies LocalRemakeEditorResult);
    open(request);

    await screen.findByText(`${key}.shotList`);
    expect(screen.queryByText(`${key}.applyProductAll`)).toBeNull();
  });
});
