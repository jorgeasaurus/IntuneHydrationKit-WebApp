import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  loadTemplateDocumentationCatalog,
  loadTemplateDocumentationPayload,
} from '@/lib/templates/catalog'
import {
  fetchBaselinePolicyByManifestFile,
  fetchCISBaselinePolicyByManifestFile,
} from '@/lib/templates/loader'
import { getWin32AppTemplates, TEMPLATE_METADATA } from '@/templates'
import oibManifest from '@/public/IntuneTemplates/OpenIntuneBaseline/manifest.json'

vi.mock('@/lib/templates/loader', () => ({
  fetchDynamicGroups: vi.fn().mockResolvedValue([
    {
      displayName: '[IHD] Intune - Windows Devices',
      description: 'All Windows devices. Imported by Intune Hydration Kit',
      membershipRule: '(device.deviceOSType -eq "Windows")',
    },
  ]),
  fetchStaticGroups: vi.fn().mockResolvedValue([
    {
      displayName: '[IHD] Intune - Pilot Users',
      description: 'Pilot assignment group. Imported by Intune Hydration Kit',
    },
  ]),
  fetchFilters: vi.fn().mockResolvedValue([
    {
      displayName: '[IHD] Windows Corporate Devices',
      description: 'Windows corporate filter. Imported by Intune Hydration Kit',
      platform: 'windows10AndLater',
      rule: '(device.deviceOwnership -eq "Company")',
    },
  ]),
  fetchCompliancePolicies: vi.fn().mockResolvedValue([
    {
      '@odata.type': '#microsoft.graph.windows10CompliancePolicy',
      displayName: '[IHD] Windows Compliance Policy',
      description: 'Windows compliance. Imported by Intune Hydration Kit',
    },
  ]),
  fetchConditionalAccessPolicies: vi.fn().mockResolvedValue([
    {
      displayName: '[IHD] Require multifactor authentication for admins',
      state: 'disabled',
    },
  ]),
  fetchAppProtectionPolicies: vi.fn().mockResolvedValue([
    {
      '@odata.type': '#microsoft.graph.iosManagedAppProtection',
      displayName: '[IHD] iOS App Protection',
      description: 'iOS app protection. Imported by Intune Hydration Kit',
    },
  ]),
  fetchEnrollmentProfiles: vi.fn().mockResolvedValue([
    {
      '@odata.type': '#microsoft.graph.windowsAutopilotDeploymentProfile',
      displayName: '[IHD] Windows Autopilot Profile',
      description: 'Autopilot profile. Imported by Intune Hydration Kit',
    },
  ]),
  fetchNotificationTemplates: vi.fn().mockResolvedValue([
    {
      displayName: '[IHD] First Warning',
      brandingOptions: 'includeCompanyLogo',
    },
  ]),
  fetchOIBManifest: vi.fn().mockResolvedValue({
    totalFiles: 2,
    platforms: [
      {
        id: 'WINDOWS',
        name: 'Windows',
        count: 1,
      },
      {
        id: 'BYOD',
        name: 'BYOD (Bring Your Own Device)',
        count: 1,
      },
    ],
    files: [
      {
        path: 'Windows/SettingsCatalog/Baseline.json',
        platform: 'WINDOWS',
        policyType: 'Settings Catalog',
        displayName: 'Baseline - Windows Hardening',
      },
      {
        path: 'BYOD/AppProtection/Android - Baseline - BYOD - App Protection.json',
        platform: 'BYOD',
        policyType: 'AppProtection',
        displayName: 'Android - Baseline - BYOD - App Protection',
      },
    ],
  }),
  fetchCISBaselineManifest: vi.fn().mockResolvedValue({
    totalFiles: 1,
    categories: [
      {
        id: 'cis-windows-11',
        folder: '8.0 - Windows 11 Benchmarks',
        name: 'Windows 11 Benchmarks',
        description: 'Windows 11 benchmark templates',
        count: 1,
      },
    ],
    files: [
      {
        path: '8.0 - Windows 11 Benchmarks/Baseline - Defender.json',
        category: '8.0 - Windows 11 Benchmarks',
        subcategory: 'Windows 11 - Intune Benchmarks',
        displayName: 'Baseline - Defender',
      },
    ],
  }),
  fetchRemediationTemplates: vi.fn().mockResolvedValue([
    {
      '@odata.type': '#microsoft.graph.deviceHealthScript',
      displayName: '[IHD] Windows - Time Synchronization',
      description: 'Time sync remediation. Imported by Intune Hydration Kit',
      detectionScriptContent: 'ZXhpdCAw',
      remediationScriptContent: 'ZXhpdCAw',
      _remediationFilePath: 'Remediations/Windows-Time-Sync/Windows-Time-Sync.json',
    },
  ]),
  fetchWindowsUpdatePolicies: vi.fn().mockResolvedValue([
    {
      '@odata.type': '#microsoft.graph.windowsFeatureUpdateProfile',
      displayName: '[IHD] Windows 11 25H2 Feature Update',
      description: 'Pins Windows 11 25H2. Imported by Intune Hydration Kit',
      featureUpdateVersion: 'Windows 11, version 25H2',
      _windowsUpdateFilePath: 'WindowsUpdates/Windows-Feature-Update-25H2.json',
    },
    {
      '@odata.type': '#microsoft.graph.windowsQualityUpdatePolicy',
      displayName: '[IHD] Windows Quality Updates - Hotpatch',
      description: 'Hotpatch on. Imported by Intune Hydration Kit',
      hotpatchEnabled: true,
      _windowsUpdateFilePath: 'WindowsUpdates/Windows-Quality-Update-Hotpatch.json',
    },
  ]),
  fetchCloudPkiTemplates: vi.fn().mockResolvedValue([
    {
      '@odata.type': '#microsoft.graph.cloudCertificationAuthority',
      displayName: '[IHD] Cloud PKI Root CA',
      description: 'Cloud PKI root CA. Imported by Intune Hydration Kit',
      cloudCertificationAuthorityType: 'rootCertificationAuthority',
      _cloudPkiFilePath: 'Certificates/CloudPKI/Cloud-PKI-Root-CA.json',
      _cloudPkiFolder: 'CloudPKI',
      _cloudPkiKind: 'RootCA',
    },
    {
      '@odata.type': '#microsoft.graph.windows81SCEPCertificateProfile',
      displayName: '[IHD] Windows - Cloud PKI SCEP User Certificate',
      description: 'Windows SCEP user cert. Imported by Intune Hydration Kit',
      _cloudPkiFilePath: 'Certificates/Windows/Windows-Cloud-PKI-SCEP-User-Certificate.json',
      _cloudPkiFolder: 'Windows',
      _cloudPkiKind: 'Scep',
    },
  ]),
  fetchAppleUpdatePolicies: vi.fn().mockResolvedValue([
    {
      name: '[IHD] iOS - Software Update - DDM Enforce Latest Version',
      displayName: '[IHD] iOS - Software Update - DDM Enforce Latest Version',
      description: 'iOS update enforcement. Imported by Intune Hydration Kit',
      platforms: 'iOS',
      settings: [],
      _appleUpdateFilePath: 'AppleUpdates/IOS/IntuneManagement/SettingsCatalog/iOS - Software Update - DDM Enforce Latest Version.json',
    },
  ]),
  fetchEndpointPrivilegeManagementPolicies: vi.fn().mockResolvedValue([
    {
      name: '[IHD] Win - EPM - Elevation Settings - Deny Unmanaged Elevations',
      displayName: '[IHD] Win - EPM - Elevation Settings - Deny Unmanaged Elevations',
      description: 'EPM elevation settings. Imported by Intune Hydration Kit',
      platforms: 'windows10',
      settings: [],
      _endpointPrivilegeManagementFilePath:
        'EndpointPrivilegeManagement/WINDOWS/IntuneManagement/SettingsCatalog/Win - EPM - Elevation Settings - Deny Unmanaged Elevations.json',
    },
  ]),
  fetchSecurityBaselinePolicies: vi.fn().mockResolvedValue([
    {
      name: '[IHD] Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512',
      displayName: '[IHD] Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512',
      description: 'Microsoft 365 Apps for Enterprise Security Baseline. Imported by Intune Hydration Kit',
      platforms: 'windows10',
      settings: [],
      templateReference: { templateId: '90316f12-246d-44c6-a767-f87692e86083_3', templateFamily: 'baseline' },
      _securityBaselineFilePath:
        'SecurityBaselines/WINDOWS/IntuneManagement/SettingsCatalog/Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512.json',
    },
  ]),
  fetchMaintenanceWindowPolicies: vi.fn().mockResolvedValue([
    {
      name: '[IHD] Win - Maintenance Window - Weekly Sunday Overnight',
      displayName: '[IHD] Win - Maintenance Window - Weekly Sunday Overnight',
      description: 'Windows update maintenance window. Imported by Intune Hydration Kit',
      platforms: 'windows10',
      settings: [],
      _maintenanceWindowFilePath: 'MaintenanceWindows/WINDOWS/IntuneManagement/SettingsCatalog/Win - Maintenance Window - Weekly Sunday Overnight.json',
    },
  ]),
  fetchBaselinePolicyByManifestFile: vi.fn().mockResolvedValue({
    displayName: '[IHD] Baseline - Windows Hardening',
  }),
  fetchCISBaselinePolicyByManifestFile: vi.fn().mockResolvedValue({
    displayName: '[IHD] Baseline - Defender',
  }),
}))

