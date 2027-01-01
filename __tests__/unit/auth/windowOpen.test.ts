import { afterEach, describe, expect, it } from "vitest";

import { ensureNativeWindowOpen } from "@/lib/auth/windowOpen";

describe("ensureNativeWindowOpen", () => {
  const originalOpen = window.open;

  afterEach(() => {
    Object.defineProperty(window, "open", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: originalOpen,
    });
  });

  it("leaves the native popup function in place", () => {
    ensureNativeWindowOpen();
    expect(typeof window.open).toBe("function");
  });

  it("restores the captured popup function when window.open is not a function", () => {
    Object.defineProperty(window, "open", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: document.createElement("div"),
    });

    expect(typeof window.open).not.toBe("function");
    ensureNativeWindowOpen();
    expect(typeof window.open).toBe("function");
  });
});
