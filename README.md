<p align="center">
  <img src="./public/IHTLogoClear.png" alt="Intune Hydration Kit logo" width="104" />
</p>

<h1 align="center">Intune Hydration Kit</h1>

<p align="center">
  <strong>A guided Microsoft Graph console for repeatable Intune tenant deployments.</strong>
</p>

<p align="center">
  Apply recommended configurations. Preview every change. Keep clear evidence for each run.
</p>

<p align="center">
  <img alt="Global commercial cloud" src="https://img.shields.io/badge/cloud-Global%20commercial-0ea5e9?style=flat-square&logo=microsoftazure&logoColor=white" />
  <img alt="Commercial license" src="https://img.shields.io/badge/license-commercial-075985?style=flat-square" />
  <img alt="Next.js 15" src="https://img.shields.io/badge/Next.js-15-111827?style=flat-square&logo=nextdotjs" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-2563eb?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Microsoft Graph" src="https://img.shields.io/badge/Microsoft%20Graph-delegated-0ea5e9?style=flat-square&logo=microsoft" />
</p>

<p align="center">
  <a href="#why-intune-hydration-kit">Why this app</a> ·
  <a href="#getting-started">Quick start</a> ·
  <a href="#wizard-workflow">Workflow</a> ·
  <a href="#security-considerations">Security</a> ·
  <a href="#deployment">Deployment</a>
</p>

<br />

[![Current Intune Hydration Kit landing page](./NewPage.png)](./NewPage.png)

## Why Intune Hydration Kit

