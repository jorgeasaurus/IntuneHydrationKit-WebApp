# Optimization Task Pool

Status values: `pending`, `in_progress`, `done`, `deferred`, `pending_confirmation`.

## Active High-Value Tasks

| ID | Batch | Status | Summary |
|---|---|---|---|
| T-01 | 1 | done | Decouple sign-out cleanup from `lib/auth/authUtils.ts` with `lib/auth/sessionEvents.ts` to remove all 15 circular dependencies. |
| T-02 | 1 | done | Fix layer violations: move `AutopilotBrandingCustomization` to `types/`, move `DEFAULT_SCOPE_TAG_IDS` to `lib/graph/`, fix `import type` in `lib/hydration/types.ts`, decouple `engine.ts` from `executionStateStore.ts`, decouple `runHistory.ts` from hydration internals. |
| T-03 | 1 | done | Move `RECENT_WIN32_APPS_STORAGE_KEY` and `INACTIVITY_SIGN_OUT_NOTICE_KEY` to `lib/storageKeys.ts`, scope recent Win32 app hints by `tenantId`, clear them at sign-out, preserve them on same-tenant new hydration, and remove the dead `intune-hydration-templates-` scan. |
| T-04 | 1 | done | Add automated architecture boundary tests in `__tests__/unit/architecture/moduleBoundaries.test.ts` (cycles, layer rules, storage keys, CSP-safe Zod, legacy API bans). |
| T-05 | 2 | done | Delete dead code (`validationProgress.ts`, unreachable `engine.ts` and `cisBaselineTask.ts` branches, unused `CATEGORY_ENDPOINTS`, dead types `LicenseCheck`/`GraphError`/`DeletionResult`, `postNoRetry` alias, `engine.ts` re-exports, `pauseActiveExecution`, `clearRunHistory`). |
| T-06 | 2 | done | Unify shared utilities: canonical `formatDuration`, `isQuotaError`, `utf8ToBase64` in `compliance.ts`, `isNotFoundError` in `win32AppTask.ts`, and `downloadReport` in `useDashboardRun.ts`. |
| T-07 | 3 | done | Extract `lib/win32/uploadContract.ts` and `lib/graph/graphError.ts`, route `win32Apps.ts` token/wait through `GraphClient`, harden `appProtection.ts`/`enrollment.ts`/`notifications.ts` error handling, stop mutating inputs in `groups.ts`/`filters.ts`, remove shadowed CA types in `conditionalAccessP2.ts`, deduplicate PowerShell WinGet locator in `wingetScripts.ts`. |
| T-08 | 4 | done | Unify policy payload builders in `policyCreators.ts` and `batchExecutor.ts`, extract `parallelDelete.ts`, normalize `baselineTask.ts` (including explicit `Unsupported` case), `cisBaselineTask.ts`, `createdObject.ts`, `sleepWithExecutionControl`, and `RunCancelledError` propagation. |
| T-09 | 5 | done | Centralize execution phase predicates in `executionStateStore.ts`, replace duplicate terminal record write in `useDashboardRun.ts` with `persistTerminalRecord` (building the terminal record once), and move `ActivityMessage` to `types/hydration.ts`. |
| T-10 | 6 | done | Derive starter Win32 apps from `wingetApps.json`, unify `TEMPLATE_DOCUMENTATION_CATEGORY_ORDER` with `TASK_CATEGORIES`, deduplicate `lib/templates/loader.ts`, share CLI/contract helpers in `scripts/lib/templateCatalog.js`, move `settingsSummary.ts` and `presentation.ts` to `lib/templates/`, move `clipboard.ts` to `components/templates/`, and decompose `TemplateCatalogPage.tsx`. |
| T-11 | 7 | done | Extract `useActiveAccount`, `useSignInAction`, and `<MicrosoftLogo>`; preserve Radix exit animation in `SettingsModal`; use Radix `onOpenAutoFocus` in `ConfirmDialog`; remove `TenantConfig` shadow-state effect and stale 5-cloud map in `ReviewConfirm`; fix `useTargetSelectionBulkActions` async races; optimize `ResultsSummary.tsx`. |
| T-12 | 8 | done | Extend ESLint coverage to `scripts` and `templates`, run independent code review and React Doctor on `origin/main..HEAD`, increment website version (`2.6.117` -> `2.6.118`), and pass full verification (`generate:templates`, `type-check`, `lint`, `test:run`, `build`). |

## Pending Confirmation (Requires Product Decision or Breaking Contract Review)

| ID | Area | Decision Needed |
|---|---|---|
| PC-01 | `lib/templates/serverCatalog.ts` + `app/templates/page.tsx` | Passing pre-indexed server catalog data from `app/templates/page.tsx` to `TemplateCatalogPage` removes ~50 browser fetches on `/templates`, but changes static HTML payload size and client-loading UX. |
| PC-02 | `lib/templates/catalog.ts` vs `components/wizard/targetSelectionModel.ts` | Platform classification rules differ between `/templates` (includes `"Identity"` and `"cloud pc"`) and the Wizard (maps Dell/HP/Lenovo/Surface to Windows). Confirm whether both views should use identical rules. |
| PC-03 | `lib/graph/prerequisites.ts` (`checkPermissions`) + `types/prerequisites.ts` (`REQUIRED_GRAPH_SCOPES`) | `checkPermissions()` has zero production callers and runs only in unit tests and `moduleParity.test.ts`. Confirm whether to delete it or keep it for future use. |
| PC-04 | `components/wizard/OperationMode.tsx` and Target Selection draft model | Wizard steps 2 and 3 commit edits only when the user clicks Continue. Sidebar navigation discards unsaved step edits. Confirm whether edits should write to `WizardContext` immediately. |
| PC-05 | `lib/hydration/conflicts.ts` and `lib/hydration/drift/scan.ts` | Conflict checks report `enrollment`, `win32Apps`, `cisBaseline`, and `notification` as unchecked with a named reason, and `remediations`, `windowsUpdates`, and `cloudPki` as unchecked (`This category is not checked here.`). Drift scans exclude all seven categories entirely, so they do not appear in the drift report. Expanding coverage changes product behavior. |
| PC-06 | `lib/utils/hydrationMarker.ts` and `lib/graph/enrollment.ts` | Most objects use the `" - "` marker separator. All enrollment profiles (Autopilot, ESP, Apple ADE, and device preparation) use a plain space. Autopilot deployment profiles require this because Graph rejects hyphens in those descriptions. Confirm whether the other enrollment profiles should switch to the default separator. |
