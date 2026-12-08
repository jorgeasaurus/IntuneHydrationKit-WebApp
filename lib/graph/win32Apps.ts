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
import { isTerminalUploadState, WIN32_UPLOAD_POLICY } from "@/lib/win32/uploadPolicy";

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
function describeRejection(rejection: AzureUploadRejection): { rejected: string; retryCounts: string } {
  const reason = [rejection.azureStatus, rejection.azureErrorCode].filter(Boolean).join(" ");
  return {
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

/** Intune did not give a usable renewed upload URL after all renewal attempts of one cycle. */
export class Win32UploadRenewalError extends Error {
  override readonly name = "Win32UploadRenewalError";

  constructor(
    message: string,
    readonly uploadState: string,
    readonly renewalAttempts: number
  ) {
    super(message);
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function buildWin32LobAppPayload(
  template: Win32AppTemplate,
  packageFileName: string,
  detectionScript: string,
  iconBase64?: string
): Record<string, unknown> {
  return {
    "@odata.type": "#microsoft.graph.win32LobApp",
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
 * Waits until the file differs from its state before renewUpload, for at most `renewalSettleMs`. Without this,
 * the wait after a second renewUpload can read the azureStorageUriRenewalFailed of the attempt before it.
 */
async function waitForRenewalToStart(client: GraphClient, endpoint: string, before: ContentFile): Promise<boolean> {
  const deadline = Date.now() + WIN32_UPLOAD_POLICY.renewalSettleMs;
  while (true) {
    const contentFile = await client.get<ContentFile>(endpoint, "beta");
    const changed =
      contentFile.uploadState !== before.uploadState || contentFile.azureStorageUri !== before.azureStorageUri;
    if (changed || Date.now() >= deadline) return changed;
    await sleep(POLL_INTERVAL_MS);
  }
}

/**
 * Asks Intune for a new upload URL after Azure rejected `rejectedUri`. An attempt that ends in
 * `retryableRenewalState`, or that gives the rejected URL again, is retried up to `renewalAttempts` times.
 * Other terminal states, a wait timeout, and Graph errors end the upload.
 */
async function renewUploadUri(
  client: GraphClient,
  endpoint: string,
  rejectedUri: string,
  rejection: AzureUploadRejection,
  renewalCycle: number
): Promise<string> {
  const policy = WIN32_UPLOAD_POLICY;
  let lastState = "";
  for (let attempt = 1; attempt <= policy.renewalAttempts; attempt += 1) {
    if (attempt > 1) await sleep(policy.renewalBackoffMs[attempt - 2]);

    const before = await client.get<ContentFile>(endpoint, "beta");
    await client.postAction(`${endpoint}/renewUpload`, {}, "beta");
    const stateChanged = await waitForRenewalToStart(client, endpoint, before);
    try {
      const renewed = await waitForUploadState(client, endpoint, "azureStorageUriRenewalSuccess");
      if (!renewed.azureStorageUri) {
        throw new Error("Intune did not provide a renewed Azure Storage upload URI.");
      }
      if (renewed.azureStorageUri !== rejectedUri) return renewed.azureStorageUri;
      lastState = renewed.uploadState ?? "";
      console.warn(`[Win32] Upload renewal: attempt=${attempt}/${policy.renewalAttempts} state=${lastState} stateChanged=${stateChanged} reason=unchangedUri`);
    } catch (error) {
      if (!(error instanceof Win32UploadStateError) || error.uploadState !== policy.retryableRenewalState) {
        throw error;
      }
      lastState = error.uploadState;
      console.warn(
        `[Win32] Upload renewal: attempt=${attempt}/${policy.renewalAttempts} state=${lastState} stateChanged=${stateChanged}`
      );
    }
  }
  const { rejected, retryCounts } = describeRejection(rejection);
  throw new Win32UploadRenewalError(
    `${rejected} and Intune did not renew it. Last upload state '${lastState}' after ${policy.renewalAttempts} of ` +
      `${policy.renewalAttempts} renewal attempts (${retryCounts}, renewal cycle ${renewalCycle} of ${policy.renewalCyclesPerFile}).`,
    lastState,
    policy.renewalAttempts
  );
}

/** Sends the package, and after an Azure authorization failure renews the URL and sends the whole package again. */
async function uploadWithRenewal(
  client: GraphClient,
  contentFileEndpoint: string,
  uploadUri: string,
  content: Blob
): Promise<void> {
  let currentUploadUri = uploadUri;
  for (let renewalCycle = 1; ; renewalCycle += 1) {
    try {
      await uploadToAzureStorage(client, currentUploadUri, contentFileEndpoint, content);
      return;
    } catch (error) {
      if (!(error instanceof AzureUploadAuthorizationError)) throw error;
      const cycles = WIN32_UPLOAD_POLICY.renewalCyclesPerFile;
      if (renewalCycle > cycles) {
        const { rejected, retryCounts } = describeRejection(error.rejection);
        throw new Error(
          `${rejected} during ${error.rejection.operation} after ${cycles} of ${cycles} renewal cycles (${retryCounts}).`
        );
      }
      currentUploadUri = await renewUploadUri(client, contentFileEndpoint, currentUploadUri, error.rejection, renewalCycle);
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

export async function getWin32LobApps(client: GraphClient): Promise<Win32LobApp[]> {
  return client.getCollection<Win32LobApp>(
    `${APPS_ENDPOINT}?$filter=isof('microsoft.graph.win32LobApp')&$select=id,displayName,description,notes`,
    "beta"
  );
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
      !isStrictPrefix() ||
      (typeof found.displayName === "string" &&
        isWin32AppNameMatch(found.displayName, template.displayName) &&
        isOwnedWin32App(found as unknown as Win32LobApp))
  );
  try {
    const contentEndpoint = `${APPS_ENDPOINT}/${app.id}/microsoft.graph.win32LobApp/contentVersions`;
    const contentVersion = await client.postNoRetry<ContentVersion>(contentEndpoint, {}, "beta");
    // The content version is new and belongs to the app this run created, so every file in it is the run's own.
    const contentFile = await client.postNoRetry<ContentFile>(
      `${contentEndpoint}/${contentVersion.id}/files`,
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
    const contentFileEndpoint = `${contentEndpoint}/${contentVersion.id}/files/${contentFile.id}`;
    const uploadTarget = await waitForUploadState(client, contentFileEndpoint, "azureStorageUriRequestSuccess");
    if (!uploadTarget.azureStorageUri) {
      throw new Error("Intune did not provide an Azure Storage upload URI.");
    }

    await uploadWithRenewal(
      client,
      contentFileEndpoint,
      uploadTarget.azureStorageUri,
      packageFile.encryptedContent
    );
    await commitContentFile(client, contentFileEndpoint, packageFile.encryptionInfo);
    await waitForUploadState(client, contentFileEndpoint, "commitFileSuccess");
    await client.patch(
      `${APPS_ENDPOINT}/${app.id}`,
      { "@odata.type": "#microsoft.graph.win32LobApp", committedContentVersion: contentVersion.id },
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

/**
 * True when a tenant app has the name of a template, for the create and delete lookups. With the
 * default prefix the template name and its [IHD] variants match in any case. In strict prefix
 * mode only the exact template name matches, which has the run suffix ("7-Zip - [smokeweb]").
 */
export function isWin32AppNameMatch(appDisplayName: string, templateDisplayName: string): boolean {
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
    app["@odata.type"] === "#microsoft.graph.win32LobApp" &&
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