The web app gives administrators a guided browser interface for the workflow in the [IntuneHydrationKit PowerShell module](https://github.com/jorgeasaurus/IntuneHydrationKit).

| Guided deployment | Default safeguards | Run records |
| --- | --- | --- |
| Use the four-stage wizard to sign in to a tenant and start an operation. | Ownership markers, assignment checks, and disabled Conditional Access policies protect delete operations. | Preview mode, live status, execution logs, and downloadable reports show what changed. |
| **Deployment checks** | **Local template catalog** | **Execution control** |
| The app checks for existing objects and caches tenant data. These actions reduce unnecessary work. | The catalog loads import-ready payloads from the bundled IntuneTemplates and CIS baseline manifests. It does not use the GitHub API at runtime. The current catalog has 1,045 objects. | Create runs batch Graph writes where the category supports it, and fall back to a sequential queue with a 2-second delay. You can pause, resume, or cancel a run. |

### Configuration types

The bundled catalog has 1,045 objects:

| Category | Count |
| --- | ---: |
| Entra groups | 67 |
| Device filters | 44 |
| Compliance policies | 11 |
| App protection policies | 8 |
| Win32 apps | 20 |
| Conditional Access policies | 22 |
| Enrollment profiles | 6 |
| Compliance notification templates | 3 |
| OpenIntuneBaseline policies | 110 |
| CIS Intune baselines | 724 |
| Apple software updates | 4 |
| Windows remediations | 2 |
| Microsoft security baselines | 2 |
| Endpoint Privilege Management policies | 2 |
| Windows maintenance windows | 2 |
| Windows feature and quality updates | 4 |
| Cloud PKI CAs and SCEP profiles | 14 |

| Identity and targeting | Device management | Security and applications |
| --- | --- | --- |
| Entra groups and device filters | Compliance policies, enrollment profiles, notifications, Apple software updates, Windows remediations, Windows maintenance windows, Windows feature and quality updates, and Cloud PKI CAs and SCEP certificate profiles | OpenIntuneBaseline, CIS baselines, Microsoft security baselines, Conditional Access, Endpoint Privilege Management, app protection, and Win32 apps |

#### Attaching compliance notification templates

The app imports three compliance notification message templates (`[IHD] First Alert`, `[IHD] Second Alert`, and `[IHD] Final Alert`). It does not attach them to compliance policies, so you can review the message text and grace periods before users get email. The compliance policy templates do not change.

To attach them to the scheduled actions of a compliance policy in the Microsoft Intune admin center (see [Actions for noncompliance](https://learn.microsoft.com/en-us/intune/intune-service/protect/actions-for-noncompliance)):

1. Review and customize the message text under **Devices > Compliance > Notifications**.
2. Open **Devices > Compliance**, select a compliance policy, and go to **Properties > Actions for noncompliance > Edit**.
3. Keep **Mark device noncompliant** (for example, `0` days). Add a **Send email to end user** action for each stage and select `[IHD] First Alert`, `[IHD] Second Alert`, or `[IHD] Final Alert` with a **Schedule (days after noncompliance)**. For example, use `0` or `1` day for First Alert, `3` days for Second Alert, and `5` or `7` days for Final Alert, before a block or retire action.
4. Optionally add **Additional recipients**, then select **Review + save**.

#### Apple ADE enrollment profiles

The Enrollment category has 6 templates: the four Windows Autopilot, ESP, and Device Preparation profiles, plus `[IHD] iOS and iPadOS ADE Enrollment Profile` and `[IHD] macOS ADE Enrollment Profile`. The Apple profiles are created in `beta/deviceManagement/depOnboardingSettings/{id}/enrollmentProfiles`. The app reads the Apple Business Manager enrollment token (`depOnboardingSettings`) once per run and never stores the token. When the tenant has no token, every ADE profile is skipped with `No DEP token configured` and nothing is written. Preview mode uses the same lookup and writes nothing. These profiles need Intune Plan 1 and an Apple Business Manager enrollment token.

#### Enrollment Status Page

For userless devices (bulk provisioning package or shared devices) the default ESP blocks required Win32 apps because the device stays in the AccountSetup phase. Exclude those devices from the default ESP assignment, or deploy a custom OMA-URI profile setting `./Device/Vendor/MSFT/DMClient/Provider/MS DM Server/FirstSyncStatus/SkipUserStatusPage` to Boolean true. See [Windows Autopilot Enrollment Status Page](https://learn.microsoft.com/en-us/intune/device-enrollment/windows/setup-status-page).

#### Custom compliance policies

The Compliance category has 11 templates, including two custom compliance policies. `[IHD] Windows Custom Compliance` runs a PowerShell discovery script. `[IHD] macOS Custom Compliance` runs a Bash discovery script that reports FileVault, Application Firewall, Gatekeeper, and System Integrity Protection state. Before the app creates each policy, it creates or reuses the policy's discovery script under **Devices > Compliance > Scripts** (`deviceComplianceScripts`, with platform `macOS` for the macOS script). A strict prefix delete removes the script after the policies that use it. Both need Intune Plan 1. A device evaluates the macOS rules only after it runs the script, so a real Mac is needed to test compliance results.

#### Microsoft security baselines

The Microsoft Security Baselines category has 2 unassigned Windows Settings Catalog policies (`beta/deviceManagement/configurationPolicies`; see [Security baselines overview](https://learn.microsoft.com/en-us/intune/device-security/security-baselines/overview)). Each policy uses the Microsoft default for every setting and keeps its baseline `templateReference` and setting template references, so Intune shows it as a security baseline profile:

- `[IHD] Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512` (template `90316f12-246d-44c6-a767-f87692e86083_3`, 134 settings) - Requires Intune Plan 1.
- `[IHD] Win - Security Baseline - Microsoft Defender for Endpoint - Version 24H1` (template `49b8320f-e179-472e-8e2c-2fde00289ca2_1`, 65 settings) - Also requires Microsoft Defender for Endpoint Plan 1 or Plan 2, or Microsoft Defender for Business.

Do not assign the Microsoft Defender for Endpoint security baseline to the same devices as the OpenIntuneBaseline BitLocker (OS Disk), Defender Antivirus AV Configuration, Defender Antivirus Additional Configuration, Attack Surface Reduction, Windows Firewall Configuration, Microsoft Edge Security, Internet Explorer (Legacy) Security, Device Security Hardening, or Device Guard, Credential Guard and HVCI policies. They share settings and Intune reports conflicts.

When the pre-flight check finds no Defender for Endpoint service plan (`WINDEFATP`, `MDE_LITE`, or `MDE_SMB`), create runs skip only the Defender for Endpoint baseline with a clear reason and send nothing for it. The Microsoft 365 Apps baseline is still created. Delete mode is not license-gated.

#### Endpoint Privilege Management

The Endpoint Privilege Management category has 2 unassigned Windows Settings Catalog policies (`beta/deviceManagement/configurationPolicies`; see [Endpoint Privilege Management overview](https://learn.microsoft.com/en-us/mem/intune/protect/epm-overview)):

- `[IHD] Win - EPM - Elevation Settings - Deny Unmanaged Elevations` (template `e7dcaba4-959b-46ed-88f0-16ba39b14fd8_1`) - Turns on EPM, denies elevation requests that match no rule so no binary is elevated by default, and sends elevation data for reporting.
- `[IHD] Win - EPM - Elevation Rules - User Confirmed Elevation` (template `cff02aad-51b1-498d-83ad-81161a393f56_1`) - One user-confirmed elevation rule requiring a business justification and Windows authentication, with child processes requiring their own rule. Keeps `REPLACE_FILE_NAME` and `REPLACE_FILE_SHA256_HASH` placeholders so it is skipped as requiring customization until filled in.

Endpoint Privilege Management requires the Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5. When the pre-flight check finds none of these licenses, create runs skip EPM templates with a clear reason and send nothing. Delete mode is not license-gated, so existing kit EPM policies can still be removed.

#### Windows update maintenance windows

The Windows Maintenance Windows category has 2 Settings Catalog policies (`beta/deviceManagement/configurationPolicies`) built on the Intune Maintenance windows template (`376dba80-ed56-46a7-9975-a655e95ff24c_1`):

- `[IHD] Win - Maintenance Window - Weekly Sunday Overnight` - Updates workload, install and restart, weekly on Sunday at 23:00 for 4 hours (device local time).
- `[IHD] Win - Maintenance Window - Monthly Fourth Saturday` - Updates workload, download, install, and restart, monthly on the fourth Saturday at 22:00 for 6 hours (device local time), after Patch Tuesday.

Both policies require Intune Plan 1 and Windows 11, version 24H2 with KB5077181 (build 26100.7840) or later. A single Updates workload governs OS quality, feature, hotpatch, .NET, driver, and firmware updates. Expedited updates and expired deadlines can still act outside the window.

#### Before enabling the compliant device and app protection policies

The app creates every Conditional Access policy in the `disabled` state, including `[IHD] Require compliant device` and `[IHD] Require app protection policy` (Entra ID P1). Review both before you switch them to report-only or on:

- **Emergency access accounts** - Both policies target all users and all resources. They exclude only the built-in `Directory Synchronization Accounts` role (`d29b2b05-8046-44ba-8758-1e26182fcf32`), because emergency access (break-glass) account IDs are different in each tenant. Add your emergency access accounts or their exclusion group under **Users > Exclude** first.
- **Require compliant device** - Assign Intune device compliance policies and confirm that devices report as compliant.
- **Require app protection policy** - This policy applies to iOS and Android and uses the `compliantApplication` (Require app protection policy) grant control, because Microsoft retired the legacy `approvedApplication` (Require approved client app) control. Assign iOS and Android Intune app protection policies, such as the bundled App Protection templates, and install the broker app on devices (Microsoft Authenticator on iOS, Intune Company Portal on Android).

#### Windows remediations

The app imports two Windows remediation script packages (device health scripts): `[IHD] Windows - Disk Cleanup` and `[IHD] Windows - Time Synchronization`. Each package bundles a detection script and a remediation script that run as System in 64-bit PowerShell. The app creates them unassigned, so you can review the scripts and set a schedule under **Devices > Manage devices > Scripts and remediations** before they run on devices (see [Use Remediations](https://learn.microsoft.com/en-us/intune/device-management/tools/deploy-remediations)).

Remediations require Windows Enterprise E3/E5, Windows Education A3/A5, or Windows VDA licensing, standalone or in Microsoft 365. When the pre-flight check finds none of these licenses, or the tenant returns HTTP 403 or 404 for the remediations list, the run skips the templates with a clear reason and creates nothing.

#### Windows feature and quality updates

The app imports two Windows feature update policies: `[IHD] Windows 11 25H2 Feature Update` and `[IHD] Windows 11 26H2 Feature Update`. Each one holds the devices it targets on that Windows 11 version until an administrator changes the policy, unlike an update ring pause, which ends after 35 days. The app creates them unassigned, so you can choose which policy to assign under **Devices > Windows > Windows updates > Feature updates** (see [Configure feature update policies](https://learn.microsoft.com/en-us/intune/device-updates/windows/configure-feature-update-policy)).

The app also imports two Windows quality update policies: `[IHD] Windows Quality Updates - Standard` (hotpatch off: monthly and out-of-band updates install with a restart) and `[IHD] Windows Quality Updates - Hotpatch` (hotpatch on: eligible devices install monthly security updates without a restart, and take a baseline update with a restart each quarter). Both approve security updates right away and non-security updates after 7 days. The app creates them unassigned under **Devices > Windows > Windows updates > Quality updates** (see [Configure hotpatch updates](https://learn.microsoft.com/en-us/intune/device-updates/windows/configure-hotpatch)). Hotpatch needs Windows 11 Enterprise 24H2 or later, virtualization-based security (VBS) running, and on Arm64 devices CHPE turned off; devices that do not qualify get the standard cumulative update.

Feature and quality update policies require a Windows Autopatch entitlement: Windows Enterprise E3/E5/F3 (including Microsoft 365 E3/E5/F3), Windows Education A3/A5, Windows VDA E3/E5, Microsoft 365 Business Premium, or Windows 365 Enterprise. When the pre-flight check finds none of these licenses, the run skips the templates with a clear reason, and delete mode does not read the feature update profiles or quality update policies lists.

#### Apple software updates

The Apple Software Updates category has 4 declarative device management (DDM) templates: Enforce Latest Version and Enforce Targeted Version for iOS/iPadOS (17.0 or later) and macOS (14.0 or later). Enforce Latest Version installs the latest release 7 days after Apple releases it, at 02:00 device local time. Enforce Targeted Version requires a Target OS Version (for example 26.2) and a Target Date Time in device local time (yyyy-MM-ddTHH:mm:ss) before import; do not assign it alongside Enforce Latest Version. These templates replace the retired Apple MDM software update policies.

#### Win32 apps and WinGet bootstrap

The Win32 Apps category has 20 templates: four starter WinGet apps (7-Zip, Google Chrome, Mozilla Firefox, and Visual Studio Code) with prebuilt packages, Autopilot Branding (Cleanup), and 15 opt-in WinGet catalog apps. The wizard does not select the opt-in apps by default. Ten further WinGet catalog entries are listed as not offered because the newest catalog version has no machine-scope x64 installer: Claude Code, Claude, Greenshot, Microsoft Teams, Notion, PsTools Suite, Slack, Windows App, Windows Terminal, and WinSCP.

WinGet apps install with `--scope machine` on x64. When a WinGet install or uninstall script runs as SYSTEM and WinGet is missing, the script bootstraps App Installer. On ARM64 it prefers the ARM64 App Installer package and can fall back to the x64 package. SYSTEM serializes bootstrap with an exclusive Program Files lock file (`WinGetBootstrap.lock`), refuses a bootstrap path that a standard user can write or own, and uses a downloaded VC++ runtime or App Installer file only when it has a valid signature from Microsoft Corporation.

#### Cloud PKI CAs and SCEP certificate profiles

The Cloud PKI Certificates category (`cloudPki`) has 14 templates (see [Microsoft Cloud PKI](https://learn.microsoft.com/en-us/intune/cloud-pki/)):

- **Certification authorities** (`beta/deviceManagement/cloudCertificationAuthority`) - `[IHD] Cloud PKI Root CA` and `[IHD] Cloud PKI Issuing CA` (anchored to the root CA at runtime via `certificationAuthorityIssuerId`).
- **Platform certificate profiles** (`beta/deviceManagement/deviceConfigurations`) - Unassigned trusted root certificate, trusted issuing CA certificate, and SCEP client authentication user certificate profiles for Windows, macOS (all three on `userChannel`), iOS/iPadOS, and Android Enterprise fully managed.

Templates hold no certificates, private keys, or secrets. At runtime, objects are created in dependency order: root CA, issuing CA, trusted certificate profiles (public X.509 certificate read from each CA's `certificateDownloadUrl`), and SCEP profiles (issuing CA `scepServerUrl` keeping `{{CloudPKIFQDN}}` and `rootCertificate@odata.bind` pointing to the platform's trusted root profile).

Cloud PKI creates require the Microsoft Cloud PKI license (`CLOUD_PKI` service plan, included in the Cloud PKI add-on, Microsoft Intune Suite, and Microsoft 365 E5). The license check fails closed: when the license is missing or cannot be verified, all 14 templates are skipped with a clear reason and nothing is written. Only CAs carrying the hydration marker and prefixed name are reused; paused or revoked kit CAs stop dependents immediately without polling.

Delete mode removes SCEP profiles first, then trusted certificate profiles, then issuing CA, then root CA. If any SCEP or trusted profile cannot be removed (for example, due to active assignments), downstream deletes stop. The app never pauses or revokes a CA: an active or paused issuing CA is skipped with manual revocation steps in **Tenant administration > Cloud PKI**, and a root CA is deleted only after no issuing CA remains anchored to it. Selecting only platform profiles for delete leaves the shared CAs in place.

The web app supports the Global (commercial) cloud only. For sovereign clouds, such as US Government (GCC High, DoD) and China (21Vianet), use the [IntuneHydrationKit PowerShell module](https://github.com/jorgeasaurus/IntuneHydrationKit).

## Built with

| Layer | Technology |
| --- | --- |
| Application | Next.js 15.5 App Router, React 18.3, and TypeScript strict mode |
| Authentication | `@azure/msal-browser` 5.29 and `@azure/msal-react` 5.8 with delegated Microsoft Graph access |
| Interface | shadcn/ui, Radix UI, Tailwind CSS, and Lucide React |
| State | React Context and local React state |
| Feedback | Sonner notifications and live task status |

## Prerequisites

- Node.js 24.x (`package.json` `engines` and `.nvmrc`)
- npm that ships with Node.js 24
- Microsoft Entra ID (Azure AD) tenant
- Entra ID app registration with required permissions

## Required Microsoft Graph API Permissions

> **Required Microsoft Graph permissions**
>
> These scopes are required to read policies, assignments, groups, filters, and related Intune objects.
>
> **Delegated permissions:**
>
> - `DeviceManagementConfiguration.ReadWrite.All`
> - `DeviceManagementServiceConfig.ReadWrite.All`
> - `DeviceManagementManagedDevices.ReadWrite.All`
> - `DeviceManagementScripts.ReadWrite.All`
> - `DeviceManagementApps.ReadWrite.All`
> - `Group.ReadWrite.All`
> - `Policy.Read.All`
> - `Policy.ReadWrite.ConditionalAccess`
> - `Application.Read.All`
> - `Directory.ReadWrite.All`
> - `LicenseAssignment.Read.All`
> - `Organization.Read.All`
>
> **Additional workload-specific delegated permission (Cloud PKI only):**
>
> - `DeviceManagementCloudCA.ReadWrite.All` - Requested on demand when accessing `/deviceManagement/cloudCertificationAuthority` (Cloud PKI CA list, get, create, and delete). Sessions that do not use Cloud PKI do not require consent for this scope.
>
> **Important:** Admin consent is required for these permissions.

## Getting Started

### 1. Clone the Repository

```bash
git clone https://github.com/jorgeasaurus/IntuneHydrationKit-WebApp.git
cd IntuneHydrationKit-WebApp
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Create a `.env.local` file in the root directory:

```bash
cp .env.local.example .env.local
```

Edit `.env.local` with your values:

```env
NEXT_PUBLIC_MSAL_CLIENT_ID=your-client-id-here
NEXT_PUBLIC_MSAL_AUTHORITY=https://login.microsoftonline.com/common
NEXT_PUBLIC_MSAL_REDIRECT_URI=http://localhost:3000
NEXT_PUBLIC_SITE_URL=https://www.intunehydrationkit.com
```

`NEXT_PUBLIC_MSAL_CLIENT_ID` is required. The app uses the browser origin for MSAL redirects and falls back to `NEXT_PUBLIC_MSAL_REDIRECT_URI` only when no origin is known. `NEXT_PUBLIC_SITE_URL` is the canonical site URL for metadata, robots.txt, and the sitemap. `NEXT_PUBLIC_APP_VERSION` is injected at build time from `package.json`.

### 4. Set Up Entra ID App Registration

1. Go to [Azure Portal](https://portal.azure.com) > Entra ID > App registrations
2. Create a new registration:
   - **Name**: Intune Hydration Kit Web
   - **Supported account types**: Choose appropriate option
   - **Redirect URI**: Single-page application (SPA) - `http://localhost:3000/auth/redirect`
3. MSAL uses this redirect bridge page for popup sign-in, silent token renewal in a hidden iframe, and popup sign-out. You do not need the origin (`http://localhost:3000`) as a redirect URI.
4. Copy the **Application (client) ID** to `NEXT_PUBLIC_MSAL_CLIENT_ID`
5. Go to **API permissions** > Add the required Graph API permissions listed above
6. Click **Grant admin consent** for your tenant

### 5. Run the Development Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

## Available Scripts

- `npm run dev` - Start development server
- `npm run dev:turbo` - Start development server with Turbopack
- `npm run build` - Build for production (`prebuild` regenerates the template catalog)
- `npm run start` - Start production server
- `npm run lint` - Run ESLint
- `npm run type-check` - Run TypeScript type checking
- `npm run test` - Start Vitest in watch mode
- `npm run test:run` - Run unit tests once
- `npm run test:coverage` - Run unit tests with coverage
- `npm run test:e2e` - Run Playwright tests
- `npm run generate:templates` - Generate the template catalog
- `npm run sync:templates` - Sync templates from the PowerShell module
- `npm run check:templates` - Check template parity with the PowerShell module
- `npm run smoke` - Run the tenant smoke runner

## Project Structure

```
├── app/                      # Next.js App Router pages
│   ├── layout.tsx           # Root layout with providers
│   ├── page.tsx             # Landing page
│   ├── wizard/              # 4-step configuration wizard
│   ├── dashboard/           # Live execution, results, and reporting
│   ├── templates/           # Template catalog and detail pages
│   ├── drift/               # Read-only tenant drift scan
│   ├── history/             # Run history
│   └── api/win32-upload/    # Win32 package upload relay
├── components/
│   ├── ui/                  # shadcn/ui components
│   ├── auth/                # Authentication components
│   ├── wizard/              # Wizard step components
│   ├── dashboard/           # Dashboard components (progress, task list, controls)
│   ├── landing/             # Landing page content, counts, and FAQ
│   └── templates/           # Template catalog components
├── lib/
│   ├── auth/                # MSAL configuration
│   ├── graph/               # Graph API client and operations
│   ├── hydration/           # Task execution engine
│   ├── templates/           # Template loader (local files)
│   ├── win32/               # Win32 packaging and WinGet scripts
│   └── utils/               # Utility functions
├── public/
│   ├── IntuneTemplates/     # Bundled Intune and OpenIntuneBaseline payloads
│   ├── CISIntuneBaselines/  # Bundled CIS baseline payloads
│   └── win32-apps/          # Prebuilt Win32 packages and starter scripts
├── types/                   # TypeScript type definitions
├── hooks/                   # Custom React hooks
└── templates/               # Template metadata and generated catalog
```

## Wizard Workflow

The application uses a four-stage process.

| Stage | Purpose | Result |
| ---: | --- | --- |
| **01** | **Connect** — Sign in with Microsoft Entra ID. The app uses the Global commercial cloud only. | The app verifies the tenant session. |
| **02** | **Choose an operation** — Select Create, Preview, or Delete. | The operation is selected. |
| **03** | **Select targets** — Choose policy categories and individual templates. | The app creates an execution queue for the selected items. |
| **04** | **Review and run** — Check the object counts. Confirm the operation. Start the execution. | The app shows live progress and creates a downloadable report. |

## Configuration

### Cloud Environment

The web app supports the Global (commercial) cloud only. The wizard shows the cloud as fixed text. There is no cloud selector and no cloud setting.

The web app does not support sovereign clouds, such as US Government (GCC High, DoD) and China (21Vianet). For these clouds, use the [IntuneHydrationKit PowerShell module](https://github.com/jorgeasaurus/IntuneHydrationKit).

### Operation Modes

1. **Create** - Deploy new configurations (skips existing objects)
2. **Preview** - Show what would happen without making changes
3. **Delete** - Remove configurations created by this tool after verifying hydration markers, assignments, and Conditional Access disabled state

## Security Considerations

- Access tokens are stored in `sessionStorage` (never in `localStorage`)
- All Graph API calls use HTTPS
- Content Security Policy headers configured
- No sensitive data logging
- Session timeout after 1 hour of inactivity

## Performance Optimizations

### Template Loading
- **Bundled metadata**: Template metadata loads from local manifests, and payloads load on demand
- **Session Caching**: Templates cached with automatic version invalidation
- **No Network Dependency**: No GitHub API calls during template loading

### API Efficiency
- **Pre-fetch Optimization**: App Protection existence checks read the iOS and Android policy lists once per run
- **Smart Caching**: Policies cached in execution context and synchronized after create/delete
- **Rate Limiting Protection**: Batch creates with a delay between batches, a 2-second delay on the sequential path, and exponential backoff on 429 errors

### Execution Reliability
- **Duplicate Prevention**: Execution lock prevents React Strict Mode double-invocation
- **Error Recovery**: Retry logic with up to 3 retries after the first attempt
- **Graceful Degradation**: Failed tasks do not block later tasks unless Stop on first error is enabled

## Deployment

This application requires a platform that supports Next.js SSR/SSG and cannot be deployed to GitHub Pages.

### Recommended Platforms

1. **Vercel** (recommended)
   - Zero-configuration deployment
   - Automatic HTTPS and global CDN
   - Perfect Next.js optimization
   - Free tier available
   - Deploy: `vercel --prod`

2. **Azure Static Web Apps**
   - Microsoft ecosystem integration
   - Seamless Entra ID integration
   - Built-in authentication providers
   - Free tier available

3. **Netlify**
   - Alternative to Vercel
   - Easy deployment
   - Good Next.js support
   - Free tier available

4. **Self-Hosted (Docker)**
   - Full control
   - On-premises deployment
   - Air-gapped environments
   - Infrastructure costs only

### Quick Deploy to Vercel

```bash
# Install Vercel CLI
npm install -g vercel

# Deploy
vercel

# Configure environment variables in Vercel Dashboard
# Deploy to production
vercel --prod
```

**Important**: After deployment, update your Entra ID app registration. Register `<origin>/auth/redirect` as an SPA redirect URI for each origin that you use (production, each preview alias, and `http://localhost:3000`).

## Troubleshooting

### "No active account found" Error

Make sure you've signed in through the landing page before accessing the wizard.

### CORS Errors

Make sure that Entra ID has the SPA redirect URI `<origin>/auth/redirect` for the origin in the browser address bar.

### Permission Errors

Verify that:
1. All required Graph API permissions are added to your app registration
2. Admin consent has been granted
3. You're signed in with an account that has Intune Admin or Global Admin role

## Contributing

Code contributions require a separate written contributor agreement. Do not
submit a pull request unless one is in place.

## License

This software is proprietary. Evaluation is permitted only under the terms in
the [Commercial End User License Agreement](LICENSE); production and other
commercial use require a separately purchased written license.

## Related projects

- [IntuneHydrationKit PowerShell Module](https://github.com/jorgeasaurus/IntuneHydrationKit)
- [OpenIntuneBaseline](https://github.com/jorgeasaurus/OpenIntuneBaseline) - Based on [OpenIntuneBaseline](https://github.com/SkipToTheEndpoint/OpenIntuneBaseline) by SkipToTheEndpoint, licensed under GNU GPL v3. The bundled iOS/iPadOS v1.0 beta templates are pinned to upstream commit `1cca2509f5d50ae9fcaa651c0aaf27dd82b827cb` on `ios-v1.0-beta`; the upstream license and attribution are kept in the PowerShell module at `Templates/OpenIntuneBaseline/IOS/LICENSE.txt` and `Templates/OpenIntuneBaseline/IOS/PolicyManifest.json`. The bundled macOS v2.0 beta templates (16 Settings Catalog and 3 compliance policies) are pinned to upstream commit `2825a66e6936db8689596bd90596654d381ebe8c` on `macos-v2.0-beta`. Their Settings Catalog names changed from v1.0, so a run does not find or delete the 17 v1.0 macOS Settings Catalog policies. Delete them in the Intune admin center, or with the PowerShell module at version 1.6.2 or earlier; see the CHANGELOG for the name map. The v2.0 update policy sets the same DDM setting as the macOS Apple Software Updates policies, so assign only one of them to a device.

## Support

For issues and questions:
- Create an issue on GitHub
- Check the [PowerShell module documentation](https://github.com/jorgeasaurus/IntuneHydrationKit)
- Review Microsoft Graph API documentation

---

<p align="center">
  <img src="./public/IHTLogoClear.png" alt="Intune Hydration Kit" width="48" />
</p>

<p align="center">
  <strong>Use the browser for guidance. Use PowerShell for automated tasks.</strong>
</p>
