import { describe, expect, it } from "vitest";

import { findCapsuleCinemaEntry } from "./capsuleCinema";
import type { ExternalAppEntry } from "../utils/desktopBridge";

function entry(partial: Partial<ExternalAppEntry>): ExternalAppEntry {
  return {
    id: "x",
    name: "x",
    kind: "mcp",
    path: "C:\\x",
    command: "",
    args: [],
    cwd: "",
    description: "",
    enabled: true,
    validation: null,
    ...partial,
  } as ExternalAppEntry;
}

describe("findCapsuleCinemaEntry", () => {
  it("finds the studio by its directory", () => {
    const found = findCapsuleCinemaEntry([
      entry({ id: "a", name: "other", path: "C:\\capsule-cinema" }),
    ]);
    expect(found?.id).toBe("a");
  });

  it("finds the studio by its name", () => {
    const found = findCapsuleCinemaEntry([
      entry({ id: "a", name: "capsule studio", path: "C:\\elsewhere" }),
    ]);
    expect(found?.id).toBe("a");
  });

  it("finds the studio by its Chinese name", () => {
    const found = findCapsuleCinemaEntry([
      entry({ id: "a", name: "胶囊影棚", path: "C:\\elsewhere" }),
    ]);
    expect(found?.id).toBe("a");
  });

  it("accepts a cli entry", () => {
    // The shell registers the managed studio as a `cli` entry (it runs
    // scripts/run_concat.py). Matching on `mcp` alone made the studio
    // invisible while the shell reported it as ready.
    const found = findCapsuleCinemaEntry([
      entry({
        id: "managed-capsule-cinema",
        kind: "cli",
        name: "胶囊影棚",
        path: "C:\\studio",
      }),
    ]);
    expect(found?.id).toBe("managed-capsule-cinema");
  });

  it("ignores a disabled entry", () => {
    const found = findCapsuleCinemaEntry([
      entry({ id: "a", name: "胶囊影棚", path: "C:\\studio", enabled: false }),
    ]);
    expect(found).toBeNull();
  });

  it("skips an entry whose application directory is gone", () => {
    // The legacy preset points at `D:\capsule-cinema`, which does not exist
    // on this machine. It matched the id rules and was returned, so the
    // loader never reached the managed component the shell had ready.
    const found = findCapsuleCinemaEntry([
      entry({
        id: "preset-capsule-cinema",
        name: "胶囊影棚",
        path: "D:\\capsule-cinema",
        validation: {
          id: "preset-capsule-cinema",
          ok: false,
          code: "NOT_FOUND",
          message: "目录不存在：D:\\capsule-cinema",
        },
      }),
      entry({ id: "working", name: "胶囊影棚", path: "C:\\studio" }),
    ]);
    expect(found?.id).toBe("working");
  });

  it("returns null when nothing matches", () => {
    const found = findCapsuleCinemaEntry([
      entry({ id: "a", name: "rea-video", path: "C:\\rea-video" }),
    ]);
    expect(found).toBeNull();
  });
});
