import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  externalAppsSupported,
  invokeExternalApp,
  listExternalAppTools,
  listExternalApps,
  removeExternalApp,
  saveExternalApp,
  validateExternalAppPath,
} from "./externalApps";

/** A bridge that stands in for the Electron preload surface. */
function fakeBridge(externalApps: unknown) {
  return {
    externalApps,
  } as unknown as NonNullable<Window["octopDesktop"]>;
}

describe("external apps api", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("reports that the surface is unavailable outside the desktop shell", () => {
    expect(externalAppsSupported()).toBe(false);
  });

  it("reports that the surface is available inside the desktop shell", () => {
    window.octopDesktop = fakeBridge({});
    expect(externalAppsSupported()).toBe(true);
  });

  it("returns an empty list instead of throwing outside the shell", async () => {
    await expect(listExternalApps()).resolves.toEqual([]);
    await expect(
      saveExternalApp({
        id: "a",
        name: "a",
        kind: "cli",
        path: "/apps/a",
        command: "run.sh",
        args: [],
        enabled: true,
      }),
    ).resolves.toEqual([]);
    await expect(removeExternalApp("a")).resolves.toEqual([]);
    await expect(validateExternalAppPath("/apps/a")).resolves.toBeNull();
    await expect(invokeExternalApp("a")).resolves.toBeNull();
    await expect(listExternalAppTools("a")).resolves.toEqual([]);
  });

  it("forwards a list request to the shell", async () => {
    const list = vi.fn().mockResolvedValue([{ id: "a" }]);
    window.octopDesktop = fakeBridge({ list });

    await expect(listExternalApps()).resolves.toEqual([{ id: "a" }]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("forwards an invoke request with its tool and payload", async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    window.octopDesktop = fakeBridge({ invoke });

    await invokeExternalApp("ext_1", {
      tool: "decompose_video",
      payload: { path: "a.mp4" },
    });

    expect(invoke).toHaveBeenCalledWith("ext_1", {
      tool: "decompose_video",
      payload: { path: "a.mp4" },
    });
  });

  it("forwards a tools request to the shell", async () => {
    const tools = vi.fn().mockResolvedValue([{ name: "probe_video" }]);
    window.octopDesktop = fakeBridge({ tools });

    await expect(listExternalAppTools("ext_1")).resolves.toEqual([
      { name: "probe_video" },
    ]);
    expect(tools).toHaveBeenCalledWith("ext_1");
  });

  it("forwards a validation request to the shell", async () => {
    const validate = vi.fn().mockResolvedValue({
      id: "",
      ok: true,
      code: "",
      message: "ok",
      resolvedPath: "/apps/a",
      ready: true,
    });
    window.octopDesktop = fakeBridge({ validate });

    const result = await validateExternalAppPath("/apps/a");
    expect(result?.ok).toBe(true);
    expect(validate).toHaveBeenCalledWith("/apps/a");
  });
});
