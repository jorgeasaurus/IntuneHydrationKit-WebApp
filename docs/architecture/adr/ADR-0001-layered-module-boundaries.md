# ADR-0001: Layered Module Boundaries and Dependency Direction

- **Status**: Accepted
- **Date**: 2026-12-09

## Context

The codebase grew across `app/`, `components/`, `hooks/`, `lib/`, `templates/`, and `types/` without automated dependency checks. This caused a 9-file circular dependency loop across `lib/auth/`, `lib/graph/`, `lib/hydration/`, `lib/history/`, and `lib/templates/`, plus upward imports from `types/` into `lib/` and from `lib/graph/` into `lib/hydration/`.

## Decision

Enforce a strictly downward dependency hierarchy across all TypeScript source roots:

1. `types/` contains pure TypeScript contracts and static constants. It must not import `lib/`, `hooks/`, `components/`, or `app/`.
2. `templates/` contains static and generated catalog definitions. It must not import `lib/`, `hooks/`, `components/`, or `app/`.
3. `lib/utils/` contains framework-agnostic pure helpers. It must not import UI libraries, `lib/graph/`, `lib/hydration/`, `lib/auth/`, `hooks/`, `components/`, or `app/`.
4. `lib/auth/` owns MSAL authentication and session events. It must not import `lib/hydration/`, `lib/history/`, `lib/graph/`, `hooks/`, `components/`, or `app/`.
5. `lib/graph/` owns Microsoft Graph HTTP requests and API domain operations. Only `lib/graph/client.ts` may import `lib/auth/`. `lib/graph/` must not import `lib/hydration/`, `hooks/`, `components/`, or `app/`.
6. `lib/history/` and `lib/profiles/` own browser persistence models. They must not import `lib/hydration/executionStateStore.ts`, `lib/hydration/reporter.ts`, `hooks/`, `components/`, or `app/`.
7. `lib/hydration/` owns orchestration, payload preparation, and task execution. It must not import `hooks/`, `components/`, or `app/`.
8. `hooks/` and `components/` must not import `app/` or internal `lib/hydration/types.ts` (for UI components).
9. No circular dependencies are allowed anywhere in the source tree.

## Enforcement

`__tests__/unit/architecture/moduleBoundaries.test.ts` parses imports across `app/`, `components/`, `hooks/`, `lib/`, `templates/`, and `types/` and runs in `npm run test:run`.
