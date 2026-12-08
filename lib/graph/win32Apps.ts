import { GraphClient } from "./client";
import {
  addHydrationMarker,
  HYDRATION_MARKER,
  HYDRATION_MARKER_LEGACY,
  isRunVisibleName,
  isStrictPrefix,
} from "@/lib/utils/hydrationMarker";
import { IntuneWinPackage } from "@/lib/win32/intuneWinPackage";
import { KIT_TEMPLATE_ID_NOTE, Win32AppTemplate } from "@/templates/win32Apps";
import { getAccessToken } from "@/lib/auth/authUtils";
import { utf8ToBase64 } from "@/lib/utils/base64";
import { isAuthSessionError, isRunCancelledError } from "@/lib/utils/retry";
import { isRenewalRefusedError, isTerminalUploadState, WIN32_UPLOAD_POLICY } from "@/lib/win32/uploadPolicy";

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
/** Error code that /api/win32-upload returns when Azure rejects the signed upload URL. */
const AZURE_STORAGE_AUTHORIZATION_FAILED_CODE = "azureStorageAuthorizationFailed";

/** What the relay reports when Azure Storage rejects the signed upload URL. */
interface AzureUploadRejection {
  operation: string;
  azureStatus: number | null;
  azureErrorCode: string;
  /** Same-URL retries that the relay used before it gave up. */
  sameUrlRetries: number;
}

/** Azure Storage rejected the signed upload URL. Intune can issue a renewed URL. */
class AzureUploadAuthorizationError extends Error {
  constructor(message: string, readonly rejection: AzureUploadRejection) {
    super(message);
  }
}

/** Start and counts of the Win32 upload failure messages. The text is the same as in the PowerShell module. */
function describeRejection(rejection: AzureUploadRejection): { reason: string; rejected: string; retryCounts: string } {
  const reason = [rejection.azureStatus, rejection.azureErrorCode].filter(Boolean).join(" ");
  return {
    reason,
    rejected: `Win32 content upload failed: Azure Storage rejected the upload URL (${reason})`,
    retryCounts: `same-URL retries ${rejection.sameUrlRetries} of ${WIN32_UPLOAD_POLICY.sameUrlAuthRetries}`,
  };
}

/** Intune reported a terminal upload state (see `isTerminalUploadState`) while the upload waited for another state. */
export class Win32UploadStateError extends Error {
  override readonly name = "Win32UploadStateError";

  constructor(readonly uploadState: string) {
    super(`Intune reported Win32 content upload state ${uploadState}.`);
  }
}

/**
 * Azure rejected the upload URL of one content version, and Intune did not give a URL that Azure accepts.
 * `reason` is the upload state after renewUpload, `renewalRefused`, `unchangedUri`, or `renewedUrlRejected`.
 * A new content version can still get a working URL.
 */
class Win32ContentAttemptError extends Error {
  override readonly name = "Win32ContentAttemptError";

  constructor(readonly reason: string, readonly rejection: AzureUploadRejection) {
    super(
      `Azure Storage rejected the upload URL (${describeRejection(rejection).reason}) during ${rejection.operation}. ` +
        `Renewal outcome '${reason}'.`
    );
  }
}

/** Every content attempt failed with a Win32ContentAttemptError. The text is the same as in the PowerShell module. */
export class Win32ContentAttemptsExhaustedError extends Error {
  override readonly name = "Win32ContentAttemptsExhaustedError";

