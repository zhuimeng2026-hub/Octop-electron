import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logLoginError, logLoginEvent } from "./loginLog";

/**
 * The login logger has two jobs, and both are easy to break silently: get the
 * line to the shell when there is one, and never break the page when there is
 * not.
 */

type LogFn = (level: "info" | "error", message: string) => void;

function installShell(log: LogFn | undefined): void {
  (window as unknown as { octopDesktop?: unknown }).octopDesktop =
    log === undefined ? { log: undefined } : { log };
}

describe("loginLog", () => {
  beforeEach(() => {
    delete (window as unknown as { octopDesktop?: unknown }).octopDesktop;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { octopDesktop?: unknown }).octopDesktop;
  });

  it("writes through the shell bridge when there is one", () => {
    const written: Array<[string, string]> = [];
    installShell((level, message) => written.push([level, message]));

    logLoginEvent({ step: "guard.check.start" });
    logLoginEvent({
      step: "guard.me.ok",
      data: { user: "zhangsan", role: "admin" },
    });

    expect(written).toEqual([
      ["info", "[login] guard.check.start"],
      ["info", "[login] guard.me.ok user=zhangsan role=admin"],
    ]);
  });

  it("falls back to the console in browser mode (no shell)", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    logLoginEvent({
      step: "sso.start",
      data: { kind: "wechat", desktop: false },
    });
    logLoginError("sso.start.failed", new Error("boom"), { kind: "oidc" });

    expect(info).toHaveBeenCalledWith(
      "[login] sso.start kind=wechat desktop=false",
    );
    expect(error).toHaveBeenCalledWith(
      "[login] sso.start.failed boom kind=oidc",
    );
  });

  it("works against an old shell that has no log channel", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    installShell(undefined);

    expect(() => logLoginEvent({ step: "guard.noToken" })).not.toThrow();
    expect(info).toHaveBeenCalledWith("[login] guard.noToken");
  });

  it("never throws, even when the bridge itself blows up", () => {
    installShell(() => {
      throw new Error("ipc exploded");
    });
    expect(() => logLoginEvent({ step: "guard.check.start" })).not.toThrow();
    expect(() =>
      logLoginError("guard.me.failed", { weird: true }),
    ).not.toThrow();
  });

  it("keeps only primitives in the line", () => {
    const written: string[] = [];
    installShell((_level, message) => written.push(message));

    logLoginEvent({
      step: "guard.status",
      data: {
        setup_done: true,
        // @ts-expect-error -- a caller can smuggle an object through `unknown`.
        payload: { secret: "x" },
        // @ts-expect-error -- same for a nested array.
        list: [1, 2, 3],
        count: 0,
        missing: null,
        absent: undefined,
      },
    });

    expect(written).toEqual(["[login] guard.status setup_done=true count=0"]);
  });
});
