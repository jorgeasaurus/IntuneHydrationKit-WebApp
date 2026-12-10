# ADR-0005: Execution Store Phase Predicates and Terminal Persistence

- **Status**: Accepted
- **Date**: 2026-12-09

## Context

Six files repeated execution phase checks against `"idle"`, `"building"`, `"running"`, `"paused"`, `"cancelling"`, and `"completed"`. In addition, `hooks/useDashboardRun.ts` duplicated the terminal `ExecutionRecord` persistence logic from `lib/hydration/runCheckpoint.ts` without storage quota error guards. Finally, UI components imported `ActivityMessage` from internal `lib/hydration/types.ts`.

## Decision

1. Export `ExecutionPhase` and three canonical predicates from `lib/hydration/executionStateStore.ts`: `isActiveExecutionPhase`, `isWorkingExecutionPhase`, and `isRunningExecutionPhase`. Replace all inline phase sets and comparisons with these helpers.
2. Export quota-safe `persistTerminalRecord` from `lib/hydration/runCheckpoint.ts` and call it from both `startRunCheckpoints` and `hooks/useDashboardRun.ts`.
3. Move `ACTIVITY_MESSAGE_TYPES`, `ActivityMessageType`, and `ActivityMessage` into `types/hydration.ts`.

## Enforcement

`__tests__/unit/architecture/moduleBoundaries.test.ts` fails if any `components/*` file imports `lib/hydration/types.ts`.
