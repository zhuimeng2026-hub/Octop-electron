import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logClientError, logClientEvent } from "./clientLog";

type LogFn = (level: "info" | "error", message: string) => void;

function installShell(log: LogFn | undefined): void {
  (window as unknown as { octopDesktop?: unknown }).octopDesktop =
    log === undefined ? { log: undefined } : { log };
}

describe("clientLog", () => {
  beforeEach(() => {
    delete (window as unknown as { octopDesktop?: unknown }).octopDesktop;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { octopDesktop?: unknown }).octopDesktop;
  });

  it("writes through the shell bridge with scope and primitives", () => {
    const written: Array<[string, string]> = [];
    installShell((level, message) => written.push([level, message]));

    logClientEvent({
      scope: "micro-drama",
      step: "project.created",
      data: { kind: "standalone", revision: 1, ok: true },
    });
    logClientError(
      "micro-drama",
      "bridge.save_failed",
      "REVIEW_REQUIRED: nope",
      {
        job_id: "job_1",
      },
    );

    expect(written).toEqual([
      [
        "info",
        "[micro-drama] project.created kind=standalone revision=1 ok=true",
      ],
      [
        "error",
        "[micro-drama] bridge.save_failed REVIEW_REQUIRED: nope job_id=job_1",
      ],
    ]);
  });

  it("falls back to the console in browser mode", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    logClientEvent({ scope: "sidebar-nav", step: "customizer.saved" });
    logClientError("sidebar-nav", "storage.save_failed", new Error("denied"), {
      user_id: 3,
    });

    expect(info).toHaveBeenCalledWith("[sidebar-nav] customizer.saved");
    expect(error).toHaveBeenCalledWith(
      "[sidebar-nav] storage.save_failed denied user_id=3",
    );
  });

  it("keeps only primitives and sanitises newlines", () => {
    const written: string[] = [];
    installShell((_level, message) => written.push(message));

    logClientEvent({
      scope: "micro-drama",
      step: "workspace.invalid_snapshot",
      detail: "line one\nline two",
      data: {
        count: 0,
        // @ts-expect-error -- callers can smuggle non-primitives through unknown.
        payload: { secret: "x" },
        missing: null,
      },
    });

    expect(written).toEqual([
      "[micro-drama] workspace.invalid_snapshot line one line two count=0",
    ]);
  });

  it("never throws when the bridge itself fails", () => {
    installShell(() => {
      throw new Error("ipc exploded");
    });
    expect(() =>
      logClientEvent({ scope: "micro-drama", step: "bridge.resolved" }),
    ).not.toThrow();
    expect(() =>
      logClientError("micro-drama", "bridge.save_threw", { weird: true }),
    ).not.toThrow();
  });
});
