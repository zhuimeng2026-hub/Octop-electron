import { describe, expect, it } from "vitest";

import {
  dedupeExternalApps,
  isUsableExternalApp,
  normalizeExternalAppDir,
} from "./externalAppPath";

describe("normalizeExternalAppDir", () => {
  it("lowercases and turns separators into slashes", () => {
    expect(normalizeExternalAppDir("D:\\Capsule-Cinema")).toBe(
      "d:/capsule-cinema",
    );
  });

  it("drops a trailing separator", () => {
    expect(normalizeExternalAppDir("D:/rea-video/")).toBe("d:/rea-video");
  });

  it("ignores surrounding whitespace", () => {
    expect(normalizeExternalAppDir("  D:\\rea-video  ")).toBe("d:/rea-video");
  });
});

describe("dedupeExternalApps", () => {
  const entry = (overrides: Record<string, unknown> = {}) => ({
    id: "a",
    path: "D:\\capsule-cinema",
    enabled: true,
    ...overrides,
  });

  it("keeps one entry per application directory", () => {
    const result = dedupeExternalApps([
      entry({ id: "ext_capsule_cinema" }),
      entry({ id: "preset-capsule-cinema" }),
    ]);
    expect(result.map((item) => item.id)).toEqual(["ext_capsule_cinema"]);
  });

  it("keeps entries of different applications", () => {
    const result = dedupeExternalApps([
      entry({ id: "a", path: "D:\\capsule-cinema" }),
      entry({ id: "b", path: "D:\\rea-video" }),
    ]);
    expect(result).toHaveLength(2);
  });

  it("treats a directory that differs only in case as the same one", () => {
    const result = dedupeExternalApps([
      entry({ id: "a", path: "D:\\Capsule-Cinema" }),
      entry({ id: "b", path: "d:/capsule-cinema/" }),
    ]);
    expect(result).toHaveLength(1);
  });

  it("drops a disabled entry", () => {
    const result = dedupeExternalApps([entry({ enabled: false })]);
    expect(result).toHaveLength(0);
  });

  it("lets a disabled entry not hide a working one", () => {
    const result = dedupeExternalApps([
      entry({ id: "a", enabled: false }),
      entry({ id: "b", enabled: true }),
    ]);
    expect(result.map((item) => item.id)).toEqual(["b"]);
  });
});

describe("isUsableExternalApp", () => {
  it("accepts an enabled entry the shell validated", () => {
    expect(
      isUsableExternalApp({ enabled: true, validation: { ok: true } }),
    ).toBe(true);
  });

  it("rejects an entry whose application directory is gone", () => {
    expect(
      isUsableExternalApp({
        enabled: true,
        validation: { ok: false },
      }),
    ).toBe(false);
  });

  it("rejects a disabled entry", () => {
    expect(
      isUsableExternalApp({ enabled: false, validation: { ok: true } }),
    ).toBe(false);
  });

  it("accepts an entry without a verdict", () => {
    // An older shell may not report one; refusing to use the entry would
    // break a configuration that works.
    expect(isUsableExternalApp({ enabled: true })).toBe(true);
  });
});
