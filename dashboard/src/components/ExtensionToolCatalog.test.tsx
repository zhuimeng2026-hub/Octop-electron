import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ExternalAppEntry, ExternalAppTool } from "../utils/desktopBridge";
import ExtensionToolCatalog from "./ExtensionToolCatalog";

const listExtensionTools = vi.fn();
const invokeExtensionTool = vi.fn();

vi.mock("../api/extensions", () => ({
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

const tools: ExternalAppTool[] = [
  {
    name: "Greet",
    description: "Say hello",
    inputSchema: {
      type: "object",
      properties: {
        who: { type: "string", title: "Who" },
        loud: { type: "boolean", title: "Loud" },
        mode: { type: "string", enum: ["short", "long"], title: "Mode" },
      },
    },
  },
  {
    name: "Sum",
    description: "Add two numbers",
    inputSchema: {
      type: "object",
      properties: {
        a: { type: "integer", title: "A" },
        b: { type: "number", title: "B" },
      },
    },
  },
];

describe("ExtensionToolCatalog", () => {
  beforeEach(() => {
    listExtensionTools.mockReset().mockResolvedValue(tools);
    invokeExtensionTool.mockReset().mockResolvedValue({
      ok: true,
      code: "",
      message: "调用成功",
      data: { done: true },
    });
  });

  it("renders every tool returned by the server, with no hardcoded names", async () => {
    render(<ExtensionToolCatalog entry={entry} />);
    expect(await screen.findByTestId("tool-Greet")).toBeTruthy();
    expect(screen.getByTestId("tool-Sum")).toBeTruthy();
    expect(screen.queryByTestId("tool-unknown")).toBeNull();
    expect(listExtensionTools).toHaveBeenCalledWith("ext_fixture");
  });

  it("generates a dropdown with the enum values from the schema", async () => {
    render(<ExtensionToolCatalog entry={entry} />);
    const tool = await screen.findByTestId("tool-Greet");
    expect(tool).toBeTruthy();
    await userEvent.click(screen.getByRole("combobox", { name: /Mode/ }));
    expect(await screen.findByRole("option", { name: "short" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "long" })).toBeTruthy();
  });

  it("calls the invoked tool with the mock-provided name and typed payload", async () => {
    render(<ExtensionToolCatalog entry={entry} />);
    await screen.findByTestId("tool-Sum");
    await userEvent.type(screen.getByTestId("field-Sum-a"), "2");
    await userEvent.type(screen.getByTestId("field-Sum-b"), "3.5");

    await userEvent.click(screen.getByTestId("invoke-Sum"));

    await waitFor(() => {
      expect(invokeExtensionTool).toHaveBeenCalledWith(
        "ext_fixture",
        "Sum",
        { a: 2, b: 3.5 },
        false,
      );
    });
    expect(await screen.findByTestId("extension-result")).toBeTruthy();
  });

  it("shows a graceful message for object parameters instead of a form", async () => {
    listExtensionTools.mockResolvedValueOnce([
      {
        name: "Complex",
        inputSchema: {
          type: "object",
          properties: { cfg: { type: "object" } },
        },
      },
    ]);
    render(<ExtensionToolCatalog entry={entry} />);
    await screen.findByTestId("tool-Complex");
    expect(screen.getByText(/复杂参数/)).toBeTruthy();
  });
});
