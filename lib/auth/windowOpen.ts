import { handleOptionalBrowserApiError } from "@/lib/utils/errors";

/**
 * MSAL opens the Microsoft sign-in window with `popupWindowParent.open(...)`.
 * `popupWindowParent` defaults to `window`, so sign-in fails with
 * "open is not a function" when `window.open` is no longer callable.
 * Capture the native function at startup and restore it before MSAL popup calls.
 */
const capturedWindowOpen =
  typeof window !== "undefined" && typeof window.open === "function"
    ? window.open.bind(window)
    : null;

function recoverWindowOpenFromFrame(): typeof window.open | null {
  if (typeof document === "undefined" || !document.body) return null;

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  iframe.style.display = "none";
  document.body.appendChild(iframe);
  try {
    const recovered = iframe.contentWindow?.open;
    return typeof recovered === "function" ? recovered.bind(window) : null;
  } finally {
    iframe.remove();
  }
}

export function ensureNativeWindowOpen(): void {
  if (typeof window === "undefined") return;
  if (typeof window.open === "function") return;

  const nativeOpen =
    capturedWindowOpen ??
    (typeof Window.prototype.open === "function"
      ? Window.prototype.open.bind(window)
      : recoverWindowOpenFromFrame());
  if (!nativeOpen) return;

  const current = Object.getOwnPropertyDescriptor(window, "open");
  try {
    if (current && current.configurable === false) {
      if (current.writable) {
        window.open = nativeOpen;
      }
      return;
    }

    Object.defineProperty(window, "open", {
      configurable: true,
      enumerable: current?.enumerable ?? true,
      writable: true,
      value: nativeOpen,
    });
  } catch (error) {
    // Leave an unrepairable window.open alone rather than throwing during sign-in.
    handleOptionalBrowserApiError("Object.defineProperty(window, 'open')", error);
  }
}
