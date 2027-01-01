import { GraphClient, isNotFoundError, type FoundObject } from "./client";
import {
  addHydrationMarker,
  HYDRATION_MARKER,
  HYDRATION_MARKER_LEGACY,
  isRunVisibleName,
  isStrictPrefix,
} from "@/lib/utils/hydrationMarker";
import { IntuneWinPackage } from "@/lib/win32/intuneWinPackage";
import { KIT_TEMPLATE_ID_NOTE, Win32AppTemplate } from "@/templates/win32Apps";
import { utf8ToBase64 } from "@/lib/utils/base64";
import { isAuthSessionError, isRunCancelledError, RunCancelledError } from "@/lib/utils/retry";
import {
  AZURE_STORAGE_AUTHORIZATION_FAILED_CODE,
  WIN32_CONTENT_FILE_ENDPOINT_HEADER,
  WIN32_UPLOAD_RELAY_PATH,
  WIN32_UPLOAD_URL_HEADER,
} from "@/lib/win32/uploadContract";
import { classifyWin32UploadRefusal, isTerminalUploadState, WIN32_UPLOAD_POLICY } from "@/lib/win32/uploadPolicy";

export interface Win32LobApp {
  "@odata.type"?: string;
  id: string;
  displayName: string;
  description?: string;
  notes?: string;
  publisher?: string;
  owner?: string;
  developer?: string;
  informationUrl?: string;
  privacyInformationUrl?: string;
  fileName?: string;
  size?: number;
  setupFilePath?: string;
  installCommandLine?: string;
  uninstallCommandLine?: string;
  allowAvailableUninstall?: boolean;
}

interface ContentVersion {
  id: string;
}

interface ContentFile {
  id: string;
  azureStorageUri?: string;
  uploadState?: string;
}

const APPS_ENDPOINT = "/deviceAppManagement/mobileApps";
/** The only app type that the kit creates, and the only type that its lookups return. */
export const WIN32_LOB_APP_TYPE = "#microsoft.graph.win32LobApp";
/** The properties that the app list reads. Graph returns `@odata.type` without a select. */
export const WIN32_APP_LIST_SELECT = ["id", "displayName", "description", "notes"] as const;
const POLL_INTERVAL_MS = 2000;
const UPLOAD_TIMEOUT_MS = 180000;

/** What the relay reports when Azure Storage rejects the signed upload URL. */
interface AzureUploadRejection {
  operation: string;
  azureStatus: number | null;
  azureErrorCode: string;
}

/** Azure Storage rejected the signed upload URL. Intune can issue a renewed URL. */
class AzureUploadAuthorizationError extends Error {
  constructor(message: string, readonly rejection: AzureUploadRejection) {
    super(message);
  }
}

/** Intune reported a terminal upload state (see `isTerminalUploadState`) while the upload waited for another state. */
export class Win32UploadStateError extends Error {
  override readonly name = "Win32UploadStateError";

  constructor(readonly uploadState: string) {
    super(`Intune reported Win32 content upload state ${uploadState}.`);
  }
}

/**
 * One app cannot get its content: Azure rejected the upload URL and Intune did not give a URL that Azure accepts,
 * Intune refused the content version, or Intune rejected the complete upload. `reason` is the upload state after
 * renewUpload or the commit (for example `commitFileFailed`), `renewalRefused`, `unchangedUri`,
 * `renewedUrlRejected`, or `contentNotCommitted`. A new app can still get its content.
 */
class Win32ContentAttemptError extends Error {
  override readonly name = "Win32ContentAttemptError";
  /** True when the app was read just before its delete. Only then do a 404 and the app list prove that it is gone. */
  removalProvable = false;

