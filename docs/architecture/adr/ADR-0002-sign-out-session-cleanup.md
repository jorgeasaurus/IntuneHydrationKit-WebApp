# ADR-0002: Event-Driven Sign-Out Cleanup and Tenant Session Storage Registry

- **Status**: Accepted
- **Date**: 2026-12-09

## Context

`lib/auth/authUtils.ts` previously imported `clearHydrationSession`, `resetExecutionSession`, and `clearRunHistory` from `lib/hydration/` and `lib/history/`. Graph and hydration modules depend on `lib/auth/authUtils.ts` for access tokens. Those upward imports created a 9-file circular dependency loop.

In addition, `lib/hydration/taskExecutors/win32AppTask.ts` stored recent Win32 app IDs in `sessionStorage` under an unregistered key without tenant scoping and never cleared that key at sign-out.

## Decision

1. Register every browser storage key in `lib/storageKeys.ts`. Export `TENANT_SESSION_STORAGE_KEYS` for all tenant-scoped `sessionStorage` keys (`EXECUTION_RECORD_STORAGE_KEY`, `RUN_HISTORY_STORAGE_KEY`, `RUN_HISTORY_PENDING_STORAGE_KEY`, `RECENT_WIN32_APPS_STORAGE_KEY`).
2. `lib/auth/authUtils.ts` clears every key in `TENANT_SESSION_STORAGE_KEYS` and calls `notifySignOut()` from `lib/auth/sessionEvents.ts`. It does not import `lib/hydration/` or `lib/history/`.
3. `lib/hydration/executionStateStore.ts` subscribes `resetExecutionSession` to `subscribeSignOut()`.
4. `lib/hydration/taskExecutors/win32AppTask.ts` keys recent Win32 app hints by `${tenantId}:${displayName}` under `RECENT_WIN32_APPS_STORAGE_KEY`. Same-tenant "Start New Hydration" clears only `EXECUTION_RECORD_STORAGE_KEY` so recent Win32 visibility hints stay intact; sign-out and foreign-owner cleanup clear all tenant keys.

## Consequences

- All 15 circular dependencies disappear.
- Adding a new tenant-scoped `sessionStorage` key requires one entry in `TENANT_SESSION_STORAGE_KEYS`.
- `__tests__/unit/architecture/moduleBoundaries.test.ts` blocks hardcoded storage keys outside `lib/storageKeys.ts`.
