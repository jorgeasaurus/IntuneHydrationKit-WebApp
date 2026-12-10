# ADR-0003: Graph Client Token Boundary, Shared Error Parsing, and Win32 Upload Contract

- **Status**: Accepted
- **Date**: 2026-12-09

## Context

`lib/graph/client.ts` and `lib/graph/batch.ts` parsed Microsoft Graph error payloads separately. `lib/graph/win32Apps.ts` imported `getAccessToken` directly from `lib/auth/authUtils.ts`, bypassing `GraphClient` account assertions for MSAL runs. The `/api/win32-upload` route, `lib/graph/win32Apps.ts`, and `lib/win32/intuneWinWriter.ts` each defined separate copies of upload headers, size limits, and the Azure authorization error code.

## Decision

1. Centralize Microsoft Graph and Intune error body parsing in `lib/graph/graphError.ts` (`parseGraphErrorBody`) and use it in both `lib/graph/client.ts` and `lib/graph/batch.ts`.
2. Centralize the Win32 upload relay contract (`WIN32_UPLOAD_RELAY_PATH`, `WIN32_CONTENT_FILE_ENDPOINT_HEADER`, `WIN32_UPLOAD_URL_HEADER`, `MAX_WIN32_UPLOAD_BYTES`, `AZURE_STORAGE_AUTHORIZATION_FAILED_CODE`) in `lib/win32/uploadContract.ts`. Remove the duplicate constant from `lib/win32/intuneWinWriter.ts`.
3. Route Win32 upload token acquisition and polling waits through `GraphClient.getAccessToken()` and `GraphClient.wait()`. Remove direct `lib/auth/` imports from all non-client `lib/graph/` modules.
4. Harden `app/api/win32-upload/route.ts` to skip retries on non-429 4xx responses and honor `Retry-After` on 429 and 503 responses.
5. Make `buildGroupCreateBody` and `buildFilterCreateBody` return new objects instead of mutating caller inputs.

## Enforcement

`__tests__/unit/architecture/moduleBoundaries.test.ts` fails if any `lib/graph/*` file other than `lib/graph/client.ts` imports `lib/auth/*`.
