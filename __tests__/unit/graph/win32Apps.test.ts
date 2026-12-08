import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetAccessToken } = vi.hoisted(() => ({
  mockGetAccessToken: vi.fn(),
}));

vi.mock("@/lib/auth/authUtils", () => ({
  getAccessToken: mockGetAccessToken,
}));

import {
  createWin32AppFromPackage,
  getIncompleteWin32AppId,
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
  const FILE_ENDPOINT =
    "/deviceAppManagement/mobileApps/app-id/microsoft.graph.win32LobApp/contentVersions/content-id/files/file-id";
  const INITIAL_URI = "https://fakeacct01.blob.core.windows.net/c/initial?sig=FAKESIG";
  const renewedUri = (renewal: number) => `https://fakeacct01.blob.core.windows.net/c/renewed-${renewal}?sig=FAKESIG`;

  /**
   * A fake Intune content file behind client.get and client.postAction. Each renewUpload POST takes the next
   * entry of renewalOutcomes: the states that the next reads give, the last one repeated. A read in
   * azureStorageUriRenewalSuccess gives a new URI unless keepUri is set. The relay answers in relayResults
   * order, then "ok".
   */
  function fakeContentFile({
    initialState = "azureStorageUriRequestSuccess",
    renewalOutcomes = [] as string[][],
    relayResults = [] as Array<"ok" | "authFailed">,
    keepUri = false,
  } = {}) {
    let reads = [initialState];
    let uri = INITIAL_URI;
    let renewals = 0;
    const read = () => {
      const uploadState = reads.length > 1 ? reads.shift()! : reads[0];
      if (uploadState === RENEWAL_SUCCESS && !keepUri) uri = renewedUri(renewals);
      return { id: "file-id", uploadState, azureStorageUri: uri };
    };
    const client = {
      postNoRetry: vi
        .fn()
        .mockResolvedValueOnce({ id: "app-id" })
        .mockResolvedValueOnce({ id: "content-id" })
        .mockResolvedValueOnce({ id: "file-id" }),
      get: vi.fn(async () => read()),
      postAction: vi.fn(async (endpoint: string) => {
        if (endpoint === `${FILE_ENDPOINT}/renewUpload`) {
          const outcome = renewalOutcomes[renewals];
          if (!outcome) throw new Error("No renewal outcome left in the fake content file.");
          renewals += 1;
          reads = [...outcome];
        } else if (endpoint === `${FILE_ENDPOINT}/commit`) {
          reads = ["commitFileSuccess"];
        }
        return {};
      }),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const relay = vi.fn(async () =>
      relayResults.shift() === "authFailed"
        ? Response.json(
            {
              error: "Azure Storage rejected the upload signature.",
              code: "azureStorageAuthorizationFailed",
              operation: "block upload",
              azureStatus: 403,
              azureErrorCode: "AuthenticationFailed",
              sameUrlRetries: 1,
            },
            { status: 502 }
          )
        : new Response(null, { status: 204 })
    );
    vi.stubGlobal("fetch", relay);
    const renewCalls = () =>
      client.postAction.mock.calls.filter(([endpoint]) => endpoint === `${FILE_ENDPOINT}/renewUpload`).length;
    const relayUrls = () =>
      relay.mock.calls.map((call) => ((call as unknown[])[1] as RequestInit & { headers: Record<string, string> }).headers["x-intune-upload-url"]);
    return { client, relay, renewCalls, relayUrls };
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

  it.each([
    "azureStorageUriRequestFailed",
    "azureStorageUriRequestTimedOut",
    "azureStorageUriRenewalFailed",
    "azureStorageUriRenewalTimedOut",
    "commitFileTimedOut",
  ])("fails at once with the typed upload state error on %s", async (state) => {
    const { client } = fakeContentFile({ initialState: state });

    const { error } = await createOnFakeTimers(client);

    expect(error).toMatchObject({ name: "Win32UploadStateError", uploadState: state });
    expect((error as Error).message).toBe(`Intune reported Win32 content upload state ${state}.`);
    expect(client.get).toHaveBeenCalledTimes(1);
  });

  it("renews an expired Azure upload URL before committing content", async () => {
    const fake = fakeContentFile({ renewalOutcomes: [[RENEWAL_PENDING, RENEWAL_SUCCESS]], relayResults: ["authFailed"] });

    const { app, error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(app?.id).toBe("app-id");
    expect(fake.renewCalls()).toBe(1);
    expect(fake.relayUrls()).toEqual([INITIAL_URI, renewedUri(1)]);
    expect(fake.relay).toHaveBeenLastCalledWith(
      "/api/win32-upload",
      expect.objectContaining({
        headers: {
          Authorization: "Bearer graph-access-token",
          "Content-Type": "application/octet-stream",
          "x-intune-content-file-endpoint": FILE_ENDPOINT,
          "x-intune-upload-url": renewedUri(1),
        },
      })
    );
  });

  it("retries renewUpload after azureStorageUriRenewalFailed and sends the package on the renewed URL", async () => {
    const fake = fakeContentFile({
      renewalOutcomes: [[RENEWAL_PENDING, RENEWAL_FAILED], [RENEWAL_PENDING, RENEWAL_SUCCESS]],
      relayResults: ["authFailed"],
    });

    const { app, error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(app?.id).toBe("app-id");
    expect(fake.renewCalls()).toBe(2);
    expect(fake.relayUrls()).toEqual([INITIAL_URI, renewedUri(2)]);
  });

  it("ignores a stale azureStorageUriRenewalFailed read after the second renewUpload", async () => {
    const fake = fakeContentFile({
      renewalOutcomes: [[RENEWAL_FAILED], [RENEWAL_FAILED, RENEWAL_PENDING, RENEWAL_SUCCESS]],
      relayResults: ["authFailed"],
    });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(fake.renewCalls()).toBe(2);
    expect(fake.relayUrls()).toEqual([INITIAL_URI, renewedUri(2)]);
  });

  it("counts a renewed URI equal to the rejected URI as a failed attempt", async () => {
    const fake = fakeContentFile({
      renewalOutcomes: [[RENEWAL_SUCCESS], [RENEWAL_SUCCESS], [RENEWAL_SUCCESS]],
      relayResults: ["authFailed"],
      keepUri: true,
    });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({ name: "Win32UploadRenewalError", renewalAttempts: 3 });
    expect(fake.renewCalls()).toBe(3);
    expect(fake.relayUrls()).toEqual([INITIAL_URI]);
  });

  it("fails after 3 renewal attempts and names the state and counts", async () => {
    const fake = fakeContentFile({
      renewalOutcomes: [[RENEWAL_FAILED], [RENEWAL_FAILED], [RENEWAL_FAILED]],
      relayResults: ["authFailed"],
    });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({
      name: "Win32UploadRenewalError",
      uploadState: RENEWAL_FAILED,
      renewalAttempts: 3,
      incompleteAppId: "app-id",
    });
    expect((error as Error).message).toBe(
      "Win32 content upload failed: Azure Storage rejected the upload URL (403 AuthenticationFailed) and Intune did not renew it. " +
        "Last upload state 'azureStorageUriRenewalFailed' after 3 of 3 renewal attempts (same-URL retries 1 of 1, renewal cycle 1 of 2)."
    );
    expect(fake.renewCalls()).toBe(3);
    expect(vi.mocked(console.warn).mock.calls.map(([line]) => line)).toEqual([
      "[Win32] Upload renewal: attempt=1/3 state=azureStorageUriRenewalFailed stateChanged=true",
      "[Win32] Upload renewal: attempt=2/3 state=azureStorageUriRenewalFailed stateChanged=false",
      "[Win32] Upload renewal: attempt=3/3 state=azureStorageUriRenewalFailed stateChanged=false",
    ]);
    expect(fake.relayUrls()).toEqual([INITIAL_URI]);
    expect(fake.client.delete).toHaveBeenCalledWith("/deviceAppManagement/mobileApps/app-id", "beta");
  });

  it("does not retry azureStorageUriRenewalTimedOut", async () => {
    const fake = fakeContentFile({
      renewalOutcomes: [["azureStorageUriRenewalTimedOut"], [RENEWAL_SUCCESS]],
      relayResults: ["authFailed"],
    });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({ name: "Win32UploadStateError", uploadState: "azureStorageUriRenewalTimedOut" });
    expect(fake.renewCalls()).toBe(1);
  });

  it("stops after 2 renewal cycles when Azure still rejects the renewed URL", async () => {
    const fake = fakeContentFile({
      renewalOutcomes: [[RENEWAL_SUCCESS], [RENEWAL_SUCCESS]],
      relayResults: ["authFailed", "authFailed", "authFailed"],
    });

    const { error } = await createOnFakeTimers(fake.client);

    expect((error as Error).message).toBe(
      "Win32 content upload failed: Azure Storage rejected the upload URL (403 AuthenticationFailed) during block upload " +
        "after 2 of 2 renewal cycles (same-URL retries 1 of 1)."
    );
    expect(fake.renewCalls()).toBe(2);
    expect(fake.relayUrls()).toEqual([INITIAL_URI, renewedUri(1), renewedUri(2)]);
  });

  it("does not renew the upload URL for a generic relay failure", async () => {
    const postNoRetry = vi
      .fn()
      .mockResolvedValueOnce({ id: "app-id" })
      .mockResolvedValueOnce({ id: "content-id" })
      .mockResolvedValueOnce({ id: "file-id" });
    const postAction = vi.fn().mockResolvedValue({});
    const get = vi.fn().mockResolvedValueOnce({
      uploadState: "azureStorageUriRequestSuccess",
      azureStorageUri: "https://upload.example/package",
    });
    const deleteApp = vi.fn().mockResolvedValue(undefined);
    const client = { postNoRetry, postAction, get, delete: deleteApp };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(
      JSON.stringify({ error: "Azure Storage upload failed." }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    )));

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
      "detected"
    )).rejects.toThrow("Azure Storage upload failed.");

    expect(postAction).not.toHaveBeenCalledWith(
      expect.stringContaining("/renewUpload"),
      expect.anything(),
      expect.anything()
    );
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
