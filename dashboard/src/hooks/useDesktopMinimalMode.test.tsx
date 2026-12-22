import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_MINIMAL_LANDING,
  isDesktopMinimalPath,
  useDesktopMinimalLanding,
  useDesktopMinimalMode,
} from "./useDesktopMinimalMode";

const NATIVE_MARKER = "data-octop-minimal-native";

function setBridge(value: unknown) {
  Object.defineProperty(window, "octopDesktopVideo", {
    configurable: true,
    writable: true,
    value,
  });
}

function clearBridge() {
  Reflect.deleteProperty(window, "octopDesktopVideo");
  document.documentElement.removeAttribute(NATIVE_MARKER);
}

function pressRestoreShortcut() {
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "F9",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
    }),
  );
}

afterEach(() => {
  clearBridge();
  vi.useRealTimers();
});

describe("isDesktopMinimalPath", () => {
  it.each([
    DESKTOP_MINIMAL_LANDING,
    "/product-library/video-wizard",
    "/local-library",
    "/video-environment",
    "/micro-drama",
    "/micro-drama/review",
  ])("allows %s", (path) => {
    expect(isDesktopMinimalPath(path)).toBe(true);
  });

  it("ignores query strings, hashes and trailing slashes like the router", () => {
    expect(isDesktopMinimalPath("/micro-drama/")).toBe(true);
    expect(isDesktopMinimalPath("/micro-drama/review/")).toBe(true);
    expect(isDesktopMinimalPath("/micro-drama?tab=script")).toBe(true);
    expect(isDesktopMinimalPath("/micro-drama/review/?project=1#review")).toBe(
      true,
    );
    expect(isDesktopMinimalPath("/local-library/")).toBe(true);
  });

  it("rejects other pages and lookalike prefixes", () => {
    expect(isDesktopMinimalPath("/chat")).toBe(false);
    expect(isDesktopMinimalPath("/")).toBe(false);
    expect(isDesktopMinimalPath("/product-library-old")).toBe(false);
    expect(isDesktopMinimalPath("/micro-drama-old")).toBe(false);
    expect(isDesktopMinimalPath("/micro-drama/other")).toBe(false);
    expect(isDesktopMinimalPath("/micro-drama/review-extra")).toBe(false);
  });
});

describe("useDesktopMinimalMode", () => {
  it("stays off in an ordinary browser", () => {
    clearBridge();
    vi.useFakeTimers();
    const { result } = renderHook(() => useDesktopMinimalMode());
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(false);
    expect(document.documentElement.hasAttribute(NATIVE_MARKER)).toBe(false);
  });

  it("turns on when the video bridge is present", () => {
    setBridge({ version: 1 });
    const { result } = renderHook(() => useDesktopMinimalMode());
    expect(result.current).toBe(true);
    expect(document.documentElement.getAttribute(NATIVE_MARKER)).toBe("1");
  });

  it("respects the shell's explicit OCTOP_DESKTOP_MINIMAL=0 opt-out", () => {
    setBridge({ version: 1, minimalMode: false });
    vi.useFakeTimers();
    const { result } = renderHook(() => useDesktopMinimalMode());
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(false);
  });

  it("picks up a bridge injected after the first render", () => {
    clearBridge();
    vi.useFakeTimers();
    const { result } = renderHook(() => useDesktopMinimalMode());
    expect(result.current).toBe(false);
    act(() => {
      setBridge({ version: 1 });
      vi.advanceTimersByTime(200);
    });
    expect(result.current).toBe(true);
  });

  it("keeps the compact navigation when Ctrl+Shift+F9 is pressed", () => {
    setBridge({ version: 1 });
    const { result } = renderHook(() => useDesktopMinimalMode());
    expect(result.current).toBe(true);

    act(() => pressRestoreShortcut());
    expect(result.current).toBe(true);
    expect(document.documentElement.getAttribute(NATIVE_MARKER)).toBe("1");

    act(() => pressRestoreShortcut());
    expect(result.current).toBe(true);
  });
});

describe("useDesktopMinimalLanding", () => {
  it("lands once and leaves later navigation alone", () => {
    setBridge({ version: 1 });
    const navigate = vi.fn();
    const { rerender } = renderHook(
      ({ path }: { path: string }) => useDesktopMinimalLanding(path, navigate),
      { initialProps: { path: "/chat" } },
    );
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(DESKTOP_MINIMAL_LANDING, {
      replace: true,
    });

    rerender({ path: "/experts" });
    rerender({ path: "/chat" });
    rerender({ path: "/micro-drama/review" });
    rerender({ path: "/micro-drama" });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it.each(["/micro-drama", "/micro-drama/review"])(
    "does not redirect when starting on %s",
    (path) => {
      setBridge({ version: 1 });
      const navigate = vi.fn();
      const { result } = renderHook(() =>
        useDesktopMinimalLanding(path, navigate),
      );
      expect(result.current).toBe(true);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it.each(["/micro-drama", "/micro-drama/review", "/micro-drama/review/"])(
    "does not redirect when the bridge arrives late on %s",
    (path) => {
      clearBridge();
      vi.useFakeTimers();
      const navigate = vi.fn();
      const { result } = renderHook(() =>
        useDesktopMinimalLanding(path, navigate),
      );
      expect(result.current).toBe(false);
      act(() => {
        setBridge({ version: 1 });
        vi.advanceTimersByTime(200);
      });
      expect(result.current).toBe(true);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it("redirects once when a late bridge becomes ready on another page", () => {
    clearBridge();
    vi.useFakeTimers();
    const navigate = vi.fn();
    const { result } = renderHook(() =>
      useDesktopMinimalLanding("/chat", navigate),
    );
    expect(result.current).toBe(false);
    act(() => {
      setBridge({ version: 1 });
      vi.advanceTimersByTime(200);
    });
    expect(result.current).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(DESKTOP_MINIMAL_LANDING, {
      replace: true,
    });
  });

  it("does not redirect an ordinary browser", () => {
    clearBridge();
    vi.useFakeTimers();
    const navigate = vi.fn();
    renderHook(() => useDesktopMinimalLanding("/chat", navigate));
    act(() => vi.advanceTimersByTime(1000));
    expect(navigate).not.toHaveBeenCalled();
  });
});
