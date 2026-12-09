# Smoke runner

`run-smoke.ts` runs one phase of one slice of the weekly dev-tenant smoke test. It uses the engine of the app (`buildTaskQueueAsync`, then `executeTasks`, the same calls as `hooks/useHydrationExecution.tsx`) in Node, with an app-only token and the strict run prefix `[smokeweb] `. The workflow `tenant-smoke.yml` in the PowerShell module repository calls it. CI does not run the CLI. `__tests__/unit/scripts/smoke.test.ts` runs the offline mode through `runSmoke` with one CIS template of each policy type; `SMOKE_FULL_CIS=1 npx vitest run __tests__/unit/scripts/smoke.test.ts` also runs the full CIS catalog.

## Command

```bash
npm run smoke -- --mode <offline|dry-run|live> --slice <core|apps|cis> \
  --phase <create|delete-plan|delete> --out <dir> [--prefix "[smokeweb] "] [--state <file>]
```

| Flag | Values |
|---|---|
| `--mode` | `offline`: an in-process fake Graph, no credential. `dry-run`: the tenant, GET requests only. `live`: the tenant, create and delete. |
| `--slice` | `core`: groups, filters, compliance, app protection, Conditional Access, enrollment, notification, OpenIntuneBaseline. `apps`: all 20 Win32 apps (4 starter WinGet apps, Autopilot Branding, the 15 opt-in WinGet apps). `cis`: all CIS baselines. |
| `--phase` | `create`, `delete-plan` (a preview of the delete), `delete`. |
| `--out` | Output folder. The runner makes it. |
| `--prefix` | Run prefix, default `[smokeweb] `. A bracketed tag and one space. `[IHD] ` is refused. |
| `--state` | Offline only: the fake tenant file. Default: `fake-tenant.json` in the parent folder of `--out`. |

The default tag has no hyphen because Graph rejects an Autopilot deployment profile whose name or description has one. A run with a hyphenated prefix fails that task before the request.

Environment for `dry-run` and `live`: `SMOKE_GRAPH_TOKEN` (app-only Graph token), `EXPECTED_TENANT_ID`, `SMOKE_CLIENT_ID`. `offline` needs none. `SMOKE_TOOL_SHA` (or else `GITHUB_SHA`) becomes `toolSha`. In the module workflow `GITHUB_SHA` is the module commit, so set `SMOKE_TOOL_SHA` to the web app commit.

## What the runner does

1. The tenant guard, before any other Graph request. The token payload must have `tid` = `EXPECTED_TENANT_ID`, `appid` or `azp` = `SMOKE_CLIENT_ID` (each that is present), and a non-empty `roles` array. Then `GET /v1.0/organization?$select=id` must return exactly one organization with that ID. Offline mode runs the same guard against the fake tenant with an unsigned offline token.
2. A fetch gate refuses every request other than GET until the guard passed. In `dry-run` mode and in the `delete-plan` phase it refuses every request other than GET for the whole run. A refused request makes the run exit 1.
3. The file-backed fetch (`installPublicFileFetch`), the jsdom `DOMParser`, the in-process `/api/win32-upload` relay, and the strict prefix are set before the task queue is built.
4. The licence flags come from `validatePrerequisites`, the wizard's pre-flight check. No Intune licence stops the run (exit 1, `aborted: true`).
5. `executeTasks` with `stopOnFirstError: false`, `updateExisting: false`, and `isPreview` for `dry-run` or `delete-plan`.
6. `delete-plan`: each would-delete task is resolved again with the engine's GET-only lookups. When one of the objects is not smoke-named, the runner prints the names and exits 3.

A name is smoke-named for the tag `[smokeweb]` when it starts with `[smokeweb] ` or ends with ` - [smokeweb]` (Win32 apps), case included.

## Output files

| File | Content |
|---|---|
| `report.json`, `report.md` | `generateJSONReport` and `generateMarkdownReport` of the run, the same reports as the dashboard. |
| `smoke-results.json` | `smoke-results.v1` (the schema is `smoke/smoke-results.schema.json` in the module). One item per task. |
| `created-ids.json` | `[{ "category", "objectType", "id", "rawName", "url" }]`: every object that the run created, from the Graph responses, and every object that GraphClient or the batch executor found by name after a create whose response was lost. An object stays listed when its cleanup DELETE answers 404 (a new app can answer 404 before Intune lists it). Three lookups of the engine find an ID with their own GET and are not listed: the late check after a compliance policy 504, the App Protection lookup after a failed create, and the driver update profile lookup after a create without an ID in the response; the name sweep removes those objects. `url` is the Graph URL that deletes the object. `objectType` is the Graph collection, for example `deviceManagement/configurationPolicies`. The compliance script has no task of its own; its category is `complianceTemplates`. `category` is null for an object that no task claims. |

