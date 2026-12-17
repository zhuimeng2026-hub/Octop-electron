import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
const restart = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      `${key}${vars ? ` ${JSON.stringify(vars)}` : ""}`,
  }),
}));

Object.defineProperty(window, "octopDesktopRuntime", {
  configurable: true,
  value: { version: 1, request },
});
Object.defineProperty(window, "octopShell", {
  configurable: true,
  value: { restart },
});

import DesktopRuntimeStatus from "./DesktopRuntimeStatus";

afterEach(() => {
  request.mockReset();
  restart.mockReset();
  vi.useRealTimers();
});

describe("DesktopRuntimeStatus", () => {
  it("shows nothing when the shell reports no install activity", async () => {
    request.mockResolvedValue({ version: 1, ready: false, parts: [] });
    const { container } = render(<DesktopRuntimeStatus />);
    await waitFor(() => expect(request).toHaveBeenCalledWith("parts"));
    expect(container).toBeEmptyDOMElement();
  });

  it("offers a restart after an install completes", async () => {
    request
      .mockResolvedValueOnce({
        version: 1,
        ready: false,
        parts: [{ id: "deps-lark", required: false, state: "active", received: 5, total: 10 }],
      })
      .mockResolvedValue({
        version: 1,
        ready: true,
        parts: [{ id: "deps-lark", required: false, state: "done", received: 10, total: 10 }],
      });
    render(<DesktopRuntimeStatus />);
    const button = await screen.findByRole("button", { name: /runtimeInstall.restart/ });
    await userEvent.click(button);
    expect(restart).toHaveBeenCalledOnce();
  });
});
