import { describe, expect, it } from "vitest";

import { parseArgs } from "./ExternalAppsDrawer";

describe("parseArgs", () => {
  it("returns an empty list for empty input", () => {
    expect(parseArgs("")).toEqual([]);
    expect(parseArgs(undefined)).toEqual([]);
    expect(parseArgs("   ")).toEqual([]);
  });

  it("splits arguments on whitespace", () => {
    expect(parseArgs("--fast --verbose")).toEqual(["--fast", "--verbose"]);
  });

  it("keeps a quoted argument together", () => {
    expect(parseArgs('--title "two words"')).toEqual([
      "--title",
      "two words",
    ]);
  });

  it("collapses repeated whitespace", () => {
    expect(parseArgs("  a   b  ")).toEqual(["a", "b"]);
  });

  it("keeps a quoted argument that contains a space in the middle", () => {
    expect(parseArgs('"C:\\Program Files\\app.exe" --flag')).toEqual([
      "C:\\Program Files\\app.exe",
      "--flag",
    ]);
  });
});
