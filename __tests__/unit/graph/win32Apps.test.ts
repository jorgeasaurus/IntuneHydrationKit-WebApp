import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetAccessToken } = vi.hoisted(() => ({
  mockGetAccessToken: vi.fn(),
}));

vi.mock("@/lib/auth/authUtils", () => ({
  getAccessToken: mockGetAccessToken,
}));

import type { GraphClient } from "@/lib/graph/client";
import {
  createWin32AppFromPackage,
  getIncompleteWin32AppId,
  getWin32LobApps,
  isLegacyOwnedWin32App,
  isOwnedWin32App,
} from "@/lib/graph/win32Apps";
import { isRunCancelledError, RunCancelledError } from "@/lib/utils/retry";
import { SEVEN_ZIP_WIN32_APP } from "@/templates/win32Apps";

describe("createWin32AppFromPackage", () => {
  beforeEach(() => {
    mockGetAccessToken.mockResolvedValue("graph-access-token");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("creates, uploads, commits, and publishes the supplied Win32 content", async () => {
    const detectionScript = "Write-Output '7zip.7zip is installed'";
    const postNoRetry = vi
      .fn()
      .mockResolvedValueOnce({ id: "app-id" })
      .mockResolvedValueOnce({ id: "content-id" })
      .mockResolvedValueOnce({ id: "file-id" });
    const postAction = vi.fn().mockResolvedValue({});
    const get = vi
      .fn()
      .mockResolvedValueOnce({ uploadState: "azureStorageUriRequestSuccess", azureStorageUri: "https://upload.example/package" })
      .mockResolvedValueOnce({ uploadState: "commitFileSuccess" });
    const patch = vi.fn().mockResolvedValue({});
    const deleteApp = vi.fn().mockResolvedValue(undefined);
    const client = { postNoRetry, postAction, get, patch, delete: deleteApp };
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const app = await createWin32AppFromPackage(
      client as never,
      SEVEN_ZIP_WIN32_APP,
      {
        encryptedContent: new Blob(["encrypted-content"]),
        encryptedContentName: "IntunePackage.intunewin",
        setupFile: "Install-WinGetPackage.ps1",
        unencryptedContentSize: 42,
        encryptionInfo: {
          encryptionKey: "key",
          macKey: "mac-key",
          initializationVector: "iv",
          mac: "mac",
          profileIdentifier: "ProfileVersion1",
          fileDigest: "digest",
          fileDigestAlgorithm: "SHA256",
        },
      },
      detectionScript,
      "aWNvbg=="
    );

    expect(app.id).toBe("app-id");
    expect(postNoRetry).toHaveBeenCalledWith(
      "/deviceAppManagement/mobileApps",
      expect.objectContaining({
        displayName: "7-Zip - [IHD]",
        fileName: "7-zip.intunewin",
        setupFilePath: "Install-WinGetPackage.ps1",
        installCommandLine: "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File .\\Install-WinGetPackage.ps1",
        uninstallCommandLine: "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File .\\Uninstall-WinGetPackage.ps1",
        allowAvailableUninstall: true,
        minimumFreeDiskSpaceInMB: null,
        minimumMemoryInMB: null,
        notes: expect.stringContaining("WinGetPackageIdentifier: 7zip.7zip"),
        largeIcon: {
          "@odata.type": "#microsoft.graph.mimeContent",
          type: "image/png",
          value: "aWNvbg==",
        },
        rules: [
          expect.objectContaining({
            "@odata.type": "#microsoft.graph.win32LobAppPowerShellScriptRule",
            ruleType: "detection",
            enforceSignatureCheck: false,
            runAs32Bit: false,
          }),
        ],
      }),
      "beta",
      expect.any(Function)
    );
    const appPayload = postNoRetry.mock.calls[0]?.[1] as { rules: Array<{ scriptContent: string }> };
    expect(Buffer.from(appPayload.rules[0].scriptContent, "base64").toString("utf8")).toBe(detectionScript);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/win32-upload",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer graph-access-token",
          "Content-Type": "application/octet-stream",
          "x-intune-content-file-endpoint": "/deviceAppManagement/mobileApps/app-id/microsoft.graph.win32LobApp/contentVersions/content-id/files/file-id",
          "x-intune-upload-url": "https://upload.example/package",
        },
      })
    );
    expect(postNoRetry).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("/contentVersions/content-id/files"),
      expect.objectContaining({
        name: "IntunePackage.intunewin",
        size: 42,
        sizeEncrypted: 17,
        manifest: null,
        isDependency: false,
      }),
      "beta",
      expect.any(Function)
    );
    expect(postAction).toHaveBeenLastCalledWith(
      expect.stringContaining("/files/file-id/commit"),
      expect.objectContaining({ fileEncryptionInfo: expect.objectContaining({ profileIdentifier: "ProfileVersion1" }) }),
      "beta"
    );
    expect(patch).toHaveBeenCalledWith(
      "/deviceAppManagement/mobileApps/app-id",
      expect.objectContaining({ committedContentVersion: "content-id" }),
      "beta"
    );
    expect(deleteApp).not.toHaveBeenCalled();
  });

  it("requires both hydration and WinGet ownership markers", () => {
    expect(isOwnedWin32App({
      id: "owned",
      displayName: "7-Zip - [IHD]",
      description: "Imported by Intune Hydration Kit",
      notes: "Imported from WinGet\nWinGetPackageIdentifier: 7zip.7zip",
    })).toBe(true);
    expect(isOwnedWin32App({
      id: "generic-hydration",
      displayName: "7-Zip - [IHD]",
      description: "Imported by Intune Hydration Kit",
      notes: "Different workload",
    })).toBe(false);
    expect(isOwnedWin32App({
      id: "external-winget",
      displayName: "7-Zip",
      description: "Third-party app",
      notes: "Imported from WinGet",
    })).toBe(false);
    expect(isOwnedWin32App({
      id: "case-insensitive",
      displayName: "7-Zip - [IHD]",
      description: "imported by intune hydration kit",
      notes: "imported from winget",
    })).toBe(true);
    expect(isOwnedWin32App({
      id: "name-prefix-only",
      displayName: "7-Zip - [IHD]",
      description: "[IHD] app",
      notes: "Imported from WinGet",
    })).toBe(false);
  });

  it("recognizes only the exact legacy 7-Zip proof package fingerprint", () => {
    const legacyApp = {
      "@odata.type": "#microsoft.graph.win32LobApp",
      id: "legacy-7zip",
      displayName: "7-Zip - [IHD]",
      description: "7-Zip is a file archiver with a high compression ratio. - Imported by Intune Hydration Kit",
      notes: "File archiver utility",
      publisher: "Igor Pavlov",
      owner: "Igor Pavlov",
      developer: "Igor Pavlov",
      informationUrl: "https://www.7-zip.org",
      privacyInformationUrl: "https://www.7-zip.org",
      fileName: "7zip-25.01.intunewin",
      size: 2315712,
      setupFilePath: "Deploy-Application.exe",
      installCommandLine: "Deploy-Application.exe install",
      uninstallCommandLine: "Deploy-Application.exe uninstall",
      allowAvailableUninstall: false,
    };

    expect(isLegacyOwnedWin32App(legacyApp, SEVEN_ZIP_WIN32_APP)).toBe(true);
    expect(isLegacyOwnedWin32App(
      { ...legacyApp, displayName: "[IHD] 7-Zip" },
      SEVEN_ZIP_WIN32_APP
    )).toBe(true);
    expect(isLegacyOwnedWin32App(
      { ...legacyApp, displayName: "Renamed 7-Zip" },
      SEVEN_ZIP_WIN32_APP
    )).toBe(false);
    expect(isLegacyOwnedWin32App(
      { ...legacyApp, setupFilePath: "unrelated-installer.exe" },
      SEVEN_ZIP_WIN32_APP
    )).toBe(false);
  });

  const RENEWAL_FAILED = "azureStorageUriRenewalFailed";
  const RENEWAL_PENDING = "azureStorageUriRenewalPending";
  const RENEWAL_SUCCESS = "azureStorageUriRenewalSuccess";
  const APP_ENDPOINT = "/deviceAppManagement/mobileApps/app-id";
  const CONTENT_ENDPOINT = `${APP_ENDPOINT}/microsoft.graph.win32LobApp/contentVersions`;
  const fileEndpoint = (version: number) => `${CONTENT_ENDPOINT}/content-${version}/files/file-id`;
  const initialUri = (version: number) => `https://fakeacct01.blob.core.windows.net/c/content-${version}?sig=FAKESIG`;
  const renewedUri = (version: number) => `https://fakeacct01.blob.core.windows.net/c/content-${version}-renewed?sig=FAKESIG`;
  /** The message that GraphClient gives for the 400 that Intune returned in run 48127398997. */
  const RENEWAL_REFUSED_MESSAGE =
    '[400] {\r\n  "_version": 3,\r\n  "Message": "SAS renewal can not be started until status for SAS request or prior a renewal ' +
    "has transitioned to 'Success'. - Operation ID (for customer support): 00000000-0000-0000-0000-000000000000 - " +
    'Activity ID: 11111111-1111-1111-1111-111111111111"\r\n}';

  /** What one content version of the fake tenant does. */
  interface VersionScript {
    /** Relay answers for this version's file, in order, then "ok". */
    relay?: Array<"ok" | "authFailed" | "failed">;
    /** States that the reads give after renewUpload (the last one repeats), or the Graph error of renewUpload. */
    renewal?: string[] | "refused" | Error;
    /** A read in azureStorageUriRenewalSuccess gives the rejected URI again. */
    keepUri?: boolean;
  }

  /**
   * A fake Intune tenant behind the Graph client and the relay. Each POST to contentVersions makes content-1,
   * content-2, and so on, and each version follows its entry in `versions`. The relay finds the version from the
   * content file endpoint header.
   */
  function fakeTenant({
    initialState = "azureStorageUriRequestSuccess",
    versions = [{}] as VersionScript[],
    deleteVersionError = undefined as Error | undefined,
  } = {}) {
    let versionCount = 0;
    const files = new Map<number, { reads: string[]; uri: string; relay: Array<"ok" | "authFailed" | "failed"> }>();
    const versionOf = (endpoint: string) => Number(/contentVersions\/content-(\d+)/.exec(endpoint)?.[1]);
    const script = (version: number) => versions[version - 1] ?? {};
    const client = {
      postNoRetry: vi.fn(async (endpoint: string) => {
        if (endpoint === "/deviceAppManagement/mobileApps") return { id: "app-id" };
        if (endpoint === CONTENT_ENDPOINT) {
          versionCount += 1;
          return { id: `content-${versionCount}` };
        }
        const version = versionOf(endpoint);
        files.set(version, { reads: [initialState], uri: initialUri(version), relay: [...(script(version).relay ?? [])] });
        return { id: "file-id" };
      }),
      get: vi.fn(async (endpoint: string) => {
        const version = versionOf(endpoint);
        const file = files.get(version)!;
        const uploadState = file.reads.length > 1 ? file.reads.shift()! : file.reads[0];
        if (uploadState === RENEWAL_SUCCESS && !script(version).keepUri) file.uri = renewedUri(version);
        return { id: "file-id", uploadState, azureStorageUri: file.uri };
      }),
      postAction: vi.fn(async (endpoint: string) => {
        const version = versionOf(endpoint);
        const file = files.get(version)!;
        if (endpoint === `${fileEndpoint(version)}/renewUpload`) {
          const renewal = script(version).renewal;
          if (renewal === undefined) throw new Error(`No renewal outcome for content-${version}.`);
          if (renewal === "refused") throw Object.assign(new Error(RENEWAL_REFUSED_MESSAGE), { status: 400 });
          if (renewal instanceof Error) throw renewal;
          file.reads = [...renewal];
        } else if (endpoint === `${fileEndpoint(version)}/commit`) {
          file.reads = ["commitFileSuccess"];
        }
        return {};
      }),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn(async (endpoint: string) => {
        if (deleteVersionError && endpoint.includes("/contentVersions/")) throw deleteVersionError;
      }),
    };
    const relay = vi.fn(async (_url: string, request: RequestInit & { headers: Record<string, string> }) => {
      const answer = files.get(versionOf(request.headers["x-intune-content-file-endpoint"]))!.relay.shift();
      if (answer === "authFailed") {
        return Response.json(
          {
            error: "Azure Storage rejected the upload signature.",
            code: "azureStorageAuthorizationFailed",
            operation: "block upload",
            azureStatus: 403,
            azureErrorCode: "AuthenticationFailed",
            sameUrlRetries: 1,
          },
          { status: 502 }
        );
      }
      if (answer === "failed") return Response.json({ error: "Azure Storage upload failed." }, { status: 502 });
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", relay);
    const postsTo = (suffix: string) =>
      client.postNoRetry.mock.calls.filter(([endpoint]) => endpoint === suffix).length;
    const renewCalls = () =>
      client.postAction.mock.calls.map(([endpoint]) => endpoint).filter((endpoint) => endpoint.endsWith("/renewUpload"));
    const relayUrls = () => relay.mock.calls.map(([, request]) => request.headers["x-intune-upload-url"]);
    const deletes = () => client.delete.mock.calls.map(([endpoint]) => endpoint);
    const warnings = () => vi.mocked(console.warn).mock.calls.map(([line]) => line);
    return { client, relay, postsTo, renewCalls, relayUrls, deletes, warnings };
  }

  /** Runs the create on fake timers and gives its settled result. */
  async function createOnFakeTimers(client: unknown) {
    vi.useFakeTimers();
    const settled = createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected").then(
      (app) => ({ app, error: undefined as unknown }),
      (error: unknown) => ({ app: undefined, error })
    );
    await vi.runAllTimersAsync();
    return settled;
  }

  /** Expects a create that published content version `version` and removed only the versions before it. */
  function expectPublishedVersion(fake: ReturnType<typeof fakeTenant>, version: number) {
    expect(fake.postsTo("/deviceAppManagement/mobileApps")).toBe(1);
    expect(fake.postsTo(CONTENT_ENDPOINT)).toBe(version);
    expect(fake.client.postAction).toHaveBeenCalledWith(`${fileEndpoint(version)}/commit`, expect.anything(), "beta");
    expect(fake.client.patch).toHaveBeenCalledWith(
      APP_ENDPOINT,
      expect.objectContaining({ committedContentVersion: `content-${version}` }),
      "beta"
    );
    expect(fake.deletes()).toEqual(
      Array.from({ length: version - 1 }, (_, index) => `${CONTENT_ENDPOINT}/content-${index + 1}`)
    );
  }

  it.each([
    "azureStorageUriRequestFailed",
    "azureStorageUriRequestTimedOut",
    "azureStorageUriRenewalFailed",
    "azureStorageUriRenewalTimedOut",
    "commitFileTimedOut",
  ])("fails at once with the typed upload state error on %s", async (state) => {
    const fake = fakeTenant({ initialState: state });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({ name: "Win32UploadStateError", uploadState: state });
    expect((error as Error).message).toBe(`Intune reported Win32 content upload state ${state}.`);
    expect(fake.client.get).toHaveBeenCalledTimes(1);
    expect(fake.postsTo(CONTENT_ENDPOINT)).toBe(1);
  });

  it("renews an expired Azure upload URL before committing content", async () => {
    const fake = fakeTenant({ versions: [{ relay: ["authFailed"], renewal: [RENEWAL_PENDING, RENEWAL_SUCCESS] }] });

    const { app, error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(app?.id).toBe("app-id");
    expect(fake.renewCalls()).toEqual([`${fileEndpoint(1)}/renewUpload`]);
    expect(fake.relayUrls()).toEqual([initialUri(1), renewedUri(1)]);
    expect(fake.relay).toHaveBeenLastCalledWith(
      "/api/win32-upload",
      expect.objectContaining({
        headers: {
          Authorization: "Bearer graph-access-token",
          "Content-Type": "application/octet-stream",
          "x-intune-content-file-endpoint": fileEndpoint(1),
          "x-intune-upload-url": renewedUri(1),
        },
      })
    );
    expectPublishedVersion(fake, 1);
  });

  it("uploads a fresh content version on the same app after renewUpload is refused", async () => {
    const fake = fakeTenant({ versions: [{ relay: ["authFailed"], renewal: "refused" }, {}] });

    const { app, error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(app?.id).toBe("app-id");
    expect(fake.renewCalls()).toEqual([`${fileEndpoint(1)}/renewUpload`]);
    expect(fake.relayUrls()).toEqual([initialUri(1), initialUri(2)]);
    expectPublishedVersion(fake, 2);
    expect(fake.warnings()).toEqual([
      "[Win32] Upload content attempt: attempt=1/3 reason=renewalRefused contentVersionCleanup=deleted",
    ]);
  });

  it.each([
    [RENEWAL_FAILED, [RENEWAL_PENDING, RENEWAL_FAILED]],
    ["azureStorageUriRenewalTimedOut", ["azureStorageUriRenewalTimedOut"]],
  ])("uploads a fresh content version after %s and does not renew again", async (reason, renewal) => {
    const fake = fakeTenant({ versions: [{ relay: ["authFailed"], renewal }, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(fake.renewCalls()).toEqual([`${fileEndpoint(1)}/renewUpload`]);
    expect(fake.relayUrls()).toEqual([initialUri(1), initialUri(2)]);
    expectPublishedVersion(fake, 2);
    expect(fake.warnings()).toEqual([
      `[Win32] Upload content attempt: attempt=1/3 reason=${reason} contentVersionCleanup=deleted`,
    ]);
  });

  it("uploads a fresh content version when Intune renews to the rejected URL", async () => {
    const fake = fakeTenant({ versions: [{ relay: ["authFailed"], renewal: [RENEWAL_SUCCESS], keepUri: true }, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(fake.relayUrls()).toEqual([initialUri(1), initialUri(2)]);
    expectPublishedVersion(fake, 2);
    expect(fake.warnings()).toEqual([
      "[Win32] Upload content attempt: attempt=1/3 reason=unchangedUri contentVersionCleanup=deleted",
    ]);
  });

  it("uploads a fresh content version when Azure rejects the renewed URL too", async () => {
    const fake = fakeTenant({ versions: [{ relay: ["authFailed", "authFailed"], renewal: [RENEWAL_SUCCESS] }, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(fake.renewCalls()).toEqual([`${fileEndpoint(1)}/renewUpload`]);
    expect(fake.relayUrls()).toEqual([initialUri(1), renewedUri(1), initialUri(2)]);
    expectPublishedVersion(fake, 2);
    expect(fake.warnings()).toEqual([
      "[Win32] Upload content attempt: attempt=1/3 reason=renewedUrlRejected contentVersionCleanup=deleted",
    ]);
  });

  it("fails after 3 content attempts, names each attempt, and removes the app once", async () => {
    const fake = fakeTenant({
      versions: [
        { relay: ["authFailed"], renewal: [RENEWAL_FAILED] },
        { relay: ["authFailed"], renewal: "refused" },
        { relay: ["authFailed"], renewal: [RENEWAL_PENDING, RENEWAL_FAILED] },
      ],
    });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({
      name: "Win32ContentAttemptsExhaustedError",
      attempts: [RENEWAL_FAILED, "renewalRefused", RENEWAL_FAILED],
    });
    expect((error as Error).message).toBe(
      "Win32 content upload failed: Azure Storage rejected the upload URL (403 AuthenticationFailed) in 3 of 3 content attempts. " +
        "Attempts: 1=azureStorageUriRenewalFailed, 2=renewalRefused, 3=azureStorageUriRenewalFailed " +
        "(same-URL retries 1 of 1, one renewUpload per attempt)."
    );
    expect((error as { status?: unknown }).status).toBeUndefined();
    expect(getIncompleteWin32AppId(error)).toBe("app-id");
    expect(fake.postsTo("/deviceAppManagement/mobileApps")).toBe(1);
    expect(fake.postsTo(CONTENT_ENDPOINT)).toBe(3);
    expect(fake.renewCalls()).toHaveLength(3);
    expect(fake.deletes()).toEqual([`${CONTENT_ENDPOINT}/content-1`, `${CONTENT_ENDPOINT}/content-2`, APP_ENDPOINT]);
    expect(fake.client.patch).not.toHaveBeenCalled();
    expect(fake.warnings()).toEqual([
      "[Win32] Upload content attempt: attempt=1/3 reason=azureStorageUriRenewalFailed contentVersionCleanup=deleted",
      "[Win32] Upload content attempt: attempt=2/3 reason=renewalRefused contentVersionCleanup=deleted",
      "[Win32] Upload content attempt: attempt=3/3 reason=azureStorageUriRenewalFailed contentVersionCleanup=skipped",
    ]);
  });

  it("continues when the abandoned content version cannot be deleted", async () => {
    const fake = fakeTenant({
      versions: [{ relay: ["authFailed"], renewal: "refused" }, {}],
      deleteVersionError: Object.assign(new Error("[400] Bad request"), { status: 400 }),
    });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expectPublishedVersion(fake, 2);
    expect(fake.warnings()).toEqual([
      "[Win32] Upload content attempt: attempt=1/3 reason=renewalRefused contentVersionCleanup=failed",
    ]);
  });

  it.each([
    ["a cancelled run during renewUpload", { relay: ["authFailed"], renewal: new RunCancelledError() }, "Cancelled by user"],
    ["another Graph error of renewUpload", { relay: ["authFailed"], renewal: Object.assign(new Error("[403] Forbidden"), { status: 403 }) }, "[403] Forbidden"],
    ["a generic relay failure", { relay: ["failed"] }, "Azure Storage upload failed."],
  ] as Array<[string, VersionScript, string]>)("does not start a new content attempt after %s", async (_case, version, message) => {
    const fake = fakeTenant({ versions: [version, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect((error as Error).message).toBe(message);
    expect(fake.postsTo(CONTENT_ENDPOINT)).toBe(1);
    expect(fake.deletes()).toEqual([APP_ENDPOINT]);
    expect(fake.warnings().filter((line) => String(line).includes("content attempt"))).toEqual([]);
  });

  function packageFile() {
    return {
      encryptedContent: new Blob(["encrypted-content"]),
      encryptedContentName: "IntunePackage.intunewin",
      setupFile: "Install-WinGetPackage.ps1",
      unencryptedContentSize: 42,
      encryptionInfo: {
        encryptionKey: "key",
        macKey: "mac-key",
        initializationVector: "iv",
        mac: "mac",
        profileIdentifier: "ProfileVersion1",
        fileDigest: "digest",
        fileDigestAlgorithm: "SHA256",
      },
    };
  }

  function commitClient(commitError: Error, stateAfterCommitError: string | Error) {
    const postNoRetry = vi
      .fn()
      .mockResolvedValueOnce({ id: "app-id" })
      .mockResolvedValueOnce({ id: "content-id" })
      .mockResolvedValueOnce({ id: "file-id" });
    const postAction = vi.fn().mockRejectedValueOnce(commitError);
    const get = vi
      .fn()
      .mockResolvedValueOnce({ uploadState: "azureStorageUriRequestSuccess", azureStorageUri: "https://upload.example/package" });
    if (stateAfterCommitError instanceof Error) get.mockRejectedValueOnce(stateAfterCommitError);
    else get.mockResolvedValueOnce({ uploadState: stateAfterCommitError });
    get.mockResolvedValueOnce({ uploadState: "commitFileSuccess" });
    const patch = vi.fn().mockResolvedValue({});
    const deleteApp = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 201 })));
    return { postNoRetry, postAction, get, patch, delete: deleteApp };
  }

  it.each(["commitFilePending", "commitFileSuccess"])(
    "treats a failed commit as done when the file state is %s (lost response of an earlier attempt)",
    async (state) => {
      const alreadyCommitted = Object.assign(new Error("[400] The file is already committed."), { status: 400 });
      const client = commitClient(alreadyCommitted, state);

      const app = await createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected");

      expect(app.id).toBe("app-id");
      expect(client.postAction).toHaveBeenCalledTimes(1);
      expect(client.patch).toHaveBeenCalledWith(
        "/deviceAppManagement/mobileApps/app-id",
        expect.objectContaining({ committedContentVersion: "content-id" }),
        "beta"
      );
      expect(client.delete).not.toHaveBeenCalled();
    }
  );

  it("fails the commit when the file state does not show an accepted commit", async () => {
    const commitError = Object.assign(new Error("[500] Internal error"), { status: 500 });
    const client = commitClient(commitError, "azureStorageUriRequestSuccess");

    await expect(
      createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected")
    ).rejects.toThrow("[500] Internal error");
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).toHaveBeenCalledWith("/deviceAppManagement/mobileApps/app-id", "beta");
  });

  it("fails the commit with the commit error when the file state cannot be read", async () => {
    const commitError = Object.assign(new Error("[502] Bad gateway"), { status: 502 });
    const client = commitClient(commitError, new Error("read failed"));

    await expect(
      createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected")
    ).rejects.toThrow("[502] Bad gateway");
    expect(client.patch).not.toHaveBeenCalled();
  });

  it("says that the incomplete app is still in the tenant when it cannot be removed", async () => {
    const failure = Object.assign(new Error("[503] content version unavailable"), { status: 503 });
    const postNoRetry = vi.fn().mockResolvedValueOnce({ id: "app-id" }).mockRejectedValueOnce(failure);
    const deleteApp = vi.fn().mockRejectedValue(new Error("delete failed"));
    const client = { postNoRetry, postAction: vi.fn(), delete: deleteApp };

    const error = await createWin32AppFromPackage(
      client as never,
      SEVEN_ZIP_WIN32_APP,
      packageFile(),
      "detected"
    ).then(
      () => { throw new Error("The create did not fail."); },
      (caught: unknown) => caught as Error & { status?: number }
    );

    expect(error.message).toContain("[503] content version unavailable");
    expect(error.message).toContain(`The incomplete app "${SEVEN_ZIP_WIN32_APP.displayName}" could not be removed`);
    expect(error.status).toBe(503);
    expect(getIncompleteWin32AppId(error)).toBe("app-id");
    expect(deleteApp).toHaveBeenCalledWith("/deviceAppManagement/mobileApps/app-id", "beta");
  });

  it("keeps a cancelled create a cancelled run when the incomplete app cannot be removed", async () => {
    const cancelled = new RunCancelledError();
    const postNoRetry = vi.fn().mockResolvedValueOnce({ id: "app-id" }).mockRejectedValueOnce(cancelled);
    const client = { postNoRetry, postAction: vi.fn(), delete: vi.fn().mockRejectedValue(new RunCancelledError()) };

    const error = await createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected").then(
      () => { throw new Error("The create did not fail."); },
      (caught: unknown) => caught
    );

    expect(isRunCancelledError(error)).toBe(true);
    expect(getIncompleteWin32AppId(error)).toBe("app-id");
  });

  it("reports the app ID after a cleanup that succeeded, because a DELETE 404 is reported as success", async () => {
    const failure = new Error("content version unavailable");
    const postNoRetry = vi.fn().mockResolvedValueOnce({ id: "app-id" }).mockRejectedValueOnce(failure);
    const client = { postNoRetry, postAction: vi.fn(), delete: vi.fn().mockResolvedValue(undefined) };

    const error = await createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected").then(
      () => { throw new Error("The create did not fail."); },
      (caught: unknown) => caught
    );

    expect(error).toBe(failure);
    expect(getIncompleteWin32AppId(error)).toBe("app-id");
  });

  it("removes the uncommitted app when content publishing fails", async () => {
    const postNoRetry = vi
      .fn()
      .mockResolvedValueOnce({ id: "app-id" })
      .mockRejectedValueOnce(new Error("content version unavailable"));
    const postAction = vi.fn();
    const deleteApp = vi.fn().mockResolvedValue(undefined);
    const client = { postNoRetry, postAction, delete: deleteApp };

    await expect(createWin32AppFromPackage(
      client as never,
      SEVEN_ZIP_WIN32_APP,
      {
        encryptedContent: new Blob(["encrypted-content"]),
        encryptedContentName: "IntunePackage.intunewin",
        setupFile: "Install-WinGetPackage.ps1",
        unencryptedContentSize: 42,
        encryptionInfo: {
          encryptionKey: "key",
          macKey: "mac-key",
          initializationVector: "iv",
          mac: "mac",
          profileIdentifier: "ProfileVersion1",
          fileDigest: "digest",
          fileDigestAlgorithm: "SHA256",
        },
      },
      "Write-Output 'detected'"
    )).rejects.toThrow("content version unavailable");

    expect(deleteApp).toHaveBeenCalledWith("/deviceAppManagement/mobileApps/app-id", "beta");
  });
});

describe("getWin32LobApps", () => {
  const WIN32 = "#microsoft.graph.win32LobApp";
  const tenantApps = [
    { "@odata.type": WIN32, id: "win32-1", displayName: "7-Zip - [IHD]" },
    { "@odata.type": "#microsoft.graph.winGetApp", id: "winget-1", displayName: "7-Zip - [IHD]" },
    { "@odata.type": WIN32, id: "win32-2", displayName: "Google Chrome - [IHD]" },
    { id: "untyped-1", displayName: "Mozilla Firefox - [IHD]" },
    { "@odata.type": "#microsoft.graph.win32CatalogApp", id: "catalog-1", displayName: "Visual Studio Code - [IHD]" },
  ];

  /** A client whose isof() list shows no app, as the live tenant did, and whose plain list shows every app. */
  function staleIsofClient() {
    const getCollection = vi.fn(async (url: string) => (url.includes("isof(") ? [] : tenantApps));
    return { client: { getCollection } as unknown as GraphClient, getCollection };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns the Win32 apps of the plain list and sends no isof() filter", async () => {
    const { client, getCollection } = staleIsofClient();

    const apps = await getWin32LobApps(client);

    expect(apps.map((app) => app.id)).toEqual(["win32-1", "win32-2"]);
    for (const [url] of getCollection.mock.calls) expect(url).not.toContain("isof(");
  });

  it("drops apps of other types and apps without @odata.type", async () => {
    // Every list answer holds every type: the type filter must be in the client.
    const client = { getCollection: vi.fn(async () => tenantApps) } as unknown as GraphClient;

    const apps = await getWin32LobApps(client);

    expect(apps.map((app) => app.id)).toEqual(["win32-1", "win32-2"]);
  });

  it("getWin32LobApps reports how many apps were listed and how many are Win32 apps", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { client } = staleIsofClient();

    await getWin32LobApps(client);

    expect(log.mock.calls).toEqual([["[Win32] App list: 5 apps listed, 2 Win32 apps."]]);
  });
});
