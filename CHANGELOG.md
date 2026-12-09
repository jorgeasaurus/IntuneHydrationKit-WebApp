# Changelog

All notable changes to the IntuneHydrationKit Web App will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **App attempts in the CSV report and the smoke results** - The CSV report has an `App Attempts` column, just before the last column `Created Object Portal URL`, so every earlier column keeps its position. It holds the app attempts of a Win32 app create, the apps that the create made, the published one included. It is empty for every other task, as the JSON and Markdown reports leave the attempts out. The smoke results file `smoke-results.json` (`smoke-results.v1`) has an optional `attempts` field on an item, with the same meaning. The field is written only for a Win32 app create that recorded its attempts, and the schema stays `smoke-results.v1`, so the module's classifier and compare, which ignore fields they do not read, need no change.
- **`[IHD]` display name prefix** - All created objects now get an `[IHD] ` prefix on their display name, matching the PowerShell module v0.5.0 behavior. Both prefix and description marker are used for safe delete detection.
- **Static groups** (5) - Assignment ring groups (Ring 0–3) and Autopilot Device Preparation group with static membership.
- **ESP profile** - Windows Enrollment Status Page configuration profile.
- **Device Preparation profile** - Windows Autopilot Device Preparation (user-driven) profile using Settings Catalog format.
- **VM device filters** (12) - Filters for Hyper-V, VMware, VirtualBox, Parallels, QEMU, Citrix, Nutanix, Azure VM, AWS, GCP, Oracle Cloud, and Generic Virtual Machine.
- **Platform-specific filters** - iOS (3), Android (3), and macOS (3) device filters.
- **Architecture device filters** - Windows x64/ARM64/x86 and macOS Apple Silicon/Intel filters using `device.cpuArchitecture`.
- **Enterprise Data Protection policies** - Level 1, 2, and 3 app protection policies for both Android and iOS.
- **Microsoft starter pack CA policies** (20) - Replaced generic CA001–CA013 policies with Microsoft-recommended conditional access policies including agent identity blocking, insider risk blocking, and phishing-resistant MFA.

### Changed

- **Faster delete checks and delete preview** - The fast delete path checks up to 8 tasks at the same time (`DELETE_RESOLVE_CONCURRENCY`) before it deletes. Each check reads the object again for the marker and reads its assignments, as before. A failed read still stops the delete of that task only. Tasks with the same name get the same objects as before, because the checks start in task order. The results keep task order. A preview does not wait between delete batches, because it sends no DELETE request. The live delete pacing does not change: 3 requests at the same time and 500 ms between batches. The console shows `[FastDelete] Resolved n/N` after each 50 checks. The smoke delete plan checks its would-delete tasks again with the same limit of 8.
- **Dynamic groups expanded** - 12 → 50 groups across 6 categories: OS (20), Autopilot (2), Ownership (2), Manufacturer (5), User (9), VM (12).
- **Device filters expanded** - 12 → 29 filters covering Windows, iOS, Android, macOS, and CPU architecture targeting.
- **Compliance policies replaced** - 10 generic policies → 8 platform-aligned policies matching PS project (Android FullyManaged basic/strict, Windows standard/custom, iOS basic/strict, macOS basic/strict). Linux excluded (Settings Catalog format).
- **App protection policies replaced** - 4 corporate/BYOD policies → 8 policies (basic Android/iOS + Level 1–3 Enterprise Data Protection for each platform).
- **Enrollment profiles replaced** - Removed Apple DEP profiles (not in PS project), updated Autopilot profiles to use `outOfBoxExperienceSetting` (singular), added `preprovisioningAllowed` and `hardwareHashExtractionEnabled` fields.
- **Conditional access policies replaced** - 13 generic → 20 Microsoft starter pack policies, all created in disabled state.
- **Template metadata counts updated** - Groups 47→55, compliance 10→8, app protection 10→8, enrollment 3→4.
- **Template loader** - Cache version bumped to 16, all fetch functions apply `[IHD]` prefix to `displayName`, fixed notification loader to reference `First-Warning.json`.
- **All JSON template files** in `public/IntuneTemplates/` synced from PowerShell project v0.5.0.

