import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("ensureNativeWindowOpen startup recovery", () => {
  const windowDescriptor = Object.getOwnPropertyDescriptor(window, "open")!;
  const prototypeDescriptor = Object.getOwnPropertyDescriptor(Window.prototype, "open");

  function setOpen(target: object, value: unknown) {
    Object.defineProperty(target, "open", {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    });
  }

  beforeEach(() => {
    vi.resetModules();
    setOpen(window, document.createElement("div"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "open", windowDescriptor);
    if (prototypeDescriptor) {
      Object.defineProperty(Window.prototype, "open", prototypeDescriptor);
    } else {
      Reflect.deleteProperty(Window.prototype, "open");
    }
    vi.resetModules();
  });

  it("recovers from Window.prototype and calls it on the main window", async () => {
    const prototypeOpen = vi.fn(function (this: unknown) {
      return null;
    });
    setOpen(Window.prototype, prototypeOpen);
    const createElement = vi.spyOn(document, "createElement");

    const { ensureNativeWindowOpen } = await import("@/lib/auth/windowOpen");
    ensureNativeWindowOpen();
    window.open("https://login.microsoftonline.com", "login");
    expect(prototypeOpen.mock.contexts[0]).toBe(window);

    expect(prototypeOpen).toHaveBeenCalledWith("https://login.microsoftonline.com", "login");
    expect(createElement).not.toHaveBeenCalledWith("iframe");
  });

  it("recovers from a fresh iframe, removes it, and calls it on the main window", async () => {
    Reflect.deleteProperty(Window.prototype, "open");
    let frame: HTMLIFrameElement | undefined;
    const frameOpen = vi.fn(function (this: unknown) {
      return null;
    });
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const element = originalCreate(tag, options);
      if (tag === "iframe") {
        frame = element as HTMLIFrameElement;
        Object.defineProperty(frame, "contentWindow", {
          configurable: true,
          value: { open: frameOpen },
        });
      }
      return element;
    }) as typeof document.createElement);

    const { ensureNativeWindowOpen } = await import("@/lib/auth/windowOpen");
    ensureNativeWindowOpen();

    expect(frame).toBeDefined();
    expect(frame!.isConnected).toBe(false);
    expect(document.querySelector("iframe")).toBeNull();

    window.open("https://login.microsoftonline.com", "login");
    expect(frameOpen.mock.contexts[0]).toBe(window);
    expect(frameOpen).toHaveBeenCalledWith("https://login.microsoftonline.com", "login");
  });
});
