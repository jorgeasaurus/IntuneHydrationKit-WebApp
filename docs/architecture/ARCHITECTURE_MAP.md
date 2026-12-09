# Architecture Map and Entropy Baseline

Baseline commit: `4c8dd0f` (`origin/main`, version `2.6.117`).
Target branch: `refactor/architecture-governance`.

## 1. System Architecture Overview

IntuneHydrationKit WebApp is a Next.js 15 App Router web application. Operators sign in with Microsoft Entra ID through MSAL React (`@azure/msal-browser`, `@azure/msal-react`). The browser runs Microsoft Intune configuration tasks directly against Microsoft Graph API. One server route (`app/api/win32-upload/route.ts`) relays encrypted Win32 `.intunewin` packages to Azure Blob Storage after it verifies the caller token and upload URL with Microsoft Graph.

### Target Layer Dependency Direction

Dependencies flow downward only. Upper layers import lower layers. Lower layers must not import upper layers. The codebase must have zero circular dependencies.

```
app/ (Next.js routes, layouts, metadata, API relay)
  -> components/ (UI presentation and feature views)
  -> hooks/ (React state, lifecycle, and MSAL hooks)
  -> lib/ (Domain logic, Graph client, templates, persistence, auth)
       lib/hydration/  -> lib/graph/, lib/templates/, lib/win32/, lib/winget/, lib/utils/, lib/config/
       lib/history/    -> lib/utils/, types/
       lib/profiles/   -> lib/utils/, types/
       lib/templates/  -> lib/utils/, templates/, types/
       lib/win32/      -> lib/winget/, lib/utils/, types/
       lib/graph/      -> lib/auth/ (client.ts only), lib/utils/, types/
       lib/auth/       -> lib/storageKeys, types/
       lib/utils/      -> types/
  -> templates/ (Static and generated template catalogs)
  -> types/ (Pure TypeScript domain contracts; zero imports from lib/, hooks/, components/, app/)
```

## 2. Baseline Dependency Graph Findings (`4c8dd0f`)

- **Circular dependencies**: 1 strongly connected component of 9 files (15 cycle paths).
  - Root cause: `lib/auth/authUtils.ts` imports `lib/hydration/executionRecord.ts`, `lib/hydration/executionStateStore.ts`, and `lib/history/runHistory.ts` to clear session state at sign-out. Meanwhile, `lib/graph/client.ts` and `lib/graph/win32Apps.ts` import `lib/auth/authUtils.ts`, and `lib/hydration/types.ts` imports `lib/graph/*` and `lib/templates/loader.ts`.
- **Layer violations**:
  - `types/hydration.ts` -> `lib/win32/autopilotBrandingConfig.ts`
  - `lib/graph/appProtection.ts` -> `lib/hydration/cleaners.ts`
  - `lib/graph/win32Apps.ts` -> `lib/auth/authUtils.ts`
  - `lib/history/runHistory.ts` -> `lib/hydration/executionStateStore.ts`, `lib/hydration/reporter.ts`
  - `lib/hydration/engine.ts` -> `lib/hydration/executionStateStore.ts`
- **Orphan and dead code**:
  - `lib/hydration/validationProgress.ts` (zero production callers, zero tests)
  - `LicenseCheck` in `types/hydration.ts`, `GraphError` and `DeletionResult` in `types/graph.ts`
  - `postNoRetry` alias in `lib/graph/client.ts`
  - Unreachable `stopOnFirstError` branches in `lib/hydration/engine.ts`
  - Unreachable `devicemanagementintent` branch in `lib/hydration/taskExecutors/cisBaselineTask.ts`
  - Unused `CATEGORY_ENDPOINTS` keys in `lib/hydration/batchExecutor.ts`

## 3. State Ownership Map

