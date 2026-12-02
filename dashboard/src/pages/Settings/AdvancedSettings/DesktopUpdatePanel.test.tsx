import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DesktopUpdatePanel from "./DesktopUpdatePanel";

const installUpdate = vi.fn(() => Promise.resolve());

beforeEach(() => {
  installUpdate.mockClear();
  window.octopDesktop = {
    getPlatformInfo: vi.fn(),
    openDirectoryPicker: vi.fn(),
    openFilePicker: vi.fn(),
    onBackendReady: () => () => {},
    setWindowChrome: () => {},
    clientSettings: {
      get: vi.fn().mockResolvedValue({
        launchAtLogin: false,
        closeBehavior: "quit",
        themeBackground: "system",
        stableOnly: true,
        dashboardAutoUpdate: true,
      }),
      set: vi.fn(),
    },
    session: {
      register: vi.fn(),
      renew: vi.fn(),
      revoke: vi.fn(),
    },
    checkForUpdates: vi.fn().mockResolvedValue({
      status: "update-available",
      currentVersion: "1.0.3b1",
      latestVersion: "v1.0.4",
      error: null,
    }),
    checkDashboardUpdate: vi.fn().mockResolvedValue({
      status: "up-to-date",
      version: null,
      current: null,
      detail: "",
    }),
    installUpdate,
  };
});

afterEach(() => {
  delete window.octopDesktop;
});

describe("<DesktopUpdatePanel />", () => {
  it("confirms in the page and only then asks the shell to install", async () => {
    const user = userEvent.setup();
    render(<DesktopUpdatePanel />);

    expect(await screen.findByText("v1.0.4")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "advancedSettings.update.deviceLoginButton",
      }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "advancedSettings.update.upgradeButton",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "advancedSettings.update.shellConfirmTitle",
    );
    expect(dialog).toHaveTextContent(
      "advancedSettings.update.shellConfirmBody",
    );
    expect(installUpdate).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", {
        name: "advancedSettings.update.later",
      }),
    );
    expect(installUpdate).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", {
        name: "advancedSettings.update.upgradeButton",
      }),
    );
    const again = await screen.findByRole("dialog");
    await user.click(
      within(again).getByRole("button", {
        name: "advancedSettings.update.upgradeButton",
      }),
    );
    expect(installUpdate).toHaveBeenCalledOnce();
    expect(installUpdate).toHaveBeenCalledWith();
  });

  it("checks for a front-end-only update without touching the shell install", async () => {
    const user = userEvent.setup();
    window.octopDesktop!.checkDashboardUpdate = vi.fn().mockResolvedValue({
      status: "updated",
      version: "0.4.3",
      current: "0.4.2",
      detail: "",
    });
    render(<DesktopUpdatePanel />);

    await user.click(
      screen.getByRole("button", {
        name: "advancedSettings.update.dashboardCheckButton",
      }),
    );

    expect(await screen.findByText("0.4.3")).toBeInTheDocument();
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("tells the user to upgrade the client when the bundle needs a newer shell", async () => {
    const user = userEvent.setup();
    window.octopDesktop!.checkDashboardUpdate = vi.fn().mockResolvedValue({
      status: "contract-mismatch",
      version: null,
      current: null,
      detail: "contract mismatch: need 4..4, shell 3",
    });
    render(<DesktopUpdatePanel />);

    await user.click(
      screen.getByRole("button", {
        name: "advancedSettings.update.dashboardCheckButton",
      }),
    );

    expect(
      await screen.findByText(
        "advancedSettings.update.dashboardContractMismatch",
      ),
    ).toBeInTheDocument();
  });
});
