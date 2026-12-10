# Architecture Governance Progress Log

Worktree: `/tmp/ihk-arch-governance`
Branch: `refactor/architecture-governance` (from `origin/main` at `4c8dd0f`, version `2.6.117`)

## Baseline (2026-12-09)

- `npm run type-check`: PASS
- `npm run lint`: PASS
- `npm run test:run`: PASS (186 test files, 1,837 passed, 5 skipped)
- Architecture metrics:
  - Source files (`app`, `components`, `hooks`, `lib`, `templates`, `types`): 225 TS/TSX files
  - Circular dependency SCCs: 1 (9 files, 15 cycles)
  - Layer violations: 5 cross-layer seams
  - Orphan source files: 1 (`lib/hydration/validationProgress.ts`)
  - Unregistered tenant `sessionStorage` keys: 1 (`intune-hydration-recent-win32-apps`, unscoped by tenant, not cleared at sign-out)
  - `TemplateCatalogPage.tsx`: 983 LOC (3 `oxlint-disable` suppressions)
  - `batchExecutor.ts`: 1,574 LOC

## Completed Batches

- **Batch 0**: Created architecture map ([ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md)), task pool ([TASK_POOL.md](TASK_POOL.md)), progress log ([PROGRESS.md](PROGRESS.md)), and ADR-0001 ([ADR-0001-layered-module-boundaries.md](adr/ADR-0001-layered-module-boundaries.md)).
- **Batch 1**: Removed all 15 circular dependencies, fixed 5 layer violations, scoped Win32 `sessionStorage` hints by `tenantId`, preserved same-tenant hints on "Start New Hydration", added `TENANT_SESSION_STORAGE_KEYS`, deleted unused `pauseActiveExecution` and `clearRunHistory`, recorded ADR-0002 ([ADR-0002-sign-out-session-cleanup.md](adr/ADR-0002-sign-out-session-cleanup.md)), and added `__tests__/unit/architecture/moduleBoundaries.test.ts`.
- **Batch 2**: Deleted dead code (`validationProgress.ts`, unreachable `engine.ts`/`cisBaselineTask.ts` branches, unused `CATEGORY_ENDPOINTS`, dead types `LicenseCheck`/`GraphError`/`DeletionResult`, `postNoRetry` alias, `engine.ts` re-exports); unified `formatDuration`, `isQuotaError`, `isNotFoundError`, `utf8ToBase64`, and `downloadReport`.
- **Batch 3**: Extracted `lib/win32/uploadContract.ts` and `lib/graph/graphError.ts`; routed `win32Apps.ts` token acquisition and waits through `GraphClient`; hardened `app/api/win32-upload/route.ts`, `appProtection.ts`, `enrollment.ts`, and `notifications.ts` error handling; removed input mutation in `groups.ts` and `filters.ts`, shadowed CA types in `conditionalAccessP2.ts`, and duplicated PowerShell WinGet locator code in `wingetScripts.ts`; recorded ADR-0003 ([ADR-0003-graph-client-and-win32-contract.md](adr/ADR-0003-graph-client-and-win32-contract.md)).
- **Batch 4**: Unified Intune policy payload builders in `lib/hydration/policyCreators.ts` and `lib/hydration/batchExecutor.ts`; extracted `lib/hydration/parallelDelete.ts` (reducing `batchExecutor.ts` from 1,574 LOC to 1,272 LOC); unified `baselineTask.ts` routing (with explicit `Unsupported` branch), `cisBaselineTask.ts`, and `createdObject.ts` lookups; honored `sleepWithExecutionControl` and `RunCancelledError`; recorded ADR-0004 ([ADR-0004-unified-policy-payloads-and-parallel-delete.md](adr/ADR-0004-unified-policy-payloads-and-parallel-delete.md)).
- **Batch 5**: Centralized execution phase predicates (`isActiveExecutionPhase`, `isWorkingExecutionPhase`, `isRunningExecutionPhase`) in `lib/hydration/executionStateStore.ts`; replaced duplicate terminal record write in `useDashboardRun.ts` with quota-safe `persistTerminalRecord` from `runCheckpoint.ts`; moved `ActivityMessage` to `types/hydration.ts`; recorded ADR-0005 ([ADR-0005-execution-store-and-persistence.md](adr/ADR-0005-execution-store-and-persistence.md)).
- **Batch 6**: Derived starter Win32 apps in `templates/win32Apps.ts` from `templates/wingetApps.json`, unified `TEMPLATE_DOCUMENTATION_CATEGORY_ORDER` with `TASK_CATEGORIES`, deduplicated `lib/templates/loader.ts` fetchers and enrollment paths, shared `readCliOption` and `MODULE_CONTRACT_FILE` in `scripts/lib/templateCatalog.js`, moved `settingsSummary.ts` and `presentation.ts` to `lib/templates/`, moved `clipboard.ts` to `components/templates/`, and decomposed `TemplateCatalogPage.tsx` (983 LOC -> 480 LOC + 3 focused components, 0 `oxlint-disable` suppressions).
- **Batch 7**: Extracted `hooks/useActiveAccount.ts`, `hooks/useSignInAction.ts`, and `components/MicrosoftLogo.tsx`; preserved Radix exit transitions in `SettingsModal.tsx` without parent `key` hacks; switched `ConfirmDialog.tsx` to Radix `onOpenAutoFocus`; removed the `TenantConfig.tsx` shadow-state effect and stale 5-cloud map in `ReviewConfirm.tsx`; fixed async selection races in `useTargetSelectionBulkActions.ts`; optimized `ResultsSummary.tsx` outcome counting.
- **Batch 8**: Extended ESLint coverage to `templates` and `scripts` (with CommonJS rule override for `scripts/**/*.js`), incremented website version (`2.6.117` -> `2.6.118`), and verified full build, tests, and React Doctor against `origin/main`.

## Final Verification (Post-Governance on `origin/main`)

- Circular dependency SCCs: **0** (down from 1 SCC / 15 cycles)
- Cross-layer boundary violations: **0** (down from 5)
- `TemplateCatalogPage.tsx`: **480 LOC, 0 `oxlint-disable` suppressions** (down from 983 LOC, 3 suppressions)
- `batchExecutor.ts`: **1,272 LOC** (parallel delete separated into `parallelDelete.ts`, 245 LOC)
- `npm run generate:templates`: **PASS** (`Generated template files are current.`)
- `npm run type-check`: **PASS** (0 errors)
- `npm run lint` (`app components lib hooks types templates scripts e2e`): **PASS** (0 errors, 0 warnings)
- `npm run test:run`: **PASS** (189 test files, 1,843 passed, 5 skipped)
- `npx react-doctor@latest --scope changed --base origin/main --blocking warning`: **PASS** (Score 91/100, 0 issues across 126 changed files)
- `npm run build`: **PASS** (clean production build)
