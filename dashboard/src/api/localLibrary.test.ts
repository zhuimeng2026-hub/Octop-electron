import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./request", () => ({ request: vi.fn(), getAuthToken: () => "token" }));

import { request } from "./request";
import {
  buildLocalTemplatePlan,
  groupPlan,
  localLibrary,
  planLocal,
} from "./localLibrary";

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "octopDesktopLibrary");
});

describe("local library API", () => {
  it("builds a stable desktop template without calling the hosted planner", async () => {
    Object.defineProperty(window, "octopDesktopLibrary", {
      configurable: true,
      value: { request: vi.fn() },
    });
    const input = {
      product: { name: "Demo", selling_points: ["Lightweight"] },
      assets: [
        { id: "a1", filename: "front photo.png", media_type: "image/png" },
      ],
      request: { format: "square" as const, seconds_per_asset: 6 },
    };
    const result = await planLocal(input);
    expect(result).toEqual(buildLocalTemplatePlan(input));
    expect(result.script.scenes.map((scene) => scene.id)).toEqual([
      "product-title",
      "selling-points",
      "asset-1",
      "endcard",
    ]);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps long asset export names within a portable component length and preserves extensions", () => {
    const result = buildLocalTemplatePlan({
      product: { name: "Demo" },
      assets: [
        {
          id: "asset",
          filename: `${"very-long-".repeat(40)}photo.png`,
          media_type: "image/png",
        },
      ],
    });
    expect(result.assets[0].export_name.length).toBeLessThanOrEqual(220);
    expect(result.assets[0].export_name.endsWith(".png")).toBe(true);
    const chineseName = buildLocalTemplatePlan({
      product: { name: "Demo" },
      assets: [
        { id: "asset-cn", filename: "箱包.png", media_type: "image/png" },
      ],
    });
    expect(chineseName.assets[0].export_name).toBe("asset-cn-asset-0.png");
  });

  it("sends the group plan as the array expected by the endpoint", async () => {
    const items = [{ id: "one", category: "shoes" }];
    await groupPlan({ items });
    expect(request).toHaveBeenCalledWith("/product-library/group-plan", {
      method: "POST",
      body: JSON.stringify(items),
    });
  });

  it("splits recognition retries into batches of at most 500", async () => {
    const requestBridge = vi.fn(
      async (
        _action: string,
        _token: string,
        payload: { body: { ids: string[] } },
      ) => ({ items: payload.body.ids.map((id) => ({ id })) }),
    );
    Object.defineProperty(window, "octopDesktopLibrary", {
      configurable: true,
      value: { request: requestBridge },
    });
    const ids = Array.from({ length: 501 }, (_, i) => String(i));
    expect(await localLibrary.recognizeExisting(ids)).toHaveLength(501);
    expect(requestBridge).toHaveBeenCalledTimes(2);
    expect(
      requestBridge.mock.calls.map((call) => call[2].body.ids.length),
    ).toEqual([500, 1]);
  });

  it("sends capsuleDraft with exactly request, productId and assetIds", async () => {
    const reply = {
      ok: true,
      simulation: true,
      draft: {
        revision: 1,
        brief: "brief",
        aspectRatio: "9:16",
        shots: [
          { id: "s1", seconds: 5, description: "a" },
          { id: "s2", seconds: 5, description: "b" },
          { id: "s3", seconds: 5, description: "c" },
        ],
      },
      context: {
        product: { id: "p1", name: "商品" },
        assets: [{ id: "a1", mediaType: "image/jpeg", usage: "正面" }],
      },
    };
    const requestBridge = vi.fn(
      async (
        _action: string,
        _token: string,
        _payload: Record<string, unknown>,
      ) => reply,
    );
    Object.defineProperty(window, "octopDesktopLibrary", {
      configurable: true,
      value: { request: requestBridge },
    });
    const request = {
      op: "draft",
      brief: "brief",
      aspectRatio: "9:16",
    } as const;
    const result = await localLibrary.capsuleDraft(request, "p1", ["a1", "a2"]);
    expect(requestBridge).toHaveBeenCalledWith("capsuleDraft", "token", {
      request,
      productId: "p1",
      assetIds: ["a1", "a2"],
    });
    expect(Object.keys(requestBridge.mock.calls[0][2]).sort()).toEqual([
      "assetIds",
      "productId",
      "request",
    ]);
    expect(result).toEqual(reply);
  });

  it("maps a rejected capsuleDraft bridge error to LocalLibraryBridgeError", async () => {
    Object.defineProperty(window, "octopDesktopLibrary", {
      configurable: true,
      value: {
        request: vi.fn(async () => {
          throw { code: "AUTH_REQUIRED" };
        }),
      },
    });
    await expect(
      localLibrary.capsuleDraft(
        { op: "draft", brief: "brief", aspectRatio: "9:16" },
        "p1",
        ["a1"],
      ),
    ).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });
});
