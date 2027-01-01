# ADR-0004: Unified Policy Payload Builders and Parallel Delete Separation

- **Status**: Accepted
- **Date**: 2026-12-09

## Context

`lib/hydration/batchExecutor.ts` exceeded 1,500 lines and handled two unrelated jobs: `$batch` create execution and parallel delete execution. Its create builders duplicated policy cleaning logic from `lib/hydration/policyCreators.ts` and drifted on CIS metadata removal, V2 compliance setting cleaning, and `name`/`displayName` normalization. In `policyCreators.ts`, baseline and CIS V1 compliance creators omitted `addHydrationMarker()`.

## Decision

1. Export pure payload builders from `lib/hydration/policyCreators.ts` (`buildSettingsCatalogPayload`, `buildDeviceConfigurationPayload`, `buildDriverUpdateProfilePayload`, `buildBaselineCompliancePayload`, `buildCISCompliancePayload`, `buildCISGroupPolicyConfigurationPayload`, `buildCISSecurityIntentPayload`, `buildV2CompliancePayload`, `buildCISDeviceConfigurationPayload`). Add `addHydrationMarker()` to baseline and CIS V1 compliance payloads.
2. Reuse those policy builders in `lib/hydration/batchExecutor.ts`. Keep existing group/filter marker separator behavior until PC-06 decides whether to unify it.
3. Extract `executeDeletesInParallel` into `lib/hydration/parallelDelete.ts`. Move shared `emitStatus`, `markPreparedTasksCancelled`, and `markPendingTasksCancelled` into `lib/hydration/utils.ts`.
4. Route `baselineTask.ts` through `getOIBPolicyType(template) ?? detectCISPolicyType(template)`, and honor `sleepWithExecutionControl` and `RunCancelledError` across task executors. The unreachable `Unsupported` CIS policy type was later removed; `detectCISPolicyType` returns `SecurityIntent`, `GroupPolicyConfiguration`, `DeviceConfiguration`, `V2Compliance`, `V1Compliance`, or `SettingsCatalog`.

## Consequences

- Batch and sequential create paths send identical cleaned payloads.
- `batchExecutor.ts` owns `$batch` creation only; `parallelDelete.ts` owns parallel deletion.
