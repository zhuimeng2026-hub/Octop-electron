import { beforeEach, describe, expect, it } from "vitest";
import {
  loadSidebarNavLayout,
  saveSidebarNavLayout,
  sidebarNavStorageKey,
} from "./sidebarNavStorage";
import type { SidebarNavLayout } from "./sidebarNavLayout";

const layout: SidebarNavLayout = {
  groups: [{ id: "video" }],
  items: [
    { key: "chat" },
    { key: "micro-drama", group: "video" },
  ],
};

describe("sidebarNavStorage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns undefined until a user has a local record", () => {
    expect(loadSidebarNavLayout(1)).toBeUndefined();
    expect(loadSidebarNavLayout(null)).toBeUndefined();
  });

  it("round-trips a layout per user", () => {
    expect(saveSidebarNavLayout(1, layout)).toBe(true);
    expect(loadSidebarNavLayout(1)).toEqual(layout);
    expect(loadSidebarNavLayout(2)).toBeUndefined();
    expect(localStorage.getItem(sidebarNavStorageKey(1))).toBe(JSON.stringify(layout));
  });

  it("stores an explicit null when the user resets to the default layout", () => {
    expect(saveSidebarNavLayout(1, null)).toBe(true);
    expect(loadSidebarNavLayout(1)).toBeNull();
  });

  it("ignores malformed stored values", () => {
    localStorage.setItem(sidebarNavStorageKey(1), "{broken");
    expect(loadSidebarNavLayout(1)).toBeUndefined();
    localStorage.setItem(sidebarNavStorageKey(1), JSON.stringify({ groups: [] }));
    expect(loadSidebarNavLayout(1)).toBeUndefined();
  });
});