Results mapping: `category` is the module import key (`templates/moduleParity.json`; groups are `dynamicGroups` or `staticGroups` by template file; Win32 apps are `mobileApps`). `templatePath` is relative to the module `Templates/` folder (`DynamicGroups/…`, `OpenIntuneBaseline/…`, `CISBaselines/…`), null for Win32 apps. `outcome`: a no-op skip of a create is `skipped-exists`; a blocked skip for a licence, an agent licence, a private preview, a retired condition or an unsupported type is `skipped-gated`; assignments, references or a Conditional Access policy that is not disabled is `skipped-inuse`; other skips (for example "Not found in tenant" in a delete) are `skipped-other`. `subCode` is the leading number of the Graph message, and 1267, 1342 or 1101 for the Conditional Access skips that keep a readable reason. The web app also reads the number after a `[<status>] ` prefix (`[400] 1267: ...`), because GraphClient adds this prefix to each single-request error. The module does not need this, because no module result Status has the prefix. `attempts` is optional: a Win32 app create that recorded its app attempts has it (the apps that the create made, the published one included), and every other item leaves it out. It is not a required field of `smoke-results.v1`, so the schema version does not change. `id` is the created object, or the object that a would-delete resolves to.

Results are written in every case where `--out` is known. A guard failure or a harness error gives `aborted: true` with `abortMessage`, and `created-ids.json` still lists what the run created before it stopped.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | The run went to the end. Item failures are in the results. |
| 1 | Harness error: bad arguments, the pre-flight check failed, a task did not finish, the gate refused a request, or the fake tenant could not answer a request. |
| 2 | The tenant guard failed. |
| 3 | The delete plan holds an object that is not smoke-named, and the run had no harness error (a harness error stays exit 1). |

## Offline mode

`fakeGraph.ts` is an in-memory Graph tenant: every collection that the engine writes, `$batch` on v1.0 and beta, `/organization`, the `/servicePrincipals` read (one fixed service principal, the owner of the Autopilot device preparation group), `/subscribedSkus` (Microsoft 365 E3: Intune, Entra ID P1, Windows Enterprise E3, no P2), empty `/assignments`, the Win32 content version, file and commit sequence, and the Azure block uploads. A Conditional Access policy that targets agents gets the 400 / `1267` answer. It records every request and fails every request it does not know.

The state file (`smoke-fake-tenant.v1`) keeps the objects, the seeded IDs and the ID counters between phases. It does not keep requests or upload content. When the file does not exist, the runner starts from the hostile tenant of `hostileTenant.ts`: kit objects named `[IHD] X`, bare `X` with and without the marker, and look-alikes of the smoke names (other case when the tag has a letter, a leading space, the prefix shape for Win32 apps) for templates of every slice. Seeding fails when a seeded object is smoke-named for the run's tag. A full offline run leaves only these objects.

The state file holds template content. Some of it is base64 text that starts with `eyJ`, so do not upload it with artifacts that a secret scan checks.

## What a run proves

| Proves | Does not prove |
|---|---|
| Every synced template still creates through the app's own payload cleaning, batching, retry and licence-skip code | MSAL sign-in, popup, redirect, consent, token renewal |
| The app's delete resolver, in-use handling and Conditional Access rules | The wizard, selection UI, dashboard, pause and resume, run history |
| The same Graph requests that the browser sends, apart from the token type | Behaviour that differs between delegated and application tokens (role checks by Graph, per-user throttling) |
| Win32 packaging in memory, the content version, file and commit sequence, and the code of the relay route: its handler runs in-process (`win32UploadRelay.ts`) | The relay as deployed: the Vercel body limit, the browser's cross-origin behaviour, the same-origin check against a real browser `Origin` |
| | A deployed build on Vercel |

In the delete phases, a template that the create did not make (the agent and Premium P2 Conditional Access templates on a tenant without those licences) is `skipped-other` with "Not found in tenant".