| State Domain | Owner | Persistence | Baseline Entropy |
|---|---|---|---|
| Auth session | `MsalProvider` + `lib/auth/authUtils.ts` | MSAL `sessionStorage`, `auth-inactivity-sign-out:v1` | Seven files repeat active-account lookup; `app/wizard/page.tsx` reads `accounts[0]`. |
| Wizard draft | `WizardProvider` (`hooks/useWizardState.tsx`) | In-memory React Context | `TenantConfig` mirrors wizard state in a local shadow effect. |
| Target selection | Six hooks under `components/wizard/useTargetSelection*.ts` | Committed to `WizardProvider` on submit | Async stale-closure races in bulk actions (`handleSelectAll`, `handleDeselectAll`, `togglePlatformFilter`). |
| Execution state | `lib/hydration/executionStateStore.ts` | Checkpoints + terminal record in `sessionStorage` | Six files repeat phase predicates; `runCheckpoint.ts` and `useDashboardRun.ts` duplicate terminal writes. |
| Recent Win32 apps | `lib/hydration/taskExecutors/win32AppTask.ts` | `sessionStorage` (`intune-hydration-recent-win32-apps`) | Missing from `lib/storageKeys.ts`, unscoped by tenant, and never cleared at sign-out. |
| Run history | `lib/history/runHistory.ts` + `hooks/useRunHistory*.ts` | `sessionStorage` (`run-history:v1`, `run-history-pending:v1`) | `runHistory.ts` imports hydration internals. |
| App settings | `SettingsProvider` (`hooks/useSettings.tsx`) | `localStorage` (`app-settings:v1`) | `SettingsModal` relies on parent `key` remount hacks to reset its draft state. |
| Scope profiles | `lib/profiles/scopeProfiles.ts` + `hooks/useScopeProfiles.ts` | `localStorage` (`scope-profiles:v1`) | Duplicates `isQuotaError` with `runHistory.ts`. |

## 4. Duplicate Implementation Inventory

1. **Policy payload building and routing**: `batchExecutor.ts` duplicates `policyCreators.ts`, `existingObjects.ts`, and `taskExecutors/*` with drift in CIS metadata cleaning, V2 compliance cleaning, and hydration markers.
2. **Duration formatting**: Five copies (`runHistoryFormat.ts`, `reporter.ts`, `ResultsSummary.tsx`, `ExecutionControls.tsx`, `TaskRow.tsx`).
3. **Win32 upload relay contract**: Four MiB limit, header names, and authorization error code repeat across `lib/graph/win32Apps.ts`, `lib/win32/intuneWinWriter.ts`, and `app/api/win32-upload/route.ts`.
4. **Graph error parsing**: `lib/graph/client.ts` and `lib/graph/batch.ts` duplicate response error parsing.
5. **Template catalog metadata and helpers**: Starter Win32 apps duplicate `wingetApps.json`; `TemplateCatalogPage.tsx` (983 LOC) duplicates presentation helpers with `TemplateDetailPage.tsx`.
6. **UI utilities**: Duplicate file download in `useDashboardRun.ts`, duplicate sign-in action and Microsoft SVG logo, duplicate `isQuotaError`, and duplicate `isNotFoundError`.

## 5. Production Constraints

- CSP blocks `eval` in production. Every Zod import must go through `lib/utils/zod.ts`.
- `scripts/sync-templates.js`, `scripts/check-template-parity.js`, `scripts/generate-template-catalog.js`, and `scripts/lib/templateCatalog.js` must stay zero-dependency CommonJS. `.github/workflows/sync-templates.yml` runs them without `npm ci`.
- `npm run build` runs `prebuild` (`generate-template-catalog.js`). It must produce zero diff on committed generated files.
- `npm run check:templates` and `__tests__/unit/parity/moduleParity.test.ts` enforce parity with the PowerShell module.
- `public/winget-versions.json` must remain deterministic with zero timestamps.
- Pull requests must increment `version` in `package.json` and `package-lock.json`.

## 6. Post-Governance State (Batches 0-8)

- **Cycles and layer boundaries**: Zero circular dependencies and zero layer violations. `__tests__/unit/architecture/moduleBoundaries.test.ts` enforces acyclic imports, downward layers, `lib/graph/client.ts` as the only `lib/graph/` auth importer, `lib/utils/zod.ts` as the only direct `zod` importer, centralized storage keys in `lib/storageKeys.ts`, no `components/` imports of `lib/hydration/types.ts`, and bans on `postNoRetry` and `btoa(unescape(...))`.
- **Canonical domain contracts**: `types/win32.ts` owns Autopilot Branding types, `types/hydration.ts` owns `ActivityMessage`, `lib/win32/uploadContract.ts` owns the `/api/win32-upload` contract, `lib/graph/graphError.ts` owns Graph error parsing, `lib/hydration/policyCreators.ts` owns Intune policy payload builders, and `lib/hydration/executionStateStore.ts` owns execution phase predicates.
- **UI and templates**: `TemplateCatalogPage.tsx` splits into four focused modules with zero `oxlint-disable` suppressions; `hooks/useActiveAccount.ts` and `hooks/useSignInAction.ts` centralize MSAL account and sign-in state; `SettingsModal.tsx` and `ConfirmDialog.tsx` rely on Radix primitives without parent `key` hacks.
- **Pending product decisions**: Six items (`PC-01` through `PC-06`) stay recorded in [TASK_POOL.md](TASK_POOL.md).