describe('template catalog', () => {
  it('keeps Win32 metadata aligned with the shipped template inventory', () => {
    expect(TEMPLATE_METADATA.win32Apps.count).toBe(getWin32AppTemplates().length)
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        const operation = url.includes('/Detect-')
          ? 'Detect'
          : url.includes('/Install-')
            ? 'Install'
            : 'Uninstall'
        return Promise.resolve(
          new Response(
            `$packageIdentifier = '7zip.7zip'\n${operation}-WinGetPackage $packageIdentifier`,
            { status: 200 }
          )
        )
      })
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('builds a catalog from loader-backed sources and manifests', async () => {
    const catalog = await loadTemplateDocumentationCatalog()

    // 20 mocked templates, 5 prebuilt Win32 apps, and 15 opt-in WinGet catalog apps.
    expect(catalog.totalCount).toBe(40)
    expect(catalog.categories.find((category) => category.id === 'groups')?.count).toBe(2)
    expect(catalog.categories.find((category) => category.id === 'notification')?.count).toBe(1)
    expect(catalog.categories.find((category) => category.id === 'win32Apps')?.count).toBe(20)
    expect(catalog.categories.find((category) => category.id === 'baseline')?.count).toBe(2)
    expect(catalog.categories.find((category) => category.id === 'baseline')?.description).toBe(`Baseline v${oibManifest.windowsVersion} includes Windows, macOS, iOS/iPadOS, BYOD, and Windows 365 policies. Do not assign the Microsoft Defender for Endpoint security baseline to the same devices as the OpenIntuneBaseline BitLocker (OS Disk), Defender Antivirus AV Configuration, Defender Antivirus Additional Configuration, Attack Surface Reduction, Windows Firewall Configuration, Microsoft Edge Security, Internet Explorer (Legacy) Security, Device Security Hardening, or Device Guard, Credential Guard and HVCI policies. They share settings and Intune reports conflicts.`)
    expect(catalog.categories.find((category) => category.id === 'cisBaseline')?.count).toBe(1)

    const baselineItem = catalog.items.find(
      (item) => item.sourcePath === 'Windows/SettingsCatalog/Baseline.json'
    )
    expect(baselineItem?.sourcePath).toBe('Windows/SettingsCatalog/Baseline.json')
    expect(baselineItem?.platform).toBe('Windows')

    const byodItem = catalog.items.find(
      (item) =>
        item.sourcePath === 'BYOD/AppProtection/Android - Baseline - BYOD - App Protection.json'
    )
    expect(byodItem?.platform).toBe('Android')
    expect(byodItem?.subcategory).toBe('BYOD (Bring Your Own Device)')
    expect(baselineItem?.subcategory).toBe('Windows')

    const filterItem = catalog.items.find((item) => item.category === 'filters')
    expect(filterItem?.platform).toBe('Windows')

    const cisItem = catalog.items.find((item) => item.category === 'cisBaseline')
    expect(cisItem?.subcategory).toBe('Windows 11 - Intune Benchmarks')
    expect(cisItem?.description).toBe('Windows 11 benchmark templates')

    const appleUpdateItem = catalog.items.find((item) => item.category === 'appleUpdates')
    expect(appleUpdateItem).toMatchObject({
      displayName: '[IHD] iOS - Software Update - DDM Enforce Latest Version',
      platform: 'iOS/iPadOS',
      itemType: 'Settings Catalog',
      sourcePath: 'AppleUpdates/IOS/IntuneManagement/SettingsCatalog/iOS - Software Update - DDM Enforce Latest Version.json',
    })
    expect(catalog.categories.find((category) => category.id === 'appleUpdates')?.count).toBe(1)

    const remediationItem = catalog.items.find((item) => item.category === 'remediations')
    expect(remediationItem).toMatchObject({
      displayName: '[IHD] Windows - Time Synchronization',
      platform: 'Windows',
      itemType: 'Remediation',
      sourcePath: 'Remediations/Windows-Time-Sync/Windows-Time-Sync.json',
    })
    expect(catalog.categories.find((category) => category.id === 'remediations')?.count).toBe(1)

    const epmItem = catalog.items.find((item) => item.category === 'endpointPrivilegeManagement')
    expect(epmItem).toMatchObject({
      displayName: '[IHD] Win - EPM - Elevation Settings - Deny Unmanaged Elevations',
      platform: 'Windows',
      itemType: 'Settings Catalog',
      sourcePath:
        'EndpointPrivilegeManagement/WINDOWS/IntuneManagement/SettingsCatalog/Win - EPM - Elevation Settings - Deny Unmanaged Elevations.json',
    })
    expect(catalog.categories.find((category) => category.id === 'endpointPrivilegeManagement')?.count).toBe(1)

    const securityBaselineItem = catalog.items.find((item) => item.category === 'securityBaselines')
    expect(securityBaselineItem).toMatchObject({
      displayName: '[IHD] Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512',
      categoryLabel: 'Microsoft Security Baselines',
      platform: 'Windows',
      itemType: 'Settings Catalog',
      sourcePath:
        'SecurityBaselines/WINDOWS/IntuneManagement/SettingsCatalog/Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512.json',
    })
    expect(catalog.categories.find((category) => category.id === 'securityBaselines')?.count).toBe(1)

    const maintenanceWindowItem = catalog.items.find((item) => item.category === 'maintenanceWindows')
    expect(maintenanceWindowItem).toMatchObject({
      displayName: '[IHD] Win - Maintenance Window - Weekly Sunday Overnight',
      platform: 'Windows',
      itemType: 'Settings Catalog',
      sourcePath: 'MaintenanceWindows/WINDOWS/IntuneManagement/SettingsCatalog/Win - Maintenance Window - Weekly Sunday Overnight.json',
    })
    expect(catalog.categories.find((category) => category.id === 'maintenanceWindows')?.count).toBe(1)
    const windowsUpdateItem = catalog.items.find((item) => item.itemType === 'Feature Update')
    expect(windowsUpdateItem).toMatchObject({
      displayName: '[IHD] Windows 11 25H2 Feature Update',
      platform: 'Windows',
      itemType: 'Feature Update',
      sourcePath: 'WindowsUpdates/Windows-Feature-Update-25H2.json',
    })
    expect(catalog.items.find((item) => item.itemType === 'Quality Update')).toMatchObject({
      category: 'windowsUpdates',
      displayName: '[IHD] Windows Quality Updates - Hotpatch',
      platform: 'Windows',
      sourcePath: 'WindowsUpdates/Windows-Quality-Update-Hotpatch.json',
    })
    expect(catalog.categories.find((category) => category.id === 'windowsUpdates')?.count).toBe(2)

    expect(catalog.items.find((item) => item.itemType === 'Cloud PKI Root CA')).toMatchObject({
      category: 'cloudPki',
      displayName: '[IHD] Cloud PKI Root CA',
      platform: undefined,
      sourcePath: 'Certificates/CloudPKI/Cloud-PKI-Root-CA.json',
    })
    expect(catalog.items.find((item) => item.itemType === 'SCEP Certificate Profile')).toMatchObject({
      category: 'cloudPki',
      displayName: '[IHD] Windows - Cloud PKI SCEP User Certificate',
      platform: 'Windows',
      sourcePath: 'Certificates/Windows/Windows-Cloud-PKI-SCEP-User-Certificate.json',
    })
    expect(catalog.categories.find((category) => category.id === 'cloudPki')?.count).toBe(2)

    const allWin32Items = catalog.items.filter((item) => item.category === 'win32Apps')
    const catalogApps = allWin32Items.filter((item) => item.subcategory === 'WinGet catalog app')
    expect(catalogApps).toHaveLength(15)
    expect(catalogApps.map((item) => item.displayName)).toContain('Notepad++ - [IHD]')
    expect(catalogApps.map((item) => item.displayName)).not.toContain('Windows Terminal - [IHD]')
    const win32Items = allWin32Items.filter((item) => item.subcategory !== 'WinGet catalog app')
    expect(win32Items.map((item) => item.displayName)).toEqual([
      '7-Zip - [IHD]',
      'Autopilot Branding (Cleanup) - [IHD]',
      'Google Chrome - [IHD]',
      'Mozilla Firefox - [IHD]',
      'Visual Studio Code - [IHD]',
    ])
    expect(win32Items.map((item) => item.subcategory)).toEqual([
      'WinGet Package',
      'Autopilot script package',
      'WinGet Package',
      'WinGet Package',
      'WinGet Package',
    ])

    const win32Item = win32Items.find((item) => item.displayName === '7-Zip - [IHD]')
    expect(win32Item).toMatchObject({
      displayName: '7-Zip - [IHD]',
      itemType: 'Windows app (Win32)',
      platform: 'Windows',
      sourcePath: '/win32-apps/7-zip.intunewin',
      subcategory: 'WinGet Package',
    })

    await expect(loadTemplateDocumentationPayload(win32Item!)).resolves.toMatchObject({
      packageIdentifier: '7zip.7zip',
      setupFilePath: 'Install-WinGetPackage.ps1',
      detectionScriptContent: expect.stringContaining('Detect-WinGetPackage'),
      installScriptContent: expect.stringContaining('Install-WinGetPackage'),
      uninstallScriptContent: expect.stringContaining('Uninstall-WinGetPackage'),
    })
    expect(fetch).toHaveBeenNthCalledWith(1, '/win32-apps/7-zip/Detect-WinGetPackage.ps1')
    expect(fetch).toHaveBeenNthCalledWith(2, '/win32-apps/7-zip/Install-WinGetPackage.ps1')
    expect(fetch).toHaveBeenNthCalledWith(3, '/win32-apps/7-zip/Uninstall-WinGetPackage.ps1')
  })

  it('identifies a Win32 script asset that cannot be loaded', async () => {
    const catalog = await loadTemplateDocumentationCatalog()
    const win32Item = catalog.items.find(
      (item) => item.displayName === 'Google Chrome - [IHD]'
    )
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 404, statusText: 'Not Found' }))
      .mockResolvedValueOnce(new Response('install', { status: 200 }))
      .mockResolvedValueOnce(new Response('uninstall', { status: 200 }))

    await expect(loadTemplateDocumentationPayload(win32Item!)).rejects.toThrow(
      'Unable to load the Win32 detection script from /win32-apps/google-chrome/Detect-WinGetPackage.ps1: 404 Not Found'
    )
  })

  it('returns inline payloads directly and defers manifest-backed payloads', async () => {
    const catalog = await loadTemplateDocumentationCatalog()

    const groupItem = catalog.items.find(
      (item) => item.displayName === '[IHD] Intune - Windows Devices'
    )
    const baselineItem = catalog.items.find((item) => item.category === 'baseline')
    const cisItem = catalog.items.find((item) => item.category === 'cisBaseline')

    const inlinePayload = await loadTemplateDocumentationPayload(groupItem!)
    const baselinePayload = await loadTemplateDocumentationPayload(baselineItem!)
    const cisPayload = await loadTemplateDocumentationPayload(cisItem!)

    expect(inlinePayload).toMatchObject({
      displayName: '[IHD] Intune - Windows Devices',
    })
    expect(fetchBaselinePolicyByManifestFile).toHaveBeenCalledOnce()
    expect(fetchCISBaselinePolicyByManifestFile).toHaveBeenCalledOnce()
    expect(baselinePayload).toMatchObject({
      displayName: '[IHD] Baseline - Windows Hardening',
    })
    expect(cisPayload).toMatchObject({
      displayName: '[IHD] Baseline - Defender',
    })
  })
})
