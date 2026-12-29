import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetAccessToken = vi.fn();

import type { GraphClient } from "@/lib/graph/client";
import {
  createWin32AppFromPackage,
  getIncompleteWin32AppId,
  getWin32LobApps,
  isLegacyOwnedWin32App,
  isOwnedWin32App,
  WIN32_LOB_APP_TYPE,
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
    const post = vi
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
    const client = { post, postAction, get, patch, delete: deleteApp, getAccessToken: mockGetAccessToken };
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const { app, attempts } = await createWin32AppFromPackage(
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
    expect(attempts).toBe(1);
    expect(post).toHaveBeenCalledWith(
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
    const appPayload = post.mock.calls[0]?.[1] as { rules: Array<{ scriptContent: string }> };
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
    expect(post).toHaveBeenNthCalledWith(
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
  const APPS_ENDPOINT = "/deviceAppManagement/mobileApps";
  const appEndpoint = (app: number) => `${APPS_ENDPOINT}/app-${app}`;
  const contentEndpoint = (app: number) => `${appEndpoint(app)}/microsoft.graph.win32LobApp/contentVersions`;
  const fileEndpoint = (app: number) => `${contentEndpoint(app)}/content-1/files/file-id`;
  const initialUri = (app: number) => `https://fakeacct01.blob.core.windows.net/c/app-${app}?sig=FAKESIG`;
  const renewedUri = (app: number) => `https://fakeacct01.blob.core.windows.net/c/app-${app}-renewed?sig=FAKESIG`;
  /** The message that GraphClient gives for the 400 that Intune returned in run 48127398997. */
  const RENEWAL_REFUSED_MESSAGE =
    '[400] {\r\n  "_version": 3,\r\n  "Message": "SAS renewal can not be started until status for SAS request or prior a renewal ' +
    "has transitioned to 'Success'. - Operation ID (for customer support): 00000000-0000-0000-0000-000000000000 - " +
    'Activity ID: 11111111-1111-1111-1111-111111111111"\r\n}';
  /** The 400 that Intune returned in run 48138769281 for a second content version of an uncommitted app. */
  const CONTENT_NOT_COMMITTED_MESSAGE =
    '[400] {\r\n  "_version": 3,\r\n  "Message": "The mobile app content cannot be updated before the first content version ' +
    "is committed. - Operation ID (for customer support): 00000000-0000-0000-0000-000000000000 - " +
    'Activity ID: 11111111-1111-1111-1111-111111111111"\r\n}';

  /** What one app of the fake tenant does. */
  interface AppScript {
    /** Relay answers for this app's content file, in order, then "ok". */
    relay?: Array<"ok" | "authFailed" | "failed">;
    /** States that the reads give after renewUpload (the last one repeats), or the Graph error of renewUpload. */
    renewal?: string[] | "refused" | Error;
    /** A read in azureStorageUriRenewalSuccess gives the rejected URI again. */
    keepUri?: boolean;
    /** State that the file ends in after the commit. The default is commitFileSuccess. */
    commitState?: string;
    /** The commit request fails with this error, although Intune took the commit. */
    commitError?: Error;
    /** POST contentVersions answers the 400 that says that the first content version is not committed. */
    contentNotCommitted?: boolean;
    /** A read of the app by ID fails with this error before the app is deleted. */
    readError?: Error;
    /** The app DELETE fails with this error. */
    deleteError?: Error;
    /** A read of the app by ID fails with this error after the app is deleted. */
    readErrorAfterDelete?: Error;
    /** Reads by ID that still give the app after its DELETE. */
    visibleAfterDelete?: number;
    /** Reads of the app list that still list the app after its DELETE. */
    listedAfterDelete?: number;
  }

  /**
   * A fake Intune tenant behind the Graph client and the relay. Each app POST makes app-1, app-2, and so on,
   * and each app follows its entry in `apps`. Every request is recorded with the fake time it was sent at.
   */
  function fakeTenant({
    initialState = "azureStorageUriRequestSuccess",
    apps = [{}] as AppScript[],
    cancelWaits = false,
  } = {}) {
    const requests: Array<{ request: string; at: number }> = [];
    const record = (method: string, endpoint: string) => requests.push({ request: `${method} ${endpoint}`, at: Date.now() });
    const appBodies: unknown[] = [];
    const tenantApps: Array<{ deleted: boolean; reads: number; lists: number }> = [];
    const files = new Map<number, { reads: string[]; uri: string; relay: Array<"ok" | "authFailed" | "failed"> }>();
    const appOf = (endpoint: string) => Number(/mobileApps\/app-(\d+)/.exec(endpoint)?.[1]);
    const script = (app: number) => apps[app - 1] ?? {};
    const client = {
      getAccessToken: mockGetAccessToken,
      post: vi.fn(async (endpoint: string, body: unknown) => {
        record("POST", endpoint);
        if (endpoint === APPS_ENDPOINT) {
          appBodies.push(body);
          tenantApps.push({ deleted: false, reads: 0, lists: 0 });
          return { id: `app-${tenantApps.length}` };
        }
        const app = appOf(endpoint);
        if (endpoint === contentEndpoint(app)) {
          if (script(app).contentNotCommitted) {
            throw Object.assign(new Error(CONTENT_NOT_COMMITTED_MESSAGE), { status: 400 });
          }
          return { id: "content-1" };
        }
        files.set(app, { reads: [initialState], uri: initialUri(app), relay: [...(script(app).relay ?? [])] });
        return { id: "file-id" };
      }),
      get: vi.fn(async (endpoint: string) => {
        record("GET", endpoint);
        const app = appOf(endpoint);
        if (endpoint === appEndpoint(app)) {
          const state = tenantApps[app - 1];
          if (!state.deleted) {
            if (script(app).readError) throw script(app).readError;
            return { id: `app-${app}` };
          }
          if (script(app).readErrorAfterDelete) throw script(app).readErrorAfterDelete;
          if (state.reads < (script(app).visibleAfterDelete ?? 0)) {
            state.reads += 1;
            return { id: `app-${app}` };
          }
          throw Object.assign(new Error(`[404] ${endpoint} was not found.`), { status: 404 });
        }
        const file = files.get(app)!;
        const uploadState = file.reads.length > 1 ? file.reads.shift()! : file.reads[0];
        if (uploadState === RENEWAL_SUCCESS && !script(app).keepUri) file.uri = renewedUri(app);
        return { id: "file-id", uploadState, azureStorageUri: file.uri };
      }),
      getCollection: vi.fn(async (endpoint: string) => {
        record("GET", endpoint);
        return tenantApps.flatMap((state, index) => {
          if (state.deleted) {
            if (state.lists >= (script(index + 1).listedAfterDelete ?? 0)) return [];
            state.lists += 1;
          }
          return [{ "@odata.type": WIN32_LOB_APP_TYPE, id: `app-${index + 1}`, displayName: SEVEN_ZIP_WIN32_APP.displayName }];
        });
      }),
      postAction: vi.fn(async (endpoint: string) => {
        record("POST", endpoint);
        const app = appOf(endpoint);
        const file = files.get(app)!;
        if (endpoint === `${fileEndpoint(app)}/renewUpload`) {
          const renewal = script(app).renewal;
          if (renewal === undefined) throw new Error(`No renewal outcome for app-${app}.`);
          if (renewal === "refused") throw Object.assign(new Error(RENEWAL_REFUSED_MESSAGE), { status: 400 });
          if (renewal instanceof Error) throw renewal;
          file.reads = [...renewal];
        } else if (endpoint === `${fileEndpoint(app)}/commit`) {
          file.reads = [script(app).commitState ?? "commitFileSuccess"];
          if (script(app).commitError) throw script(app).commitError;
        }
        return {};
      }),
      // The wait of the run controls: "cancelled" when the user cancelled the run.
      wait: vi.fn(async (milliseconds: number) => {
        if (cancelWaits) return "cancelled";
        await new Promise((resolve) => setTimeout(resolve, milliseconds));
        return "completed";
      }),
      patch: vi.fn(async (endpoint: string) => {
        record("PATCH", endpoint);
        return {};
      }),
      delete: vi.fn(async (endpoint: string) => {
        record("DELETE", endpoint);
        const app = appOf(endpoint);
        if (script(app).deleteError) throw script(app).deleteError;
        if (endpoint === appEndpoint(app)) tenantApps[app - 1].deleted = true;
      }),
    };
    const relay = vi.fn(async (_url: string, request: RequestInit & { headers: Record<string, string> }) => {
      const answer = files.get(appOf(request.headers["x-intune-content-file-endpoint"]))!.relay.shift();
      if (answer === "authFailed") {
        return Response.json(
          {
            error: "Azure Storage rejected the upload signature.",
            code: "azureStorageAuthorizationFailed",
            operation: "block upload",
            azureStatus: 403,
            azureErrorCode: "AuthenticationFailed",
            sameUrlRetries: 5,
          },
          { status: 502 }
        );
      }
      if (answer === "failed") return Response.json({ error: "Azure Storage upload failed." }, { status: 502 });
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", relay);
    const sent = () => requests.map(({ request }) => request);
    const count = (request: string) => sent().filter((line) => line === request).length;
    const renewCalls = () => sent().filter((line) => line.endsWith("/renewUpload"));
    const relayUrls = () => relay.mock.calls.map(([, request]) => request.headers["x-intune-upload-url"]);
    const deletes = () => sent().filter((line) => line.startsWith("DELETE "));
    const warnings = () => vi.mocked(console.warn).mock.calls.map(([line]) => line);
    return { client, relay, requests, sent, count, appBodies, renewCalls, relayUrls, deletes, warnings };
  }

  type FakeTenant = ReturnType<typeof fakeTenant>;

  /** Runs the create on fake timers and gives its settled result. */
  async function createOnFakeTimers(client: unknown) {
    vi.useFakeTimers();
    const settled = createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected").then(
      (result) => ({ result, error: undefined as unknown }),
      (error: unknown) => ({ result: undefined, error })
    );
    await vi.runAllTimersAsync();
    return settled;
  }

  /** Expects that app `app` got one content version, was committed, and published that version. */
  function expectPublishedApp(fake: FakeTenant, app: number) {
    expect(fake.count(`POST ${contentEndpoint(app)}`)).toBe(1);
    expect(fake.count(`POST ${fileEndpoint(app)}/commit`)).toBe(1);
    expect(fake.client.patch).toHaveBeenCalledTimes(1);
    expect(fake.client.patch).toHaveBeenCalledWith(
      appEndpoint(app),
      expect.objectContaining({ committedContentVersion: "content-1" }),
      "beta"
    );
  }

  const appAttemptLine = (attempt: number, reason: string, cleanup = "deleted") =>
    `[Win32] App attempt: attempt=${attempt}/3 reason=${reason} appCleanup=${cleanup}`;

  it.each([
    "azureStorageUriRequestFailed",
    "azureStorageUriRequestTimedOut",
    "azureStorageUriRenewalFailed",
    "azureStorageUriRenewalTimedOut",
  ])("fails at once with the typed upload state error on %s", async (state) => {
    const fake = fakeTenant({ initialState: state });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({ name: "Win32UploadStateError", uploadState: state });
    expect((error as Error).message).toBe(`Intune reported Win32 content upload state ${state}.`);
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
    expect(fake.count(`GET ${fileEndpoint(1)}`)).toBe(1);
    expect(fake.deletes()).toEqual([`DELETE ${appEndpoint(1)}`]);
  });

  it("renews an expired Azure upload URL before committing content", async () => {
    const fake = fakeTenant({ apps: [{ relay: ["authFailed"], renewal: [RENEWAL_PENDING, RENEWAL_SUCCESS] }] });

    const { result, error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(result?.app.id).toBe("app-1");
    expect(result?.attempts).toBe(1);
    expect(fake.renewCalls()).toEqual([`POST ${fileEndpoint(1)}/renewUpload`]);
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
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
    expect(fake.deletes()).toEqual([]);
    expectPublishedApp(fake, 1);
  });

  it.each([
    ["renewalRefused", { relay: ["authFailed"], renewal: "refused" }],
    [RENEWAL_FAILED, { relay: ["authFailed"], renewal: [RENEWAL_PENDING, RENEWAL_FAILED] }],
    ["azureStorageUriRenewalTimedOut", { relay: ["authFailed"], renewal: ["azureStorageUriRenewalTimedOut"] }],
    ["unchangedUri", { relay: ["authFailed"], renewal: [RENEWAL_SUCCESS], keepUri: true }],
    ["renewedUrlRejected", { relay: ["authFailed", "authFailed"], renewal: [RENEWAL_SUCCESS] }],
    ["contentNotCommitted", { contentNotCommitted: true }],
    ["commitFileFailed", { commitState: "commitFileFailed" }],
    ["commitFileTimedOut", { commitState: "commitFileTimedOut" }],
    [
      "commitFileFailed",
      { commitState: "commitFileFailed", commitError: Object.assign(new Error("[503] Service unavailable"), { status: 503 }) },
    ],
  ] as Array<[string, AppScript]>)("creates a new app after the first app fails with %s", async (reason, firstApp) => {
    const fake = fakeTenant({ apps: [firstApp, {}] });

    const { result, error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(result?.app.id).toBe("app-2");
    expect(result?.attempts).toBe(2);
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(2);
    expect(fake.appBodies[1]).toEqual(fake.appBodies[0]);
    for (const app of [1, 2]) {
      expect(fake.count(`POST ${contentEndpoint(app)}`)).toBe(1);
      expect(fake.count(`POST ${fileEndpoint(app)}/renewUpload`)).toBeLessThanOrEqual(1);
    }
    expect(fake.deletes()).toEqual([`DELETE ${appEndpoint(1)}`]);
    expectPublishedApp(fake, 2);
    const commitLine = `[Win32] Commit request failed, but the file upload state is ${reason} - treating the commit as accepted`;
    expect(fake.warnings()).toEqual([...(firstApp.commitError ? [commitLine] : []), appAttemptLine(1, reason)]);
  });

  it("fails with the attempt list and no HTTP status after 3 rejected commits", async () => {
    const rejected: AppScript = { commitState: "commitFileFailed" };
    const fake = fakeTenant({ apps: [rejected, rejected, rejected] });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({
      name: "Win32AppAttemptsExhaustedError",
      attempts: ["commitFileFailed", "commitFileFailed", "commitFileFailed"],
    });
    expect((error as Error).message).toContain(
      "3 of 3 app attempts. Attempts: 1=commitFileFailed, 2=commitFileFailed, 3=commitFileFailed"
    );
    expect((error as { status?: unknown }).status).toBeUndefined();
    expect(fake.client.patch).not.toHaveBeenCalled();
    expect(fake.deletes()).toEqual([1, 2, 3].map((app) => `DELETE ${appEndpoint(app)}`));
  });

  /** Three apps whose uploads all fail. */
  const THREE_FAILED_APPS: AppScript[] = [
    { relay: ["authFailed"], renewal: [RENEWAL_FAILED] },
    { relay: ["authFailed"], renewal: "refused" },
    { relay: ["authFailed"], renewal: [RENEWAL_PENDING, RENEWAL_FAILED] },
  ];

  it("fails after 3 app attempts, names each attempt, and deletes every app", async () => {
    const fake = fakeTenant({ apps: THREE_FAILED_APPS });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({
      name: "Win32AppAttemptsExhaustedError",
      attempts: [RENEWAL_FAILED, "renewalRefused", RENEWAL_FAILED],
    });
    expect((error as Error).message).toBe(
      "Win32 content upload failed in 3 of 3 app attempts. " +
        "Attempts: 1=azureStorageUriRenewalFailed, 2=renewalRefused, 3=azureStorageUriRenewalFailed " +
        "(same-URL retries 5 per request, one renewUpload per attempt)."
    );
    expect((error as { status?: unknown }).status).toBeUndefined();
    expect((error as { code?: unknown }).code).toBeUndefined();
    expect(getIncompleteWin32AppId(error)).toBe("app-3");
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(3);
    expect(fake.renewCalls()).toHaveLength(3);
    expect(fake.deletes()).toEqual([1, 2, 3].map((app) => `DELETE ${appEndpoint(app)}`));
    expect(fake.client.patch).not.toHaveBeenCalled();
    expect(fake.warnings()).toEqual([
      appAttemptLine(1, RENEWAL_FAILED),
      appAttemptLine(2, "renewalRefused"),
      appAttemptLine(3, RENEWAL_FAILED),
    ]);
  });

  it("never sends DELETE for a content version", async () => {
    const fake = fakeTenant({ apps: THREE_FAILED_APPS });

    await createOnFakeTimers(fake.client);

    expect(fake.deletes().filter((line) => line.includes("/contentVersions"))).toEqual([]);
    expect(fake.deletes()).toHaveLength(3);
  });

  it("waits until the deleted app is gone from GET and from the app list before the next POST", async () => {
    const fake = fakeTenant({
      apps: [{ relay: ["authFailed"], renewal: "refused", visibleAfterDelete: 1, listedAfterDelete: 1 }, {}],
    });

    const { result, error } = await createOnFakeTimers(fake.client);

    expect(error).toBeUndefined();
    expect(result?.app.id).toBe("app-2");
    const deleteIndex = fake.sent().indexOf(`DELETE ${appEndpoint(1)}`);
    const secondPostIndex = fake.sent().lastIndexOf(`POST ${APPS_ENDPOINT}`);
    const wait = fake.requests.slice(deleteIndex, secondPostIndex + 1);
    const listRequest = expect.stringMatching(/^GET \/deviceAppManagement\/mobileApps\?/);
    expect(wait.map(({ request }) => request)).toEqual([
      `DELETE ${appEndpoint(1)}`,
      `GET ${appEndpoint(1)}`,
      `GET ${appEndpoint(1)}`,
      listRequest,
      `GET ${appEndpoint(1)}`,
      listRequest,
      `POST ${APPS_ENDPOINT}`,
    ]);
    const deletedAt = wait[0].at;
    expect(wait.map(({ at }) => at - deletedAt)).toEqual([0, 2000, 6000, 6000, 14000, 14000, 14000]);
  });

  it.each([
    ["by ID", { visibleAfterDelete: 99 }],
    ["in the app list", { listedAfterDelete: 99 }],
  ] as Array<[string, AppScript]>)("fails without a new app when the deleted app stays in the tenant %s", async (_case, lag) => {
    const fake = fakeTenant({ apps: [{ relay: ["authFailed"], renewal: "refused", ...lag }, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({ name: "Win32AppRemovalError", attempts: ["renewalRefused"] });
    expect((error as Error).message).toBe(
      "Win32 content upload failed in app attempt 1 of 3 (renewalRefused). The deleted app app-1 was still in the " +
        "tenant after 60 s, so no new app was created. Attempts: 1=renewalRefused."
    );
    expect(getIncompleteWin32AppId(error)).toBe("app-1");
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
    // One read before the DELETE, then one read per wait delay.
    expect(fake.count(`GET ${appEndpoint(1)}`)).toBe(6);
    expect(fake.warnings()).toEqual([appAttemptLine(1, "renewalRefused")]);
  });

  it("fails without a new app when the app could not be read before its delete", async () => {
    const readError = Object.assign(new Error("[500] Internal error"), { status: 500 });
    const fake = fakeTenant({ apps: [{ relay: ["authFailed"], renewal: "refused", readError }, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({ name: "Win32AppRemovalError", attempts: ["renewalRefused"] });
    expect((error as Error).message).toBe(
      "Win32 content upload failed in app attempt 1 of 3 (renewalRefused). The app app-1 could not be read before " +
        "its delete, so its removal cannot be proven and no new app was created. Attempts: 1=renewalRefused."
    );
    expect(getIncompleteWin32AppId(error)).toBe("app-1");
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
    expect(fake.deletes()).toEqual([`DELETE ${appEndpoint(1)}`]);
  });

  it("stops without a new app when the run is cancelled during the removal wait", async () => {
    const fake = fakeTenant({ apps: [{ relay: ["authFailed"], renewal: "refused" }, {}], cancelWaits: true });

    const { error } = await createOnFakeTimers(fake.client);

    expect(isRunCancelledError(error)).toBe(true);
    expect(error).toMatchObject({ attempts: ["renewalRefused"] });
    expect(getIncompleteWin32AppId(error)).toBe("app-1");
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
  });

  it("keeps the attempts, the app ID, and the Graph status when a read during the removal wait fails", async () => {
    const readErrorAfterDelete = Object.assign(new Error("[500] Internal error"), { status: 500, code: "InternalServerError" });
    const fake = fakeTenant({ apps: [{ relay: ["authFailed"], renewal: "refused", readErrorAfterDelete }, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect(error).toMatchObject({ message: "[500] Internal error", status: 500, code: "InternalServerError", attempts: ["renewalRefused"] });
    expect(getIncompleteWin32AppId(error)).toBe("app-1");
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
  });

  it("does not create a new app when the app shell cannot be deleted", async () => {
    const deleteError = Object.assign(new Error("[500] Internal error"), { status: 500 });
    const fake = fakeTenant({ apps: [{ relay: ["authFailed"], renewal: "refused", deleteError }, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect((error as Error).message).toContain("could not be removed");
    expect(error).toMatchObject({ attempts: ["renewalRefused"] });
    expect(getIncompleteWin32AppId(error)).toBe("app-1");
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
    expect(fake.warnings()).toEqual([appAttemptLine(1, "renewalRefused", "failed")]);
  });

  it.each([
    ["a cancelled run during renewUpload", { relay: ["authFailed"], renewal: new RunCancelledError() }, "Cancelled by user"],
    ["another Graph error of renewUpload", { relay: ["authFailed"], renewal: Object.assign(new Error("[403] Forbidden"), { status: 403 }) }, "[403] Forbidden"],
    ["a generic relay failure", { relay: ["failed"] }, "Azure Storage upload failed."],
  ] as Array<[string, AppScript, string]>)("does not create a new app after %s", async (_case, firstApp, message) => {
    const fake = fakeTenant({ apps: [firstApp, {}] });

    const { error } = await createOnFakeTimers(fake.client);

    expect((error as Error).message).toBe(message);
    expect(fake.count(`POST ${APPS_ENDPOINT}`)).toBe(1);
    expect(fake.deletes()).toEqual([`DELETE ${appEndpoint(1)}`]);
    expect(fake.warnings().filter((line) => String(line).includes("App attempt"))).toEqual([]);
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
    const post = vi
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
    return { post, postAction, get, patch, delete: deleteApp, getAccessToken: mockGetAccessToken };
  }

  it.each(["commitFilePending", "commitFileSuccess"])(
    "treats a failed commit as done when the file state is %s (lost response of an earlier attempt)",
    async (state) => {
      const alreadyCommitted = Object.assign(new Error("[400] The file is already committed."), { status: 400 });
      const client = commitClient(alreadyCommitted, state);

      const { app } = await createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected");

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
    const post = vi.fn().mockResolvedValueOnce({ id: "app-id" }).mockRejectedValueOnce(failure);
    const deleteApp = vi.fn().mockRejectedValue(new Error("delete failed"));
    const client = { post, postAction: vi.fn(), delete: deleteApp };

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
    const post = vi.fn().mockResolvedValueOnce({ id: "app-id" }).mockRejectedValueOnce(cancelled);
    const client = { post, postAction: vi.fn(), delete: vi.fn().mockRejectedValue(new RunCancelledError()) };

    const error = await createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected").then(
      () => { throw new Error("The create did not fail."); },
      (caught: unknown) => caught
    );

    expect(isRunCancelledError(error)).toBe(true);
    expect(getIncompleteWin32AppId(error)).toBe("app-id");
  });

  it("reports the app ID after a cleanup that succeeded, because a DELETE 404 is reported as success", async () => {
    const failure = new Error("content version unavailable");
    const post = vi.fn().mockResolvedValueOnce({ id: "app-id" }).mockRejectedValueOnce(failure);
    const client = { post, postAction: vi.fn(), delete: vi.fn().mockResolvedValue(undefined) };

    const error = await createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile(), "detected").then(
      () => { throw new Error("The create did not fail."); },
      (caught: unknown) => caught
    );

    expect(error).toBe(failure);
    expect(getIncompleteWin32AppId(error)).toBe("app-id");
  });

  it("removes the uncommitted app when content publishing fails", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({ id: "app-id" })
      .mockRejectedValueOnce(new Error("content version unavailable"));
    const postAction = vi.fn();
    const deleteApp = vi.fn().mockResolvedValue(undefined);
    const client = { post, postAction, delete: deleteApp };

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
