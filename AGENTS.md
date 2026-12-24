# IntuneHydrationKit Web App

## PowerShell Module Parity Requirement
This web app must maintain behavioral, template, and security parity with the companion `IntuneHydrationKit` PowerShell module. Whenever a fix or feature changes templates, license/prerequisite checks, WinGet script generation, CIS placeholder/duplicate handling, or Graph create/delete/lookup safety in either repository, mirror the change and its regression tests in the other repository.

## Verification
Run sequentially (do not run `type-check` and `build` concurrently):
- `npm run lint`
- `npm run test:coverage`
- `npm run type-check`
- `npm run build`
