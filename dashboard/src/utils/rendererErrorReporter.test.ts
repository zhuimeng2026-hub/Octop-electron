import { describe, expect, it } from "vitest";

import { describeRendererError } from "./rendererErrorReporter";

describe("describeRendererError", () => {
  it("keeps the message of a real Error", () => {
    const line = describeRendererError("error", new Error("boom"));
    expect(line).toContain("[renderer-crash] error");
    expect(line).toContain("boom");
  });

  it("keeps a handful of stack frames", () => {
    const error = new Error("boom");
    error.stack = [
      "Error: boom",
      ...Array.from({ length: 30 }, (_, i) => `  at fn${i} (file.ts:${i})`),
    ].join("\n");
    const line = describeRendererError("error", error);
    const frames = line
      .split("|")
      .filter((part) => part.trim().startsWith("at "));
    expect(frames.length).toBeLessThanOrEqual(8);
    expect(line).toContain("fn0");
  });

  it("handles a thrown string", () => {
    expect(describeRendererError("error", "plain text")).toContain(
      "plain text",
    );
  });

  it("handles a thrown object that cannot be serialised", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const line = describeRendererError("error", cyclic);
    expect(line).toContain("[renderer-crash] error");
  });

  it("includes the component stack for a React error", () => {
    const line = describeRendererError(
      "react",
      new Error("render failed"),
      "\n    at Foo\n    at Bar",
    );
    expect(line).toContain("component:");
    expect(line).toContain("Foo");
  });

  it("stays within the message budget", () => {
    const error = new Error("x".repeat(5000));
    error.stack = Array.from({ length: 100 }, () => "  at fn (file.ts:1)").join(
      "\n",
    );
    expect(describeRendererError("error", error).length).toBeLessThanOrEqual(
      1200,
    );
  });

  it("labels the rejection kind", () => {
    expect(
      describeRendererError("unhandledrejection", new Error("nope")),
    ).toContain("[renderer-crash] unhandledrejection");
  });
});
