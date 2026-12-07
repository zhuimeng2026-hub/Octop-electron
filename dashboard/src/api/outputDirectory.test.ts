import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  breakdownOutputDir,
  getOutputDirectory,
  outputDirectorySupported,
  setOutputDirectory,
  validateOutputDirectory,
  videoStem,
} from "./outputDirectory";

/**
 * The output directory of the video tools.
 *
 * The renderer cannot look at the filesystem, so everything here is a thin
 * forward to the shell. What is worth pinning down is the path arithmetic:
 * the user's setting is a *root*, and every breakdown gets its own directory
 * below it — otherwise the second breakdown overwrites the first one's report.
 */

function installBridge(outputDirectory: unknown) {
  (window as unknown as Record<string, unknown>).octopDesktop = {
    outputDirectory,
  };
  return outputDirectory as {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    validate: ReturnType<typeof vi.fn>;
  };
}

describe("output directory api", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("reports the surface as unsupported without a bridge", () => {
    expect(outputDirectorySupported()).toBe(false);
  });

  it("reports the surface as supported with the bridge", () => {
    installBridge({
      get: vi.fn(),
      set: vi.fn(),
      validate: vi.fn(),
    });
    expect(outputDirectorySupported()).toBe(true);
  });

  it("reads the configured directory", async () => {
    const api = installBridge({
      get: vi.fn().mockResolvedValue({ outputRoot: "D:\\Out" }),
      set: vi.fn(),
      validate: vi.fn(),
    });
    await expect(getOutputDirectory()).resolves.toEqual({
      outputRoot: "D:\\Out",
    });
    expect(api.get).toHaveBeenCalled();
  });

  it("falls back to an empty directory when the read fails", async () => {
    installBridge({
      get: vi.fn().mockRejectedValue(new Error("boom")),
      set: vi.fn(),
      validate: vi.fn(),
    });
    await expect(getOutputDirectory()).resolves.toEqual({ outputRoot: "" });
  });

  it("passes the check through to the shell", async () => {
    const api = installBridge({
      get: vi.fn(),
      set: vi.fn(),
      validate: vi.fn().mockResolvedValue({
        ok: true,
        code: "OK",
        message: "目录可用",
        path: "D:\\Out",
      }),
    });
    const result = await validateOutputDirectory("D:\\Out");
    expect(result.ok).toBe(true);
    expect(api.validate).toHaveBeenCalledWith("D:\\Out");
  });

  it("reports the shell's reason when the check fails", async () => {
    installBridge({
      get: vi.fn(),
      set: vi.fn(),
      validate: vi.fn().mockResolvedValue({
        ok: false,
        code: "NOT_WRITABLE",
        message: "目录不可写：D:\\Out",
        path: "D:\\Out",
      }),
    });
    const result = await validateOutputDirectory("D:\\Out");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("NOT_WRITABLE");
  });

  it("stores the directory", async () => {
    const api = installBridge({
      get: vi.fn(),
      set: vi.fn().mockResolvedValue({ outputRoot: "D:\\Out" }),
      validate: vi.fn(),
    });
    await expect(setOutputDirectory("D:\\Out")).resolves.toEqual({
      outputRoot: "D:\\Out",
    });
    expect(api.set).toHaveBeenCalledWith({ outputRoot: "D:\\Out" });
  });

  it("refuses to store without the surface", async () => {
    await expect(setOutputDirectory("D:\\Out")).rejects.toThrow();
  });
});

describe("breakdown output directory", () => {
  it("gives every video its own directory below the root", () => {
    expect(breakdownOutputDir("D:\\OctopOutput", "D:\\clips\\a.mp4")).toBe(
      "D:\\OctopOutput\\a",
    );
  });

  it("keeps the posix separator for a posix root", () => {
    expect(breakdownOutputDir("/home/me/out", "/home/me/a.mp4")).toBe(
      "/home/me/out/a",
    );
  });

  it("does not double the separator of a trailing slash", () => {
    expect(breakdownOutputDir("D:\\Out\\", "D:\\clips\\a.mp4")).toBe(
      "D:\\Out\\a",
    );
  });

  it("returns an empty path when no root is configured", () => {
    expect(breakdownOutputDir("   ", "D:\\clips\\a.mp4")).toBe("");
  });

  it("keeps a name with spaces and dashes as the user wrote it", () => {
    expect(videoStem("D:\\clips\\我的 视频-1.mp4")).toBe("我的 视频-1");
  });

  it("replaces the characters a directory name may not hold", () => {
    expect(videoStem("D:\\clips\\a:b?c.mp4")).toBe("a_b_c");
  });

  it("falls back to a name when the file has none", () => {
    expect(videoStem("")).toBe("video");
  });
});
