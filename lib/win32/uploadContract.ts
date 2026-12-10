/**
 * Shared contract between the browser Win32 upload client and the /api/win32-upload relay route.
 */
export const WIN32_UPLOAD_RELAY_PATH = "/api/win32-upload";
export const WIN32_CONTENT_FILE_ENDPOINT_HEADER = "x-intune-content-file-endpoint";
export const WIN32_UPLOAD_URL_HEADER = "x-intune-upload-url";

/**
 * Maximum Win32 package size accepted by /api/win32-upload.
 * Vercel Functions reject request bodies larger than 4.5 MB.
 */
export const MAX_WIN32_UPLOAD_BYTES = 4 * 1024 * 1024;

/** Error code returned by /api/win32-upload when Azure rejects the signed upload URL. */
export const AZURE_STORAGE_AUTHORIZATION_FAILED_CODE = "azureStorageAuthorizationFailed";