  constructor(readonly attempts: readonly string[], lastRejection: AzureUploadRejection) {
    const { rejected, retryCounts } = describeRejection(lastRejection);
    super(
      `${rejected} in ${attempts.length} of ${WIN32_UPLOAD_POLICY.contentAttempts} content attempts. ` +
        `Attempts: ${attempts.map((reason, index) => `${index + 1}=${reason}`).join(", ")} ` +
        `(${retryCounts}, one renewUpload per attempt).`
    );
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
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
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out waiting for Win32 content state ${desiredState}.`);
}

/**
 * Sends one upload request of the /api/win32-upload relay (a POST with the encrypted package
 * and the relay headers) and returns the relay response.
 */
export type Win32UploadRelay = (request: RequestInit) => Promise<Response>;

/** The browser posts to the relay route of this site. */
const fetchUploadRelay: Win32UploadRelay = (request) => fetch("/api/win32-upload", request);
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
  const accessToken = client.hasTokenProvider ? await client.getAccessToken() : await getAccessToken();
  const response = await uploadRelay({
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/octet-stream",
      "x-intune-content-file-endpoint": contentFileEndpoint,
      "x-intune-upload-url": uploadUri,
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
        sameUrlRetries: details.sameUrlRetries ?? 0,
      });
    }
    throw new Error(message);
  }
}

/**
 * Asks Intune once for a new upload URL after Azure rejected `rejectedUri`. A refused renewUpload, a terminal
 * state, or the rejected URL again fails the content attempt. A wait timeout and other Graph errors end the upload.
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
    if (isRenewalRefusedError(error)) throw new Win32ContentAttemptError("renewalRefused", rejection);
    if (error instanceof Win32UploadStateError) throw new Win32ContentAttemptError(error.uploadState, rejection);
    throw error;
  }
  if (!renewed.azureStorageUri) {
    throw new Error("Intune did not provide a renewed Azure Storage upload URI.");
  }
  if (renewed.azureStorageUri === rejectedUri) throw new Win32ContentAttemptError("unchangedUri", rejection);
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
      throw new Win32ContentAttemptError("renewedUrlRejected", error.rejection);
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
  const contentFile = await client.postNoRetry<ContentFile>(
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
 * Uploads the package to a new content version of the app, up to `contentAttempts` times. Only a
 * Win32ContentAttemptError starts a new attempt. The abandoned version is deleted when an attempt remains.
 * The last failed version stays: the app delete of the caller removes it.
 */
async function uploadWithContentAttempts(
  client: GraphClient,
  contentEndpoint: string,
  packageFile: IntuneWinPackage
): Promise<{ contentVersionId: string; contentFileEndpoint: string }> {
  const attempts = WIN32_UPLOAD_POLICY.contentAttempts;
  const reasons: string[] = [];
  for (let attempt = 1; ; attempt += 1) {
    const contentVersion = await client.postNoRetry<ContentVersion>(contentEndpoint, {}, "beta");
    const versionEndpoint = `${contentEndpoint}/${contentVersion.id}`;
    try {
      const contentFileEndpoint = await uploadContentFile(client, versionEndpoint, packageFile);
      return { contentVersionId: contentVersion.id, contentFileEndpoint };
    } catch (error) {
      if (!(error instanceof Win32ContentAttemptError)) throw error;
      reasons.push(error.reason);
      const cleanup =
        attempt < attempts
          ? await client.delete(versionEndpoint, "beta").then(
              () => "deleted",
              (deleteError: unknown) => {
                if (isRunCancelledError(deleteError) || isAuthSessionError(deleteError)) throw deleteError;
                return "failed";
              }
            )
          : "skipped";
      console.warn(
        `[Win32] Upload content attempt: attempt=${attempt}/${attempts} reason=${error.reason} contentVersionCleanup=${cleanup}`
      );
      if (attempt >= attempts) throw new Win32ContentAttemptsExhaustedError(reasons, error.rejection);
    }
  }
}

/** Upload states that show that Intune accepted a commit request for the file. */
const COMMIT_ACCEPTED_STATES = new Set(["commitFilePending", "commitFileSuccess"]);

/**
 * Commit the uploaded content file. The commit is retried with the normal retry policy.
 * When the commit still fails, for example because a retry arrived after Intune accepted
 * an earlier attempt whose response was lost, the file is read again. When its upload
 * state shows an accepted commit, the commit is treated as done. Otherwise the error
 * of the commit is thrown.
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
    if (uploadState && COMMIT_ACCEPTED_STATES.has(uploadState)) {
      console.warn(
        `[Win32] Commit request failed, but the file upload state is ${uploadState} - treating the commit as accepted`
      );
      return;
    }
    throw error;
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

export async function createWin32AppFromPackage(
  client: GraphClient,
  template: Win32AppTemplate,
  packageFile: IntuneWinPackage,
  detectionScript: string,
  iconBase64?: string
): Promise<Win32LobApp> {
  // After a lost response, a strict run takes only an app with the exact template name and the kit markers.
  const app = await client.postNoRetry<Win32LobApp>(
    APPS_ENDPOINT,
    buildWin32LobAppPayload(template, template.packageFileName, detectionScript, iconBase64),
    "beta",
    (found) =>
      !isStrictPrefix() || matchWin32Apps([found as unknown as Win32LobApp], template.displayName).owned.length > 0
  );
  try {
    const { contentVersionId, contentFileEndpoint } = await uploadWithContentAttempts(
      client,
      `${APPS_ENDPOINT}/${app.id}/microsoft.graph.win32LobApp/contentVersions`,
      packageFile
    );
    await commitContentFile(client, contentFileEndpoint, packageFile.encryptionInfo);
    await waitForUploadState(client, contentFileEndpoint, "commitFileSuccess");
    await client.patch(
      `${APPS_ENDPOINT}/${app.id}`,
      { "@odata.type": WIN32_LOB_APP_TYPE, committedContentVersion: contentVersionId },
      "beta"
    );
    return app;
  } catch (error) {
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