  constructor(readonly reason: string, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

function azureAttemptError(reason: string, rejection: AzureUploadRejection): Win32ContentAttemptError {
  const azureReason = [rejection.azureStatus, rejection.azureErrorCode].filter(Boolean).join(" ");
  return new Win32ContentAttemptError(
    reason,
    `Azure Storage rejected the upload URL (${azureReason}) during ${rejection.operation}. Renewal outcome '${reason}'.`
  );
}

const formatAttempts = (attempts: readonly string[]) =>
  attempts.map((reason, index) => `${index + 1}=${reason}`).join(", ");

/** Every app attempt failed with a Win32ContentAttemptError. The text is the same as in the PowerShell module. */
export class Win32AppAttemptsExhaustedError extends Error {
  override readonly name = "Win32AppAttemptsExhaustedError";

  constructor(readonly attempts: readonly string[], readonly incompleteAppId: string) {
    super(
      `Win32 content upload failed in ${attempts.length} of ${WIN32_UPLOAD_POLICY.appAttempts} app attempts. ` +
        `Attempts: ${formatAttempts(attempts)} ` +
        `(same-URL retries ${WIN32_UPLOAD_POLICY.sameUrlAuthRetryDelaysMs.length} per request, one renewUpload per attempt).`
    );
  }
}

/** An app attempt failed, and no new app was made because the removal of the app is not proven. Same text as the module. */
export class Win32AppRemovalError extends Error {
  override readonly name = "Win32AppRemovalError";

  constructor(readonly attempts: readonly string[], readonly incompleteAppId: string, problem: string) {
    super(
      `Win32 content upload failed in app attempt ${attempts.length} of ${WIN32_UPLOAD_POLICY.appAttempts} ` +
        `(${attempts.at(-1)}). ${problem} Attempts: ${formatAttempts(attempts)}.`
    );
  }
}

async function waitWithClient(client: GraphClient, milliseconds: number): Promise<void> {
  if (typeof client.wait === "function") {
    if ((await client.wait(milliseconds)) === "cancelled") {
      throw new RunCancelledError();
    }
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** The app that a create posts. */
export function buildWin32LobAppPayload(
  template: Win32AppTemplate,
  packageFileName: string,
  detectionScript: string,
  iconBase64?: string
): Record<string, unknown> {
  return {
    "@odata.type": WIN32_LOB_APP_TYPE,
    displayName: template.displayName,
    description: addHydrationMarker(template.description),
    publisher: template.publisher,
    developer: template.developer,
    owner: template.owner,
    notes: template.notes,
    appVersion: template.version,
    informationUrl: null,
    privacyInformationUrl: null,
    fileName: packageFileName,
    setupFilePath: template.setupFilePath,
    installCommandLine: template.installCommandLine,
    uninstallCommandLine: template.uninstallCommandLine,
    minimumSupportedOperatingSystem: template.minimumSupportedOperatingSystem,
    applicableArchitectures: template.applicableArchitectures,
    minimumFreeDiskSpaceInMB: null,
    minimumMemoryInMB: null,
    installExperience: { runAsAccount: "system" },
    deviceRestartBehavior: "suppress",
    allowAvailableUninstall: template.allowAvailableUninstall,
    returnCodes: [
      { returnCode: 0, type: "success" },
      { returnCode: 1707, type: "success" },
      { returnCode: 3010, type: "softReboot" },
      { returnCode: 1641, type: "hardReboot" },
      { returnCode: 1618, type: "retry" },
    ],
    rules: [
      {
        "@odata.type": "#microsoft.graph.win32LobAppPowerShellScriptRule",
        ruleType: "detection",
        scriptContent: utf8ToBase64(detectionScript),
        enforceSignatureCheck: false,
        runAs32Bit: false,
      },
    ],
    ...(iconBase64
      ? {
          largeIcon: {
            "@odata.type": "#microsoft.graph.mimeContent",
            type: "image/png",
            value: iconBase64,
          },
        }
      : {}),
  };
}

async function waitForUploadState(
  client: GraphClient,
  endpoint: string,
  desiredState: string
): Promise<ContentFile> {
  const deadline = Date.now() + UPLOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const contentFile = await client.get<ContentFile>(endpoint, "beta");
    if (contentFile.uploadState === desiredState) {
      return contentFile;
    }
    if (contentFile.uploadState && isTerminalUploadState(contentFile.uploadState)) {
      throw new Win32UploadStateError(contentFile.uploadState);
    }
    await waitWithClient(client, POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out waiting for Win32 content state ${desiredState}.`);
}

/**
 * Sends one upload request of the /api/win32-upload relay (a POST with the encrypted package
 * and the relay headers) and returns the relay response.
 */
export type Win32UploadRelay = (request: RequestInit) => Promise<Response>;

/** The browser posts to the relay route of this site. */
const fetchUploadRelay: Win32UploadRelay = (request) => fetch(WIN32_UPLOAD_RELAY_PATH, request);
let uploadRelay = fetchUploadRelay;

/**
 * Send the Win32 package uploads of the following runs through another relay, for example
 * the route handler called in the same process by a script. Returns a function that restores
 * the previous relay.
 */
export function configureWin32UploadRelay(relay: Win32UploadRelay): () => void {
  const previous = uploadRelay;
  uploadRelay = relay;
  return () => {
    uploadRelay = previous;
  };
}

async function uploadToAzureStorage(
  client: GraphClient,
  uploadUri: string,
  contentFileEndpoint: string,
  content: Blob
): Promise<void> {
  // The relay confirms the upload target with this token, so it must be the token of the client's requests.
  const accessToken = await client.getAccessToken();
  const response = await uploadRelay({
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/octet-stream",
      [WIN32_CONTENT_FILE_ENDPOINT_HEADER]: contentFileEndpoint,
      [WIN32_UPLOAD_URL_HEADER]: uploadUri,
    },
    body: content,
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null) as
      | ({ error?: string; code?: string } & Partial<AzureUploadRejection>)
      | null;
    const message = details?.error || `Azure Storage upload failed: ${response.status} ${response.statusText}`;
    if (details?.code === AZURE_STORAGE_AUTHORIZATION_FAILED_CODE) {
      throw new AzureUploadAuthorizationError(message, {
        operation: details.operation ?? "",
        azureStatus: details.azureStatus ?? null,
        azureErrorCode: details.azureErrorCode ?? "",
      });
    }
    throw new Error(message);
  }
}

/**
 * Asks Intune once for a new upload URL after Azure rejected `rejectedUri`. A refused renewUpload, a terminal
 * state, or the rejected URL again fails the app attempt. A wait timeout and other Graph errors end the upload.
 */
async function renewUploadUri(
  client: GraphClient,
  endpoint: string,
  rejectedUri: string,
  rejection: AzureUploadRejection
): Promise<string> {
  let renewed: ContentFile;
  try {
    await client.postAction(`${endpoint}/renewUpload`, {}, "beta");
    renewed = await waitForUploadState(client, endpoint, "azureStorageUriRenewalSuccess");
  } catch (error) {
    if (classifyWin32UploadRefusal(error) === "renewalRefused") throw azureAttemptError("renewalRefused", rejection);
    if (error instanceof Win32UploadStateError) throw azureAttemptError(error.uploadState, rejection);
    throw error;
  }
  if (!renewed.azureStorageUri) {
    throw new Error("Intune did not provide a renewed Azure Storage upload URI.");
  }
  if (renewed.azureStorageUri === rejectedUri) throw azureAttemptError("unchangedUri", rejection);
  return renewed.azureStorageUri;
}

/** Sends the package, and after an Azure authorization failure renews the URL once and sends the whole package again. */
async function uploadWithRenewal(
  client: GraphClient,
  contentFileEndpoint: string,
  uploadUri: string,
  content: Blob
): Promise<void> {
  try {
    await uploadToAzureStorage(client, uploadUri, contentFileEndpoint, content);
    return;
  } catch (error) {
    if (!(error instanceof AzureUploadAuthorizationError)) throw error;
    uploadUri = await renewUploadUri(client, contentFileEndpoint, uploadUri, error.rejection);
  }
  try {
    await uploadToAzureStorage(client, uploadUri, contentFileEndpoint, content);
  } catch (error) {
    if (error instanceof AzureUploadAuthorizationError) {
      throw azureAttemptError("renewedUrlRejected", error.rejection);
    }
    throw error;
  }
}

/** Makes the content file of a new content version, uploads the package to it, and gives the file endpoint. */
async function uploadContentFile(
  client: GraphClient,
  versionEndpoint: string,
  packageFile: IntuneWinPackage
): Promise<string> {
  // The content version is new and belongs to the app this run created, so every file in it is the run's own.
  const contentFile = await client.post<ContentFile>(
    `${versionEndpoint}/files`,
    {
      "@odata.type": "#microsoft.graph.mobileAppContentFile",
      name: packageFile.encryptedContentName,
      size: packageFile.unencryptedContentSize,
      sizeEncrypted: packageFile.encryptedContent.size,
      manifest: null,
      isDependency: false,
    },
    "beta",
    () => true
  );
  const contentFileEndpoint = `${versionEndpoint}/files/${contentFile.id}`;
  const uploadTarget = await waitForUploadState(client, contentFileEndpoint, "azureStorageUriRequestSuccess");
  if (!uploadTarget.azureStorageUri) {
    throw new Error("Intune did not provide an Azure Storage upload URI.");
  }
  await uploadWithRenewal(client, contentFileEndpoint, uploadTarget.azureStorageUri, packageFile.encryptedContent);
  return contentFileEndpoint;
}

/**
 * Commit the uploaded content file. The commit is retried with the normal retry policy.
 * When the commit still fails, for example because a retry arrived after Intune accepted
 * an earlier attempt whose response was lost, the file is read again. Any commit state
 * shows that Intune took the commit, and the wait for `commitFileSuccess` then handles the
 * outcome, a rejection included. Otherwise the error of the commit is thrown.
 */
async function commitContentFile(
  client: GraphClient,
  contentFileEndpoint: string,
  fileEncryptionInfo: unknown
): Promise<void> {
  try {
    await client.postAction(`${contentFileEndpoint}/commit`, { fileEncryptionInfo }, "beta");
  } catch (error) {
    if (isRunCancelledError(error) || isAuthSessionError(error)) throw error;
    const uploadState = await client
      .get<ContentFile>(contentFileEndpoint, "beta")
      .then((file) => file.uploadState)
      .catch((readError: unknown) => {
        if (isRunCancelledError(readError)) throw readError;
        return undefined;
      });
    if (uploadState?.startsWith("commitFile")) {
      console.warn(
        `[Win32] Commit request failed, but the file upload state is ${uploadState} - treating the commit as accepted`
      );
      return;
    }
    throw error;
  }
}

/** Waits until Intune accepts the committed file. A file that Intune rejects cannot leave that state, so it fails the app attempt. */
async function waitForCommit(client: GraphClient, contentFileEndpoint: string): Promise<void> {
  try {
    await waitForUploadState(client, contentFileEndpoint, "commitFileSuccess");
  } catch (error) {
    if (!(error instanceof Win32UploadStateError)) throw error;
    throw new Win32ContentAttemptError(error.uploadState, error.message, { cause: error });
  }
}

/**
 * The Win32 apps of the tenant. The list has no isof() filter: in run 48138769281 an isof() list
 * did not show apps that the plain list showed. The type filter is here, and an app without a
 * type is not returned.
 */
export async function getWin32LobApps(client: GraphClient): Promise<Win32LobApp[]> {
  const apps = await client.getCollection<Win32LobApp>(
    `${APPS_ENDPOINT}?$select=${WIN32_APP_LIST_SELECT.join(",")}`,
    "beta"
  );
  const win32Apps = apps.filter((app) => app["@odata.type"] === WIN32_LOB_APP_TYPE);
  console.log(`[Win32] App list: ${apps.length} apps listed, ${win32Apps.length} Win32 apps.`);
  return win32Apps;
}

/** On an error of createWin32AppFromPackage: the app that it created and that can still be in the tenant. */
export interface IncompleteWin32App {
  incompleteAppId: string;
}

/** ID of the app that a failed create made and that can still be in the tenant, or null. */
export function getIncompleteWin32AppId(error: unknown): string | null {
  const id = (error as Partial<IncompleteWin32App> | null)?.incompleteAppId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * True when the deleted app is gone: a read by ID gives not-found and the app list does not have it.
 * The list check also keeps the next create from finding the old app by name after a lost response.
 */
async function waitForAppRemoval(client: GraphClient, appId: string): Promise<boolean> {
  for (const delay of WIN32_UPLOAD_POLICY.appRemovalWaitDelaysMs) {
    if ((await client.wait(delay)) === "cancelled") throw new RunCancelledError();
    const readable = await client.get(`${APPS_ENDPOINT}/${appId}`, "beta").then(
      () => true,
      (error: unknown) => {
        if (isNotFoundError(error)) return false;
        throw error;
      }
    );
    if (!readable && !(await getWin32LobApps(client)).some((app) => app.id === appId)) return true;
  }
  return false;
}

/**
 * Creates the app and publishes the package. When the upload of an app fails with a Win32ContentAttemptError,
 * the app is deleted, and when it is gone a new app with the same payload is created, up to `appAttempts` apps.
 * Gives the published app and the number of apps that the create made.
 */
export async function createWin32AppFromPackage(
  client: GraphClient,
  template: Win32AppTemplate,
  packageFile: IntuneWinPackage,
  detectionScript: string,
  iconBase64?: string
): Promise<{ app: Win32LobApp; attempts: number }> {
  const { appAttempts, appRemovalWaitDelaysMs } = WIN32_UPLOAD_POLICY;
  const reasons: string[] = [];
  for (let attempt = 1; ; attempt += 1) {
    try {
      const app = await createWin32AppOnce(client, template, packageFile, detectionScript, iconBase64);
      return { app, attempts: attempt };
    } catch (error) {
      // When the app could not be deleted, the attempt error is the cause of the "could not be removed" error.
      const attemptError =
        error instanceof Win32ContentAttemptError
          ? error
          : error instanceof Error && error.cause instanceof Win32ContentAttemptError
            ? error.cause
            : null;
      if (!attemptError) throw error;
      const cleanupFailed = attemptError !== error;
      reasons.push(attemptError.reason);
      console.warn(
        `[Win32] App attempt: attempt=${attempt}/${appAttempts} reason=${attemptError.reason} ` +
          `appCleanup=${cleanupFailed ? "failed" : "deleted"}`
      );
      if (cleanupFailed) throw Object.assign(error as Error, { attempts: reasons });
      const appId = getIncompleteWin32AppId(error) ?? "";
      if (attempt >= appAttempts) throw new Win32AppAttemptsExhaustedError(reasons, appId);
      if (!attemptError.removalProvable) {
        throw new Win32AppRemovalError(
          reasons,
          appId,
          `The app ${appId} could not be read before its delete, so its removal cannot be proven and no new app was created.`
        );
      }
      // A failed wait keeps the app ID and the attempts, so the caller remembers the app and reports the attempts.
      const removed = await waitForAppRemoval(client, appId).catch((waitError: unknown) => {
        throw waitError instanceof Error ? Object.assign(waitError, { incompleteAppId: appId, attempts: reasons }) : waitError;
      });
      if (!removed) {
        const waitSeconds = appRemovalWaitDelaysMs.reduce((total, delay) => total + delay, 0) / 1000;
        throw new Win32AppRemovalError(
          reasons,
          appId,
          `The deleted app ${appId} was still in the tenant after ${waitSeconds} s, so no new app was created.`
        );
      }
    }
  }
}

/** Number of app attempts of a failed createWin32AppFromPackage, or null when the failure was not an app attempt. */
export function getWin32AppAttempts(error: unknown): number | null {
  const attempts = (error as { attempts?: unknown } | null)?.attempts;
  return Array.isArray(attempts) ? attempts.length : null;
}

function toWin32AppCandidate(found: FoundObject): Win32LobApp | null {
  if (typeof found.displayName !== "string") return null;
  return {
    id: found.id,
    displayName: found.displayName,
    ...(typeof found.description === "string" ? { description: found.description } : {}),
    ...(typeof found.notes === "string" ? { notes: found.notes } : {}),
  };
}

/** One app: create it, upload and commit the package, and publish the content version. Deletes the app on failure. */
async function createWin32AppOnce(
  client: GraphClient,
  template: Win32AppTemplate,
  packageFile: IntuneWinPackage,
  detectionScript: string,
  iconBase64?: string
): Promise<Win32LobApp> {
  // After a lost response, a strict run takes only an app with the exact template name and the kit markers.
  const app = await client.post<Win32LobApp>(
    APPS_ENDPOINT,
    buildWin32LobAppPayload(template, template.packageFileName, detectionScript, iconBase64),
    "beta",
    (found) => {
      if (!isStrictPrefix()) return true;
      const candidate = toWin32AppCandidate(found);
      return candidate !== null && matchWin32Apps([candidate], template.displayName).owned.length > 0;
    }
  );
  try {
    const contentEndpoint = `${APPS_ENDPOINT}/${app.id}/microsoft.graph.win32LobApp/contentVersions`;
    const contentVersion = await client.post<ContentVersion>(contentEndpoint, {}, "beta").catch((error: unknown) => {
      if (classifyWin32UploadRefusal(error) !== "contentNotCommitted") throw error;
      throw new Win32ContentAttemptError("contentNotCommitted", `Intune refused the content version: ${(error as Error).message}`, {
        cause: error,
      });
    });
    const contentFileEndpoint = await uploadContentFile(client, `${contentEndpoint}/${contentVersion.id}`, packageFile);
    await commitContentFile(client, contentFileEndpoint, packageFile.encryptionInfo);
    await waitForCommit(client, contentFileEndpoint);
    await client.patch(
      `${APPS_ENDPOINT}/${app.id}`,
      { "@odata.type": WIN32_LOB_APP_TYPE, committedContentVersion: contentVersion.id },
      "beta"
    );
    return app;
  } catch (caught) {
    let error = caught;
    // The Graph client reports a DELETE 404 as success, and a new app can answer 404 before it is visible.
    // A read before the delete shows that the app is visible, so a later 404 proves that it is gone.
    if (error instanceof Win32ContentAttemptError) {
      const attemptError = error;
      attemptError.removalProvable = await client.get(`${APPS_ENDPOINT}/${app.id}`, "beta").then(
        () => true,
        (readError: unknown) => {
          if (isRunCancelledError(readError) || isAuthSessionError(readError)) error = readError;
          return false;
        }
      );
    }
    const removed = await client.delete(`${APPS_ENDPOINT}/${app.id}`, "beta").then(
      () => true,
      () => false
    );
    // The caller gets the app ID, so a later create in this session looks for the app by ID
    // and does not make a second app. This is also done after a DELETE that reported success:
    // the Graph client reports a 404 as success, and a 404 on a new app can be a visibility
    // delay, not proof that the app is gone.
    const incomplete: IncompleteWin32App = { incompleteAppId: app.id };
    // A cancelled run stays a cancelled run: the engine reads the type of this error.
    if (error instanceof Error && (removed || isRunCancelledError(error))) {
      throw Object.assign(error, incomplete);
    }
    if (removed) throw error;
    // A later create skips the app as "Already exists", so the error must say that it is there.
    const message = error instanceof Error ? error.message : String(error);
    const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
    throw Object.assign(
      new Error(
        `${message} The incomplete app "${app.displayName ?? template.displayName}" could not be removed. ` +
          "Delete it in Intune or with Delete mode before you create it again.",
        { cause: error }
      ),
      incomplete,
      // Callers classify the failure by the status of the first error. The run report keeps its status and code.
      typeof status === "number" ? { status } : {},
      typeof code === "string" ? { code } : {}
    );
  }
}

export function isOwnedWin32App(app: Win32LobApp): boolean {
  const fields = [app.description, app.notes]
    .filter((field): field is string => Boolean(field))
    .map((field) => field.toLowerCase());
  const hydrationMarkers = [HYDRATION_MARKER, HYDRATION_MARKER_LEGACY]
    .map((marker) => marker.toLowerCase());
  const hasFullHydrationMarker = fields.some((field) =>
    hydrationMarkers.some((marker) => field.includes(marker))
  );
  // The second marker is in the notes: WinGet apps carry the WinGet lines, other kit apps the template ID line.
  const hasKitAppMarker = fields.some(
    (field) =>
      field.includes("imported from winget") ||
      field.includes("wingetpackageidentifier:") ||
      field.includes(KIT_TEMPLATE_ID_NOTE.toLowerCase())
  );
  return hasFullHydrationMarker && hasKitAppMarker;
}

export interface Win32AppMatches {
  /** Apps with the template name. A create must not make a duplicate of these. */
  nameMatches: Win32LobApp[];
  /** Name matches with the kit markers. Only these can be deleted without the legacy check. */
  owned: Win32LobApp[];
}

/**
 * The apps that have the name of a template, and the ones of those with the kit markers. Create,
 * delete and the smoke delete plan match tenant apps only through this function.
 */
export function matchWin32Apps(apps: readonly Win32LobApp[], templateDisplayName: string): Win32AppMatches {
  const nameMatches = apps.filter(
    (app) => typeof app.displayName === "string" && isWin32AppNameMatch(app.displayName, templateDisplayName)
  );
  return { nameMatches, owned: nameMatches.filter((app) => isOwnedWin32App(app)) };
}

/**
 * True when a tenant app has the name of a template. With the default prefix the template name
 * and its [IHD] variants match in any case. In strict prefix mode only the exact template name
 * matches, which has the run suffix ("7-Zip - [smokeweb]").
 */
function isWin32AppNameMatch(appDisplayName: string, templateDisplayName: string): boolean {
  if (isStrictPrefix()) {
    return isRunVisibleName(appDisplayName, "suffix") && appDisplayName === templateDisplayName;
  }
  return getWin32AppDisplayNameVariants(templateDisplayName).includes(appDisplayName.toLowerCase());
}

/** The [IHD] name variants of the default prefix, lower case. */
function getWin32AppDisplayNameVariants(displayName: string): string[] {
  const suffix = " - [IHD]";
  const trimmedName = displayName.trim();
  const baseName = trimmedName.toLowerCase().endsWith(suffix.toLowerCase())
    ? trimmedName.slice(0, -suffix.length).trimEnd()
    : trimmedName.replace(/^\[IHD\]\s+/i, "");

  return [...new Set([`${baseName}${suffix}`, trimmedName, `[IHD] ${baseName}`, baseName])]
    .map((name) => name.toLowerCase());
}

/** An app of an older kit version, known by its exact properties. Never in strict prefix mode. */
export function isLegacyOwnedWin32App(
  app: Win32LobApp,
  template: Win32AppTemplate
): boolean {
  const fingerprint = template.legacyOwnership;
  if (!fingerprint || isStrictPrefix()) return false;

  return (
    app["@odata.type"] === WIN32_LOB_APP_TYPE &&
    getWin32AppDisplayNameVariants(template.displayName).includes(
      app.displayName.trim().toLowerCase()
    ) &&
    app.description === fingerprint.description &&
    app.notes === fingerprint.notes &&
    app.publisher === fingerprint.publisher &&
    app.owner === fingerprint.owner &&
    app.developer === fingerprint.developer &&
    app.informationUrl === fingerprint.informationUrl &&
    app.privacyInformationUrl === fingerprint.privacyInformationUrl &&
    app.fileName === fingerprint.fileName &&
    app.size === fingerprint.size &&
    app.setupFilePath === fingerprint.setupFilePath &&
    app.installCommandLine === fingerprint.installCommandLine &&
    app.uninstallCommandLine === fingerprint.uninstallCommandLine &&
    app.allowAvailableUninstall === fingerprint.allowAvailableUninstall
  );
}
