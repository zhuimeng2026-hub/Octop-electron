import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";

import OutputDirectorySetting from "./OutputDirectorySetting";

/**
 * The output directory setting.
 *
 * The point of the block is that a broken directory never becomes the
 * setting: the shell checks it, and the value is only stored once the check
 * passed. A rejected path has to say why, so the user knows what to change.
 *
 * The i18n mock resolves `t(key)` to the key itself, so the assertions below
 * use the key names. The copy itself is checked by the locale-key test.
 */

interface MockBridge {
  outputDirectory: {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    validate: ReturnType<typeof vi.fn>;
  };
  openDirectoryPicker: ReturnType<typeof vi.fn>;
}

function installBridge(
  outputDirectory: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): MockBridge {
  const bridge: MockBridge = {
    outputDirectory: {
      get: vi.fn().mockResolvedValue({ outputRoot: "" }),
      set: vi.fn().mockResolvedValue({ outputRoot: "" }),
      validate: vi.fn().mockResolvedValue({
        ok: true,
        code: "OK",
        message: "目录可用",
        path: "D:\\Out",
      }),
      ...outputDirectory,
    } as MockBridge["outputDirectory"],
    openDirectoryPicker: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
  (window as unknown as Record<string, unknown>).octopDesktop = bridge;
  return bridge;
}

/** The path input of the block. */
async function findInput(): Promise<HTMLInputElement> {
  return (await screen.findByPlaceholderText(
    "outputDirectory.placeholder",
  )) as HTMLInputElement;
}

describe("<OutputDirectorySetting />", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).octopDesktop;
    vi.restoreAllMocks();
  });

  it("shows the stored directory", async () => {
    installBridge({
      get: vi.fn().mockResolvedValue({ outputRoot: "D:\\OctopOutput" }),
    });
    render(<OutputDirectorySetting />);
    const input = await findInput();
    await waitFor(() => {
      expect(input.value).toBe("D:\\OctopOutput");
    });
  });

  it("reports why a directory cannot be used", async () => {
    installBridge({
      validate: vi.fn().mockResolvedValue({
        ok: false,
        code: "NOT_WRITABLE",
        message: "目录不可写：D:\\Out",
        path: "D:\\Out",
      }),
    });
    render(<OutputDirectorySetting />);
    fireEvent.change(await findInput(), { target: { value: "D:\\Out" } });
    fireEvent.click(
      screen.getByRole("button", { name: /outputDirectory.save/ }),
    );

    await waitFor(() => {
      expect(screen.getByText("目录不可写：D:\\Out")).toBeTruthy();
    });
  });

  it("does not store a directory the shell refused", async () => {
    const api = installBridge({
      validate: vi.fn().mockResolvedValue({
        ok: false,
        code: "NOT_FOUND",
        message: "目录不存在：D:\\Out",
        path: "D:\\Out",
      }),
    });
    render(<OutputDirectorySetting />);
    fireEvent.change(await findInput(), { target: { value: "D:\\Out" } });
    fireEvent.click(
      screen.getByRole("button", { name: /outputDirectory.save/ }),
    );

    await waitFor(() => {
      expect(screen.getByText("目录不存在：D:\\Out")).toBeTruthy();
    });
    expect(api.outputDirectory.set).not.toHaveBeenCalled();
  });

  it("stores a directory the shell accepted", async () => {
    const api = installBridge({
      set: vi.fn().mockResolvedValue({ outputRoot: "D:\\Out" }),
      validate: vi.fn().mockResolvedValue({
        ok: true,
        code: "OK",
        message: "目录可用",
        path: "D:\\Out",
      }),
    });
    render(<OutputDirectorySetting />);
    fireEvent.change(await findInput(), { target: { value: "D:\\Out" } });
    fireEvent.click(
      screen.getByRole("button", { name: /outputDirectory.save/ }),
    );

    await waitFor(() => {
      expect(api.outputDirectory.set).toHaveBeenCalledWith({
        outputRoot: "D:\\Out",
      });
    });
  });

  it("takes the directory from the folder chooser", async () => {
    const api = installBridge({
      validate: vi.fn().mockResolvedValue({
        ok: true,
        code: "OK",
        message: "目录可用",
        path: "D:\\Picked",
      }),
    });
    api.openDirectoryPicker.mockResolvedValue("D:\\Picked");
    render(<OutputDirectorySetting />);
    fireEvent.click(
      await screen.findByRole("button", { name: /outputDirectory.pick/ }),
    );
    await waitFor(() => {
      expect(api.outputDirectory.validate).toHaveBeenCalledWith("D:\\Picked");
    });
  });

  it("keeps the save button disabled while no directory is named", async () => {
    const api = installBridge({});
    render(<OutputDirectorySetting />);
    await findInput();
    const save = screen.getByRole("button", { name: /outputDirectory.save/ });
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(api.outputDirectory.set).not.toHaveBeenCalled();
  });
});
