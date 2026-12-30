import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogLevel } from "@azure/msal-browser";

const mocks = vi.hoisted(() => {
  const initialize = vi.fn().mockResolvedValue(undefined);
  const constructorSpy = vi.fn();

  class PublicClientApplication {
    initialize = initialize;

    constructor(config: unknown) {
      constructorSpy(config);
    }
  }

  return {
    initialize,
    constructorSpy,
    PublicClientApplication,
  };
});

vi.mock("@azure/msal-browser", () => ({
  LogLevel: {
    Error: "error",
    Info: "info",
    Verbose: "verbose",
    Warning: "warning",
  },
  PublicClientApplication: mocks.PublicClientApplication,
}));

async function importModule() {
  return import("@/lib/auth/msalConfig");
}

describe("msalConfig", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.initialize.mockReset().mockResolvedValue(undefined);
    mocks.constructorSpy.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the correct graph endpoint and authority URL for the global cloud", async () => {
    const { getAuthorityUrl } = await importModule();
    const { getGraphEndpoint } = await import("@/lib/graph/endpoints");

    expect(getGraphEndpoint()).toBe("https://graph.microsoft.com");
    expect(getAuthorityUrl()).toBe("https://login.microsoftonline.com/common");
    expect(getAuthorityUrl("tenant-id")).toBe(
      "https://login.microsoftonline.com/tenant-id"
    );
  });

  it("creates the MSAL instance with secure defaults and required scopes", async () => {
    const module = await importModule();

    expect(mocks.constructorSpy).toHaveBeenCalledTimes(1);
    expect(module.loginRequest.scopes).toEqual(module.REQUIRED_SCOPES);
    expect(module.msalConfig.cache).toEqual({
      cacheLocation: "sessionStorage",
    });
    expect(module.msalConfig.auth.authority).toBe("https://login.microsoftonline.com/common");
    expect(module.msalConfig.auth.redirectUri).toBe("http://localhost:3000/auth/redirect");
    expect(module.msalConfig.auth.postLogoutRedirectUri).toBe(
      "http://localhost:3000/auth/redirect"
    );
  });

  it("gives the user 5 minutes in the sign-in popup, for MFA and consent", async () => {
    const module = await importModule();

    expect(module.msalConfig.system?.popupBridgeTimeout).toBe(300_000);
  });

  it("sends every flow to the redirect bridge page on the initiating browser origin", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_MSAL_REDIRECT_URI",
      "https://www.intunehydrationkit.com"
    );

    const module = await importModule();
    const bridgeUri = `${window.location.origin}/auth/redirect`;

    expect(module.MSAL_REDIRECT_BRIDGE_PATH).toBe("/auth/redirect");
    expect(module.redirectBridgeUri).toBe(bridgeUri);
    // Popup sign-in, silent iframe renewal, and popup sign-out all need the bridge.
    expect(module.msalConfig.auth.redirectUri).toBe(bridgeUri);
    expect(module.msalConfig.auth.postLogoutRedirectUri).toBe(bridgeUri);
  });

  it("explains when the Entra client ID is missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_MSAL_CLIENT_ID", "");
    const module = await importModule();

    expect(module.getMsalConfigurationError()).toContain("NEXT_PUBLIC_MSAL_CLIENT_ID");

  });

  it("routes logger messages to the expected console method and skips PII logs", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const module = await importModule();
    const logger = module.msalConfig.system?.loggerOptions?.loggerCallback;

    logger?.(LogLevel.Error, "error message", false);
    logger?.(LogLevel.Info, "info message", false);
    logger?.(LogLevel.Verbose, "debug message", false);
    logger?.(LogLevel.Warning, "warn message", false);
    logger?.(LogLevel.Error, "pii message", true);

    expect(errorSpy).toHaveBeenCalledWith("error message");
    expect(infoSpy).toHaveBeenCalledWith("info message");
    expect(debugSpy).toHaveBeenCalledWith("debug message");
    expect(warnSpy).toHaveBeenCalledWith("warn message");
    expect(errorSpy).not.toHaveBeenCalledWith("pii message");
  });

  it("initializes MSAL only once and reuses the in-flight promise", async () => {
    let resolveInitialize: (() => void) | undefined;
    const initializePromise = new Promise<void>((resolve) => {
      resolveInitialize = resolve;
    });
    mocks.initialize.mockReturnValueOnce(initializePromise);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const module = await importModule();

    const firstCall = module.initializeMsal();
    const secondCall = module.initializeMsal();

    expect(mocks.initialize).toHaveBeenCalledTimes(1);

    resolveInitialize?.();
    await Promise.all([firstCall, secondCall]);

    expect(logSpy).toHaveBeenCalledWith("[MSAL] Instance initialized successfully");

    await module.initializeMsal();
    expect(mocks.initialize).toHaveBeenCalledTimes(1);
  });

  it("shares one initialization with msal-react, which calls instance.initialize()", async () => {
    let resolveInitialize: (() => void) | undefined;
    mocks.initialize.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveInitialize = resolve;
      })
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    const module = await importModule();

    // msal-react's MsalProvider effect runs before the app's own effect.
    const providerCall = module.msalInstance.initialize();
    const appCall = module.initializeMsal();

    expect(mocks.initialize).toHaveBeenCalledTimes(1);
    expect(appCall).toBe(providerCall);
    resolveInitialize?.();
    await Promise.all([providerCall, appCall]);
  });

  it("shares an in-flight initialization failure across concurrent callers", async () => {
    let rejectInitialize: ((reason?: unknown) => void) | undefined;
    mocks.initialize.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        rejectInitialize = reject;
      })
    );
    const failure = new Error("crypto unavailable");
    const module = await importModule();

    const providerCall = module.msalInstance.initialize();
    const appCall = module.initializeMsal();

    expect(mocks.initialize).toHaveBeenCalledTimes(1);
    expect(appCall).toBe(providerCall);

    rejectInitialize?.(failure);
    await expect(providerCall).rejects.toBe(failure);
    await expect(appCall).rejects.toBe(failure);
  });

  it("resets the cached promise on rejection so a subsequent initialization can recover", async () => {
    const failure = new Error("transient storage error");
    mocks.initialize.mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const onInitialized = vi.fn();
    const unsubscribedListener = vi.fn();
    const module = await importModule();

    const unsubscribeActive = module.subscribeMsalInitialized(onInitialized);
    const unsubscribeRemoved = module.subscribeMsalInitialized(unsubscribedListener);
    unsubscribeRemoved();

    await expect(module.msalInstance.initialize()).rejects.toBe(failure);
    expect(onInitialized).not.toHaveBeenCalled();

    await expect(module.initializeMsal()).resolves.toBeUndefined();
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    expect(logSpy).toHaveBeenCalledWith("[MSAL] Instance initialized successfully");
    expect(onInitialized).toHaveBeenCalledTimes(1);
    expect(unsubscribedListener).not.toHaveBeenCalled();

    // Once recovered, subsequent calls reuse the resolved promise.
    await module.initializeMsal();
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    unsubscribeActive();
  });
});
