import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ExternalAppEntry } from "../utils/desktopBridge";
import ExtensionDiagnostics from "./ExtensionDiagnostics";

const diagnoseExtension = vi.fn();
const listExtensionTools = vi.fn();
const invokeExtensionTool = vi.fn();

vi.mock("../api/extensions", () => ({
  diagnoseExtension: (...args: unknown[]) => diagnoseExtension(...args),
  listExtensionTools: (...args: unknown[]) => listExtensionTools(...args),
  invokeExtensionTool: (...args: unknown[]) => invokeExtensionTool(...args),
  LONG_TASK_TIMEOUT_MS: 3_600_000,
}));

const entry: ExternalAppEntry = {
  id: "ext_fixture",
  name: "Fixture MCP",
  kind: "mcp",
  path: "/apps/fixture",
  command: "python",
  args: [],
  enabled: true,
  validation: {
    id: "ext_fixture",
    ok: true,
    code: "",
    message: "ok",
    resolvedPath: "/apps/fixture/python",
    ready: true,
  },
};

describe("ExtensionDiagnostics", () => {
  beforeEach(() => {
    diagnoseExtension.mockReset().mockResolvedValue({
      ok: true,
      protocolVersion: "2025-06-18",
      tools: ["ping", "render"],
      checks: [
        { name: "路径存在", ok: true, detail: "/apps/fixture" },
        { name: "命令可执行", ok: true, detail: "/apps/fixture/python" },
        { name: "握手", ok: true, detail: "initialize 成功" },
        { name: "工具数量", ok: true, detail: "发现 2 个工具" },
        {
          name: "能力一致",
          ok: false,
          detail: "manifest 声明 tools=true 但实测为空",
        },
      ],
    });
    listExtensionTools.mockResolvedValue([]);
  });

  it("renders every check with a readable pass/fail verdict", async () => {
    render(<ExtensionDiagnostics entry={entry} />);
    await userEvent.click(screen.getByRole("button", { name: /测试连接/ }));
    await waitFor(() =>
      expect(diagnoseExtension).toHaveBeenCalledWith("ext_fixture"),
    );
    expect(await screen.findByTestId("check-路径存在")).toBeTruthy();
    expect(screen.getByTestId("check-工具数量")).toBeTruthy();
    // The failed capability check has a readable, human explanation.
    const failed = screen.getByTestId("check-能力一致");
    expect(failed.textContent).toMatch(/manifest 声明 tools=true/);
    expect(screen.getAllByText(/失败/).length).toBeGreaterThan(0);
  });

  it("shows actionable failure text instead of an opaque error code", async () => {
    diagnoseExtension.mockResolvedValueOnce({
      ok: false,
      protocolVersion: "",
      tools: [],
      checks: [
        { name: "路径存在", ok: true, detail: entry.path },
        {
          name: "握手",
          ok: false,
          detail: "BOOT ERROR: missing config section [renderer]",
        },
      ],
    });
    render(<ExtensionDiagnostics entry={entry} />);
    await userEvent.click(screen.getByRole("button", { name: /测试连接/ }));
    expect(await screen.findByTestId("check-握手")).toBeTruthy();
    expect(screen.getByTestId("check-握手").textContent).toMatch(/BOOT ERROR/);
  });

  it("offers a one-click jump into the tool catalog with discovered tools", async () => {
    render(<ExtensionDiagnostics entry={entry} />);
    await userEvent.click(screen.getByRole("button", { name: /测试连接/ }));
    const toggle = await screen.findByTestId("diagnose-show-tools");
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(listExtensionTools).toHaveBeenCalledWith("ext_fixture"),
    );
  });
});
