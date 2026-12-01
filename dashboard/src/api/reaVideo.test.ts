import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  findReaVideoEntry,
  getReaVideoJob,
  loadReaVideoEntry,
  startReaVideoBreakdown,
  unwrapReaVideoResult,
} from "./reaVideo";
import type { ExternalAppEntry } from "../utils/desktopBridge";

/** A bridge that stands in for the Electron preload surface. */
function fakeBridge(externalApps: unknown) {
  return {
    externalApps,
  } as unknown as NonNullable<Window["octopDesktop"]>;
}

function mcpEntry(overrides: Partial<ExternalAppEntry> = {}): ExternalAppEntry {
  return {
    id: "app-1",
    name: "rea-video",
    kind: "mcp",
    path: "C:\\rea-video",
    enabled: true,
    validation: { id: "app-1", ok: true, code: "", message: "" },
    ...overrides,
  } as ExternalAppEntry;
}

describe("rea-video api", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("finds the entry by its project directory", () => {
    const found = findReaVideoEntry([
      mcpEntry({ id: "a", name: "胶囊影棚", path: "C:\\capsule-cinema" }),
      mcpEntry({ id: "b", name: "studio", path: "C:\\rea-video" }),
    ]);
    expect(found?.id).toBe("b");
  });

  it("finds the entry by its display name", () => {
    const found = findReaVideoEntry([
      mcpEntry({ id: "a", name: "胶囊影棚", path: "C:\\capsule-cinema" }),
      mcpEntry({ id: "c", name: "rea-video 拆解", path: "C:\\somewhere" }),
    ]);
    expect(found?.id).toBe("c");
  });

  it("ignores disabled entries and CLI entries", () => {
    expect(
      findReaVideoEntry([mcpEntry({ id: "a", enabled: false })]),
    ).toBeNull();
    expect(
      findReaVideoEntry([
        mcpEntry({ id: "a", kind: "cli" as ExternalAppEntry["kind"] }),
      ]),
    ).toBeNull();
  });

  it("returns null when no entry is configured", async () => {
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([]),
      invoke: vi.fn(),
    });
    await expect(loadReaVideoEntry()).resolves.toBeNull();
  });

  it("unwraps a successful envelope", () => {
    const result = unwrapReaVideoResult({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: { ok: true, op: "get_job", data: { status: "running" } },
    });
    expect(result?.ok).toBe(true);
    expect(result?.op).toBe("get_job");
    expect(result?.data).toEqual({ status: "running" });
  });

  it("unwraps a failed envelope", () => {
    const result = unwrapReaVideoResult({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: {
        ok: false,
        op: "start_breakdown",
        error: { code: "not_found", message: "文件不存在" },
      },
    });
    expect(result?.ok).toBe(false);
    expect(result?.code).toBe("not_found");
    expect(result?.error).toBe("文件不存在");
  });

  it("reports a transport failure", () => {
    const result = unwrapReaVideoResult({
      ok: false,
      code: "MCP_TOOL_FAILED",
      message: "调用失败：boom",
      stdout: "",
      data: undefined,
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toContain("boom");
  });

  it("starts a breakdown and returns the job id", async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: {
        ok: true,
        op: "start_breakdown",
        data: { job_id: "abc123", out_dir: "C:\\rea-video\\out\\clip" },
      },
    });
    window.octopDesktop = fakeBridge({ invoke });

    const job = await startReaVideoBreakdown(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "C:\\clips\\a.mp4",
    );
    expect(job?.id).toBe("abc123");
    expect(job?.outDir).toBe("C:\\rea-video\\out\\clip");

    const [, options] = invoke.mock.calls[0] as [string, unknown];
    expect(options).toMatchObject({
      tool: "start_breakdown",
      payload: { video_path: "C:\\clips\\a.mp4", lang: "zh", vlm: false },
    });
  });

  it("reads the job status", async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: {
        ok: true,
        op: "get_job",
        data: { status: "completed", out_dir: "C:\\rea-video\\out\\clip" },
      },
    });
    window.octopDesktop = fakeBridge({ invoke });

    const job = await getReaVideoJob(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "abc123",
    );
    expect(job?.status).toBe("completed");
  });

  it("returns null when the shell cannot reach the tool", async () => {
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue(null),
    });
    const job = await getReaVideoJob(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "abc123",
    );
    expect(job).toBeNull();
  });
});