### Removed

- Apple DEP enrollment profiles (iOS/macOS) - not present in the PowerShell project.
- Secure account recovery with identity verification - requires tenant authorization for the AccountRecovery private preview.
- Generic CA001–CA013 conditional access policy templates.
- Old compliance policy names (e.g., "Windows 10 - Security Baseline") replaced by PS-aligned names.

### Fixed

- **Win32 app lookup without isof()** - Delete mode, create mode, and the smoke delete plan now find the Win32 apps that the kit created. The app list no longer uses a server-side `isof()` filter, because that list did not show new apps in a live run. The app reads the full `mobileApps` list with the same properties and keeps only `#microsoft.graph.win32LobApp` apps. An app of a different type, or an app without a type, is not a create conflict and is not deleted. All lookups match names and markers through one function. A test makes sure that each app that create sends is an app that delete finds. Each list and lookup read writes a log line with names and counts only.
- **Win32 content upload retry and new app attempts** - When Azure Storage rejects a Win32 package upload with 403 `AuthenticationFailed`, the `/api/win32-upload` relay sends the same request again on the same URL, up to 5 times, after waits of 2, 4, 8, 16 and 16 seconds. The waits apply to each block upload and to the block-list commit. When all of them also fail, the app asks Intune one time to renew the upload URL, and then sends the package again on the renewed URL. When Intune refuses the renewal (HTTP 400 "SAS renewal can not be started"), reports a failed or timed-out renewal, gives the rejected URL again, or when Azure also rejects the renewed URL, or when Intune refuses the content version (HTTP 400 "The mobile app content cannot be updated before the first content version is committed"), the app deletes the app. It reads the app before the delete. After the delete, it waits until a read of the app gives not-found and the app list does not have it, and then creates a new app with the same name, markers and settings and sends the package again from the start, up to 3 apps. The app does not make a second content version on the same app and does not delete a content version, because Intune refuses both. When the app could not be read before its delete, or is still in the tenant after 60 seconds, no new app is created and the error says why. When the app cannot be deleted, no new app is created, as before. When all apps fail, the error names the outcome of each attempt, with the same text as the PowerShell module. Each failed attempt writes the warning `[Win32] App attempt: attempt=1/3 reason=renewalRefused appCleanup=deleted`. The JSON and Markdown reports give the app attempts of each Win32 app create. The Graph client does not retry either of the two 400s. The relay log gives the Azure error code, a closed reason from the Azure error detail (`signedIdentifierNotFound` for "SAS identifier cannot be found", `signatureMismatch`, `timeWindow`, or `other`), the number of same-URL retries already sent, and the host, `sv`, `st`, `se`, `sp`, seconds to expiry, and the sorted names of the query parameters of the upload URL. The log never gives the signature, the full URL, or a query value. For a rejected URL, the relay response to the browser also gives the operation, the Azure status, the Azure error code, and the number of same-URL retries. It gives no URL, SAS field, or Azure response text. When a same-URL retry succeeds, the relay logs a warning with `recovered=true`, the number of same-URL retries, the seconds from the first 403 to the success, the last closed reason, the host, and the SAS parameter names. The relay function can run for up to 300 seconds (`maxDuration`), so that a one-block package can wait the full backoff on the block upload and on the commit. The attempt counts, the waits, and the two 400 texts come from the `win32Upload` policy of the module through `templates/generated/moduleContract.json`.
- **Owner of the Autopilot device preparation group** - The `Windows Autopilot device preparation` group now gets the Intune Provisioning Client service principal as an owner. The app sets the owner in the request that creates the group. When the app cannot create the service principal, it reads the service principal again before it continues without the owner. When Microsoft Graph refuses that request, the app creates the group without the owner and adds the owner afterwards. When the owner cannot be added, the group is reported as created with a warning.
- **Landing page hydration error with reduced motion** - When the browser requests reduced motion, the home page no longer shows React error #418. The animated counter now renders the server value in the first client render. It shows the final value after mount.
