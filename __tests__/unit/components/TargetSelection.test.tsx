import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { act, render, screen, waitFor, within } from '@testing-library/react'
import { TargetSelectionView } from '@/components/wizard/TargetSelectionView'
import { useTargetSelectionController } from '@/components/wizard/useTargetSelectionController'
import { IMPORT_PREFIX } from '@/lib/utils/hydrationMarker'
import type { CISBaselineManifest, OIBManifest } from '@/lib/templates/loader'
import type { WizardState } from '@/types/hydration'
import oibManifest from '@/public/IntuneTemplates/OpenIntuneBaseline/manifest.json'

const setSelectedTargets = vi.fn()
const setSelectedCISCategories = vi.fn()
const setBaselineSelection = vi.fn()
const setCategorySelections = vi.fn()
const nextStep = vi.fn()
const previousStep = vi.fn()

const useWizardStateMock = vi.fn()
const fetchOIBManifestMock = vi.fn()
const fetchDynamicGroupsMock = vi.fn()
const fetchStaticGroupsMock = vi.fn()
const fetchFiltersMock = vi.fn()
const fetchCompliancePoliciesMock = vi.fn()
const fetchConditionalAccessPoliciesMock = vi.fn()
const fetchAppProtectionPoliciesMock = vi.fn()
const fetchEnrollmentProfilesMock = vi.fn()
const fetchNotificationTemplatesMock = vi.fn()
const fetchCISBaselineManifestMock = vi.fn()
const fetchAppleUpdatePoliciesMock = vi.fn()
const fetchRemediationTemplatesMock = vi.fn()
const fetchSecurityBaselinePoliciesMock = vi.fn()
const fetchEndpointPrivilegeManagementPoliciesMock = vi.fn()
const fetchMaintenanceWindowPoliciesMock = vi.fn()
const fetchWindowsUpdatePoliciesMock = vi.fn()
const fetchCloudPkiTemplatesMock = vi.fn()

vi.mock('@/hooks/useWizardState', () => ({
  useWizardState: () => useWizardStateMock(),
}))

vi.mock('@/lib/templates/loader', async () => {
  const actual = await vi.importActual('@/lib/templates/loader')

  return {
    ...actual,
    fetchOIBManifest: (...args: unknown[]) => fetchOIBManifestMock(...args),
    fetchDynamicGroups: (...args: unknown[]) => fetchDynamicGroupsMock(...args),
    fetchStaticGroups: (...args: unknown[]) => fetchStaticGroupsMock(...args),
    fetchFilters: (...args: unknown[]) => fetchFiltersMock(...args),
    fetchCompliancePolicies: (...args: unknown[]) => fetchCompliancePoliciesMock(...args),
    fetchConditionalAccessPolicies: (...args: unknown[]) => fetchConditionalAccessPoliciesMock(...args),
    fetchAppProtectionPolicies: (...args: unknown[]) => fetchAppProtectionPoliciesMock(...args),
    fetchEnrollmentProfiles: (...args: unknown[]) => fetchEnrollmentProfilesMock(...args),
    fetchNotificationTemplates: (...args: unknown[]) => fetchNotificationTemplatesMock(...args),
    fetchCISBaselineManifest: (...args: unknown[]) => fetchCISBaselineManifestMock(...args),
    fetchAppleUpdatePolicies: (...args: unknown[]) => fetchAppleUpdatePoliciesMock(...args),
    fetchRemediationTemplates: (...args: unknown[]) => fetchRemediationTemplatesMock(...args),
    fetchSecurityBaselinePolicies: (...args: unknown[]) => fetchSecurityBaselinePoliciesMock(...args),
    fetchEndpointPrivilegeManagementPolicies: (...args: unknown[]) => fetchEndpointPrivilegeManagementPoliciesMock(...args),
    fetchMaintenanceWindowPolicies: (...args: unknown[]) => fetchMaintenanceWindowPoliciesMock(...args),
    fetchWindowsUpdatePolicies: (...args: unknown[]) => fetchWindowsUpdatePoliciesMock(...args),
    fetchCloudPkiTemplates: (...args: unknown[]) => fetchCloudPkiTemplatesMock(...args),
  }
})

function TargetSelectionHarness() {
  const model = useTargetSelectionController()

  return <TargetSelectionView model={model} />
}

function createState(overrides: Partial<WizardState> = {}): WizardState {
  return {
    currentStep: 3,
    isPreview: true,
    selectedTargets: [],
    selectedCISCategories: [],
    confirmed: false,
    operationMode: 'create',
    ...overrides,
  }
}

function createOIBManifest(): OIBManifest {
  return {
    totalFiles: 2,
    platforms: [
      {
        id: 'WINDOWS',
        name: 'Windows',
        count: 1,
      },
      {
        id: 'MACOS',
        name: 'macOS',
        count: 1,
      },
    ],
    files: [
      {
        path: 'windows/policy-1.json',
        platform: 'WINDOWS',
        policyType: 'Settings Catalog',
        displayName: 'Windows Baseline',
      },
      {
        path: 'macos/policy-1.json',
        platform: 'MACOS',
        policyType: 'Settings Catalog',
        displayName: 'macOS Baseline',
      },
    ],
  }
}

function createCISManifest(): CISBaselineManifest {
  return {
    totalFiles: 2,
    categories: [
      {
        id: 'cis-windows-11',
        folder: 'Windows 11 Benchmarks',
        name: 'Windows 11 Benchmarks',
        description: 'Windows hardening',
        count: 1,
      },
      {
        id: 'cis-apple',
        folder: 'Apple Benchmarks',
        name: 'Apple Benchmarks',
        description: 'Apple hardening',
        count: 1,
      },
    ],
    files: [
      {
        path: 'cis/windows/policy-1.json',
        category: 'Windows 11 Benchmarks',
        subcategory: 'Windows',
        displayName: 'Windows CIS Benchmark',
      },
      {
        path: 'cis/apple/policy-1.json',
        category: 'Apple Benchmarks',
        subcategory: 'Apple',
        displayName: 'Apple CIS Benchmark',
      },
    ],
  }
}

function getCategoryRegion(heading: string) {
  const label = screen.getByText(heading)
  const region = label.closest('div')?.parentElement?.parentElement

  if (!region) {
    throw new Error(`Unable to locate region for ${heading}`)
  }

  return region
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void

  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

describe('TargetSelection', () => {
  beforeEach(() => {
    vi.resetAllMocks()

    fetchDynamicGroupsMock.mockResolvedValue([
      {
        displayName: `${IMPORT_PREFIX}Windows Devices`,
        description: 'Windows device group',
        membershipRule: '(device.deviceOSType -contains "Windows")',
      },
      {
        displayName: `${IMPORT_PREFIX}Mac Devices`,
        description: 'macOS device group',
        membershipRule: '(device.deviceOSType -contains "Mac")',
      },
    ])
    fetchStaticGroupsMock.mockResolvedValue([])
    fetchFiltersMock.mockResolvedValue([
      {
        displayName: `${IMPORT_PREFIX}Windows Filter`,
        description: 'Windows only filter',
        platform: 'Windows',
        rule: '(device.osVersion -contains "Windows")',
      },
      {
        displayName: `${IMPORT_PREFIX}Android Filter`,
        description: 'Android only filter',
        platform: 'Android',
        rule: '(device.osVersion -contains "Android")',
      },
    ])
    fetchCompliancePoliciesMock.mockResolvedValue([
      {
        '@odata.type': '#microsoft.graph.windows10CompliancePolicy',
        displayName: `${IMPORT_PREFIX}Windows Compliance`,
        description: 'Windows compliance policy',
      },
      {
        '@odata.type': '#microsoft.graph.linuxCompliancePolicy',
        displayName: `${IMPORT_PREFIX}Linux Compliance`,
        description: 'Linux compliance policy',
      },
    ])
    fetchConditionalAccessPoliciesMock.mockResolvedValue([
      { displayName: `${IMPORT_PREFIX}Require MFA`, state: 'disabled', conditions: {}, grantControls: {}, sessionControls: {} },
    ])
    fetchAppProtectionPoliciesMock.mockResolvedValue([
      {
        '@odata.type': '#microsoft.graph.iosManagedAppProtection',
        displayName: `${IMPORT_PREFIX}iOS App Protection`,
        description: 'iOS policy',
      },
    ])
    fetchEnrollmentProfilesMock.mockResolvedValue([
      { displayName: `${IMPORT_PREFIX}Windows Autopilot`, description: 'Windows enrollment profile' },
    ])
    fetchNotificationTemplatesMock.mockResolvedValue([
      {
        displayName: `${IMPORT_PREFIX}First Alert`,
        localizedMessages: [{ locale: 'en-US', subject: 'First Warning', messageTemplate: 'Body' }],
      },
    ])
    fetchOIBManifestMock.mockResolvedValue(createOIBManifest())
    fetchCISBaselineManifestMock.mockResolvedValue(createCISManifest())
    fetchAppleUpdatePoliciesMock.mockResolvedValue([
      {
        name: `${IMPORT_PREFIX}macOS - Software Update - DDM Enforce Latest Version`,
        displayName: `${IMPORT_PREFIX}macOS - Software Update - DDM Enforce Latest Version`,
        description: 'macOS update enforcement',
        platforms: 'macOS',
        settings: [],
        _appleUpdateFilePath: 'AppleUpdates/MACOS/IntuneManagement/SettingsCatalog/macOS - Software Update - DDM Enforce Latest Version.json',
      },
    ])
    fetchRemediationTemplatesMock.mockResolvedValue([
      {
        displayName: `${IMPORT_PREFIX}Windows - Disk Cleanup`,
        description: 'Disk cleanup remediation',
        detectionScriptContent: 'ZXhpdCAw',
        remediationScriptContent: 'ZXhpdCAw',
        _remediationFilePath: 'Remediations/Windows-Disk-Cleanup/Windows-Disk-Cleanup.json',
      },
    ])
    fetchSecurityBaselinePoliciesMock.mockResolvedValue([
      {
        name: `${IMPORT_PREFIX}Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512`,
        displayName: `${IMPORT_PREFIX}Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512`,
        description: 'Microsoft 365 Apps for Enterprise Security Baseline',
        platforms: 'windows10',
        settings: [],
        _securityBaselineFilePath:
          'SecurityBaselines/WINDOWS/IntuneManagement/SettingsCatalog/Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512.json',
      },
    ])
    fetchEndpointPrivilegeManagementPoliciesMock.mockResolvedValue([
      {
        name: `${IMPORT_PREFIX}Win - EPM - Elevation Settings - Deny Unmanaged Elevations`,
        displayName: `${IMPORT_PREFIX}Win - EPM - Elevation Settings - Deny Unmanaged Elevations`,
        description: 'Endpoint Privilege Management elevation settings',
        platforms: 'windows10',
        settings: [],
        _endpointPrivilegeManagementFilePath:
          'EndpointPrivilegeManagement/WINDOWS/IntuneManagement/SettingsCatalog/Win - EPM - Elevation Settings - Deny Unmanaged Elevations.json',
      },
    ])
    fetchMaintenanceWindowPoliciesMock.mockResolvedValue([
      {
        name: `${IMPORT_PREFIX}Win - Maintenance Window - Weekly Sunday Overnight`,
        displayName: `${IMPORT_PREFIX}Win - Maintenance Window - Weekly Sunday Overnight`,
        description: 'Windows update maintenance window',
        platforms: 'windows10',
        settings: [],
        _maintenanceWindowFilePath: 'MaintenanceWindows/WINDOWS/IntuneManagement/SettingsCatalog/Win - Maintenance Window - Weekly Sunday Overnight.json',
      },
    ])
    fetchWindowsUpdatePoliciesMock.mockResolvedValue([
      {
        '@odata.type': '#microsoft.graph.windowsFeatureUpdateProfile',
        displayName: `${IMPORT_PREFIX}Windows 11 25H2 Feature Update`,
        description: 'Pins Windows 11 25H2',
        _windowsUpdateFilePath: 'WindowsUpdates/Windows-Feature-Update-25H2.json',
      },
    ])
    fetchCloudPkiTemplatesMock.mockResolvedValue([
      {
        '@odata.type': '#microsoft.graph.cloudCertificationAuthority',
        displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`,
        description: 'Cloud PKI root CA',
        cloudCertificationAuthorityType: 'rootCertificationAuthority',
        _cloudPkiFilePath: 'Certificates/CloudPKI/Cloud-PKI-Root-CA.json',
        _cloudPkiFolder: 'CloudPKI',
        _cloudPkiKind: 'RootCA',
      },
      {
        '@odata.type': '#microsoft.graph.windows81SCEPCertificateProfile',
        displayName: `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
        description: 'Windows SCEP certificate profile',
        _cloudPkiFilePath: 'Certificates/Windows/Windows-Cloud-PKI-SCEP-User-Certificate.json',
        _cloudPkiFolder: 'Windows',
        _cloudPkiKind: 'Scep',
      },
    ])

    useWizardStateMock.mockReturnValue({
      state: createState(),
      setSelectedTargets,
      setSelectedCISCategories,
      setBaselineSelection,
      setCategorySelections,
      nextStep,
      previousStep,
    })
  })

  it('restores persisted item selections and supports navigating back', async () => {
    const user = userEvent.setup()

    useWizardStateMock.mockReturnValue({
      state: createState({
        categorySelections: {
          groups: { selectedItems: [`${IMPORT_PREFIX}Windows Devices`] },
          baseline: { platforms: [], selectedPolicies: ['windows/policy-1.json'], excludedPolicies: [] },
          cisBaseline: { selectedItems: ['cis/windows/policy-1.json'] },
        },
      }),
      setSelectedTargets,
      setSelectedCISCategories,
      setBaselineSelection,
      setCategorySelections,
      nextStep,
      previousStep,
    })

    render(<TargetSelectionHarness />)
    expect(screen.getByText(`OpenIntuneBaseline v${oibManifest.windowsVersion} policies for Windows, macOS, iOS/iPadOS, BYOD, and Windows 365 (avoid overlapping Defender assignments).`)).toBeInTheDocument()

    await user.click(screen.getByLabelText('Entra Groups'))
    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Windows Devices`)).toBeChecked()

    await user.click(screen.getByLabelText('OpenIntuneBaseline'))
    await waitFor(() => expect(fetchOIBManifestMock).toHaveBeenCalled())
    await user.click(within(getCategoryRegion('Select OpenIntuneBaseline Policies')).getByText('Windows'))
    expect(await screen.findByLabelText('Windows Baseline')).toBeChecked()

    await user.click(screen.getByLabelText('CIS Intune Baselines'))
    await waitFor(() => expect(fetchCISBaselineManifestMock).toHaveBeenCalled())
    await user.click(within(getCategoryRegion('Select CIS Benchmark Policies')).getByText('Windows 11 Benchmarks'))
    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark`)).toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(previousStep).toHaveBeenCalledTimes(1)
  })

  it('applies the Windows platform filter to matching categories, baseline, and CIS manifests', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('Windows'))

    await waitFor(() => {
      expect(fetchDynamicGroupsMock).toHaveBeenCalled()
      expect(fetchFiltersMock).toHaveBeenCalled()
      expect(fetchCompliancePoliciesMock).toHaveBeenCalled()
      expect(fetchEnrollmentProfilesMock).toHaveBeenCalled()
      expect(fetchOIBManifestMock).toHaveBeenCalled()
      expect(fetchCISBaselineManifestMock).toHaveBeenCalled()
      expect(fetchSecurityBaselinePoliciesMock).toHaveBeenCalled()
      expect(fetchEndpointPrivilegeManagementPoliciesMock).toHaveBeenCalled()
      expect(fetchMaintenanceWindowPoliciesMock).toHaveBeenCalled()
    })

    expect(screen.getByLabelText('Entra Groups')).toBeChecked()
    expect(screen.getByLabelText('Device Filters')).toBeChecked()
    expect(screen.getByLabelText('OpenIntuneBaseline')).toBeChecked()
    expect(screen.getByLabelText('Compliance Policies')).toBeChecked()
    expect(screen.getByLabelText('Enrollment Profiles')).toBeChecked()
    expect(screen.getByLabelText('Win32 Apps')).toBeChecked()
    expect(screen.getByLabelText('CIS Intune Baselines')).toBeChecked()
    expect(screen.getByLabelText('Windows Remediations')).toBeChecked()
    expect(screen.getByLabelText('Microsoft Security Baselines')).toBeChecked()
    expect(screen.getByLabelText('Endpoint Privilege Management')).toBeChecked()
    expect(screen.getByLabelText('Windows Maintenance Windows')).toBeChecked()
    expect(screen.getByLabelText('Windows Updates')).toBeChecked()
    expect(screen.getByLabelText('Cloud PKI Certificates')).toBeChecked()
    expect(screen.getByLabelText('App Protection')).not.toBeChecked()

    expect(await screen.findByText('Total: 13 categories (17 items)')).toBeInTheDocument()

    await user.click(within(getCategoryRegion('Select OpenIntuneBaseline Policies')).getByText('Windows'))
    expect(await screen.findByLabelText('Windows Baseline')).toBeChecked()

    await user.click(within(getCategoryRegion('Select CIS Benchmark Policies')).getByText('Windows 11 Benchmarks'))
    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark`)).toBeChecked()
  }, 15000)

  it('persists non-baseline selections and advances to review on continue', async () => {
    const user = userEvent.setup()

    useWizardStateMock.mockReturnValue({
      state: createState({
        selectedTargets: ['groups', 'win32Apps'],
        categorySelections: {
          groups: { selectedItems: [`${IMPORT_PREFIX}Windows Devices`] },
          win32Apps: { selectedItems: ['7-Zip - [IHD]'] },
        },
      }),
      setSelectedTargets,
      setSelectedCISCategories,
      setBaselineSelection,
      setCategorySelections,
      nextStep,
      previousStep,
    })

    render(<TargetSelectionHarness />)

    await user.click(screen.getByRole('button', { name: 'Review Selection' }))

    expect(setSelectedTargets).toHaveBeenCalledWith(['groups', 'win32Apps'])
    expect(setSelectedCISCategories).toHaveBeenCalledWith([])
    expect(setCategorySelections).toHaveBeenCalledWith({
      groups: { selectedItems: [`${IMPORT_PREFIX}Windows Devices`] },
      win32Apps: { selectedItems: ['7-Zip - [IHD]'] },
    })
    expect(setBaselineSelection).not.toHaveBeenCalled()
    expect(nextStep).toHaveBeenCalledTimes(1)
  })

  it('lists notification templates and persists their selection', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    await user.click(screen.getByRole('button', { name: 'Select Notification Templates' }))
    expect(await screen.findByText(`${IMPORT_PREFIX}First Alert`)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Review Selection' }))

    expect(setSelectedTargets).toHaveBeenCalledWith(['notification'])
    expect(setCategorySelections).toHaveBeenCalledWith({
      notification: { selectedItems: [`${IMPORT_PREFIX}First Alert`] },
    })
  })

  it('labels category icon buttons and exposes expansion state', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    const selectButton = screen.getByRole('button', { name: 'Select Entra Groups' })
    expect(selectButton).toHaveAttribute('aria-expanded', 'false')

    await user.click(selectButton)

    const collapseButton = await screen.findByRole('button', { name: 'Collapse Entra Groups' })
    expect(collapseButton).toHaveAttribute('aria-expanded', 'true')

    await user.click(collapseButton)

    expect(screen.getByRole('button', { name: 'Expand Entra Groups' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('loads baseline policies, validates empty selections, and saves baseline choices on continue', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('OpenIntuneBaseline'))
    await waitFor(() => expect(fetchOIBManifestMock).toHaveBeenCalled())

    const baselineRegion = getCategoryRegion('Select OpenIntuneBaseline Policies')

    await user.click(within(baselineRegion).getByRole('button', { name: 'None' }))
    expect(await screen.findByText('Please select at least one baseline policy')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review Selection' })).toBeDisabled()

    await user.click(within(baselineRegion).getByRole('button', { name: 'All' }))

    await waitFor(() => {
      expect(screen.queryByText('Please select at least one baseline policy')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Review Selection' })).toBeEnabled()
    })

    await user.click(screen.getByRole('button', { name: 'Review Selection' }))

    expect(setSelectedTargets).toHaveBeenCalledWith(['baseline'])
    expect(setBaselineSelection).toHaveBeenCalledWith({
      platforms: [],
      selectedPolicies: ['windows/policy-1.json', 'macos/policy-1.json'],
      excludedPolicies: [],
    })
    expect(setCategorySelections).toHaveBeenCalledWith({
      baseline: {
        platforms: [],
        selectedPolicies: ['windows/policy-1.json', 'macos/policy-1.json'],
        excludedPolicies: [],
      },
    })
    expect(nextStep).toHaveBeenCalledTimes(1)
  })

  it('supports item-level group selection plus search-aware select and deselect actions', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('Entra Groups'))
    const windowsGroup = await screen.findByLabelText(`${IMPORT_PREFIX}Windows Devices`)
    const groupsRegion = getCategoryRegion('Select Entra Groups')

    expect(windowsGroup).toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Mac Devices`)).toBeChecked()

    await user.click(windowsGroup)
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows Devices`)).not.toBeChecked()

    await user.click(within(groupsRegion).getByRole('button', { name: 'None' }))
    expect(await screen.findByText('Please select at least one entra group')).toBeInTheDocument()

    await user.click(within(groupsRegion).getByRole('button', { name: 'All' }))
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows Devices`)).toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Mac Devices`)).toBeChecked()

    await user.type(screen.getByPlaceholderText('Search categories and policies...'), 'mac')
    expect(screen.queryByLabelText(`${IMPORT_PREFIX}Windows Devices`)).not.toBeInTheDocument()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Mac Devices`)).toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Deselect All' }))
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Mac Devices`)).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Select All' }))
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Mac Devices`)).toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows Devices`)).toBeChecked()
  })

  it('filters baseline and CIS manifests by search and only clears matching policies', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('OpenIntuneBaseline'))
    await user.click(screen.getByLabelText('CIS Intune Baselines'))

    await waitFor(() => {
      expect(fetchOIBManifestMock).toHaveBeenCalled()
      expect(fetchCISBaselineManifestMock).toHaveBeenCalled()
    })

    await user.type(screen.getByPlaceholderText('Search categories and policies...'), 'windows')

    const baselineRegion = getCategoryRegion('Select OpenIntuneBaseline Policies')
    expect(within(baselineRegion).queryByText('macOS')).not.toBeInTheDocument()
    await user.click(within(baselineRegion).getByText('Windows'))
    expect(await screen.findByLabelText('Windows Baseline')).toBeChecked()
    expect(screen.queryByLabelText('macOS Baseline')).not.toBeInTheDocument()

    const cisRegion = getCategoryRegion('Select CIS Benchmark Policies')
    expect(within(cisRegion).queryByText('Apple Benchmarks')).not.toBeInTheDocument()
    await user.click(within(cisRegion).getByText('Windows 11 Benchmarks'))
    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark`)).toBeChecked()
    expect(screen.queryByLabelText(`${IMPORT_PREFIX}Apple CIS Benchmark`)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Deselect All' }))

    await waitFor(() => {
      expect(screen.queryByText('Please select at least one baseline policy')).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    await user.click(within(baselineRegion).getByText('macOS'))
    await user.click(within(cisRegion).getByText('Apple Benchmarks'))

    expect(await screen.findByLabelText('macOS Baseline')).toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Apple CIS Benchmark`)).toBeChecked()
    expect(screen.getByLabelText('Windows Baseline')).not.toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark`)).not.toBeChecked()
  })

  it('selects every category by default and clears all selections globally', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    expect(screen.getByRole('region', { name: 'Selection console' })).toHaveClass(
      'glass-surface',
      'target-selection-console'
    )
    expect(screen.getByText('No scope selected')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Select All' }))

    await waitFor(() => {
      expect(fetchOIBManifestMock).toHaveBeenCalled()
      expect(fetchCISBaselineManifestMock).toHaveBeenCalled()
    })

    expect(screen.getByText('Total: 17 categories (27 items)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review Selection' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Deselect All' }))

    await waitFor(() => {
      expect(screen.queryByText('Total: 17 categories (27 items)')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Review Selection' })).toBeDisabled()
    })
  })

  it('shows generic loading and empty states and clears an empty search result', async () => {
    const user = userEvent.setup()
    const dynamicGroupsDeferred = createDeferred<
      Array<{ displayName: string; description?: string; membershipRule?: string }>
    >()

    fetchDynamicGroupsMock.mockReturnValueOnce(dynamicGroupsDeferred.promise)
    fetchStaticGroupsMock.mockResolvedValueOnce([])

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('Entra Groups'))
    expect(await screen.findByText('Loading entra groups...')).toBeInTheDocument()
    // Continue must stay disabled while the item list loads, so an empty selection cannot be saved.
    expect(screen.getByRole('button', { name: 'Review Selection' })).toBeDisabled()

    dynamicGroupsDeferred.resolve([])

    expect(await screen.findByText('No items available.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review Selection' })).toBeDisabled()

    await user.type(screen.getByPlaceholderText('Search categories and policies...'), 'no-match-value')
    expect(await screen.findByText('No categories or policies match "no-match-value"')).toBeInTheDocument()

    await user.click(screen.getByText('Clear search'))
    await waitFor(() => {
      expect(screen.queryByText('No categories or policies match "no-match-value"')).not.toBeInTheDocument()
    })
  })

  it('shows baseline and CIS loading states while manifests are pending', async () => {
    const user = userEvent.setup()
    const baselineDeferred = createDeferred<OIBManifest>()
    const cisDeferred = createDeferred<CISBaselineManifest>()

    fetchOIBManifestMock.mockReturnValueOnce(baselineDeferred.promise)
    fetchCISBaselineManifestMock.mockReturnValueOnce(cisDeferred.promise)

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('OpenIntuneBaseline'))
    await user.click(screen.getByLabelText('CIS Intune Baselines'))

    expect(await screen.findByText('Loading baseline policies…')).toBeInTheDocument()
    expect(await screen.findByText('Loading CIS policies…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review Selection' })).toBeDisabled()

    await act(async () => {
      baselineDeferred.resolve(createOIBManifest())
      cisDeferred.resolve(createCISManifest())
    })

    const baselineRegion = getCategoryRegion('Select OpenIntuneBaseline Policies')
    const cisRegion = getCategoryRegion('Select CIS Benchmark Policies')

    await user.click(within(baselineRegion).getByText('Windows'))
    await user.click(within(cisRegion).getByText('Windows 11 Benchmarks'))

    expect(await screen.findByLabelText('Windows Baseline')).toBeChecked()
    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark`)).toBeChecked()
  })

  it('toggles baseline platforms between partial, full, and empty selection states', async () => {
    const user = userEvent.setup()

    fetchOIBManifestMock.mockResolvedValueOnce({
      totalFiles: 3,
      platforms: [
        {
          id: 'WINDOWS',
          name: 'Windows',
          count: 2,
        },
        {
          id: 'MACOS',
          name: 'macOS',
          count: 1,
        },
      ],
      files: [
        {
          path: 'windows/policy-1.json',
          platform: 'WINDOWS',
          policyType: 'Settings Catalog',
          displayName: 'Windows Security Baseline',
        },
        {
          path: 'windows/policy-2.json',
          platform: 'WINDOWS',
          policyType: 'Administrative Templates',
          displayName: 'Windows Defender Baseline',
        },
        {
          path: 'macos/policy-1.json',
          platform: 'MACOS',
          policyType: 'Settings Catalog',
          displayName: 'macOS Baseline',
        },
      ],
    })

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('OpenIntuneBaseline'))
    await waitFor(() => expect(fetchOIBManifestMock).toHaveBeenCalled())

    const baselineRegion = getCategoryRegion('Select OpenIntuneBaseline Policies')

    await user.click(within(baselineRegion).getByText('Windows'))
    expect(await screen.findByLabelText('Windows Security Baseline')).toBeChecked()
    expect(screen.getByLabelText('Windows Defender Baseline')).toBeChecked()

    await user.click(screen.getByLabelText('Windows Security Baseline'))
    expect(screen.getByText('1 of 2 policies selected')).toBeInTheDocument()

    const windowsBaselineCheckbox = document.getElementById('platform-WINDOWS')

    if (!(windowsBaselineCheckbox instanceof HTMLElement)) {
      throw new Error('Expected Windows baseline checkbox to be rendered')
    }

    expect(within(baselineRegion).getByRole('checkbox', { name: 'Windows' })).toBe(windowsBaselineCheckbox)
    expect(windowsBaselineCheckbox).toHaveAttribute('aria-checked', 'mixed')
    const platformExpandButton = within(baselineRegion).getByRole('button', { name: /^Windows/ })
    expect(platformExpandButton).toHaveAttribute('aria-expanded', 'true')
    expect(platformExpandButton).toHaveAttribute('aria-controls', 'platform-panel-WINDOWS')

    await user.click(windowsBaselineCheckbox)
    expect(screen.getByLabelText('Windows Security Baseline')).toBeChecked()
    expect(screen.getByLabelText('Windows Defender Baseline')).toBeChecked()

    await user.click(windowsBaselineCheckbox)
    expect(screen.getByLabelText('Windows Security Baseline')).not.toBeChecked()
    expect(screen.getByLabelText('Windows Defender Baseline')).not.toBeChecked()
    expect(screen.getByText('0 of 2 policies selected')).toBeInTheDocument()
  })

  it('toggles CIS categories between partial, full, and empty selection states', async () => {
    const user = userEvent.setup()

    fetchCISBaselineManifestMock.mockResolvedValueOnce({
      totalFiles: 3,
      categories: [
        {
          id: 'cis-windows-11',
          folder: 'Windows 11 Benchmarks',
          name: 'Windows 11 Benchmarks',
          description: 'Windows hardening',
          count: 2,
        },
        {
          id: 'cis-apple',
          folder: 'Apple Benchmarks',
          name: 'Apple Benchmarks',
          description: 'Apple hardening',
          count: 1,
        },
      ],
      files: [
        {
          path: 'cis/windows/policy-1.json',
          category: 'Windows 11 Benchmarks',
          subcategory: 'Windows',
          displayName: 'Windows CIS Benchmark 1',
        },
        {
          path: 'cis/windows/policy-2.json',
          category: 'Windows 11 Benchmarks',
          subcategory: 'Windows',
          displayName: 'Windows CIS Benchmark 2',
        },
        {
          path: 'cis/apple/policy-1.json',
          category: 'Apple Benchmarks',
          subcategory: 'Apple',
          displayName: 'Apple CIS Benchmark',
        },
      ],
    })

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('CIS Intune Baselines'))
    await waitFor(() => expect(fetchCISBaselineManifestMock).toHaveBeenCalled())

    const cisRegion = getCategoryRegion('Select CIS Benchmark Policies')

    await user.click(within(cisRegion).getByText('Windows 11 Benchmarks'))
    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 1`)).toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 2`)).toBeChecked()

    await user.click(screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 1`))
    expect(screen.getByText('1 of 2 policies selected')).toBeInTheDocument()

    const windowsCISCategoryCheckbox = document.getElementById('cis-cat-Windows 11 Benchmarks')

    if (!(windowsCISCategoryCheckbox instanceof HTMLElement)) {
      throw new Error('Expected Windows CIS category checkbox to be rendered')
    }

    const namedCISCheckbox = screen.getByRole('checkbox', { name: 'Windows 11 Benchmarks' })
    expect(namedCISCheckbox).toBe(windowsCISCategoryCheckbox)
    expect(namedCISCheckbox).toHaveAttribute('aria-checked', 'mixed')
    expect(namedCISCheckbox).toHaveAccessibleDescription('1 of 2 policies selected')

    const cisExpandButton = within(cisRegion).getByRole('button', { name: /^Windows 11 Benchmarks/ })
    expect(cisExpandButton).toHaveAttribute('aria-expanded', 'true')
    const cisPanelId = cisExpandButton.getAttribute('aria-controls')
    expect(cisPanelId).toBeTruthy()
    expect(document.getElementById(cisPanelId ?? '')).toContainElement(
      screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 1`)
    )

    await user.click(windowsCISCategoryCheckbox)
    expect(windowsCISCategoryCheckbox).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 1`)).toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 2`)).toBeChecked()

    await user.click(windowsCISCategoryCheckbox)
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 1`)).not.toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark 2`)).not.toBeChecked()
    expect(screen.getByText('0 of 2 policies selected')).toBeInTheDocument()
  })

  it('derives selected CIS category ids from selected policy paths on continue', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    await user.click(screen.getByLabelText('CIS Intune Baselines'))
    await waitFor(() => expect(fetchCISBaselineManifestMock).toHaveBeenCalled())

    const appleCategoryCheckbox = document.getElementById('cis-cat-Apple Benchmarks')

    if (!(appleCategoryCheckbox instanceof HTMLElement)) {
      throw new Error('Expected Apple CIS category checkbox to be rendered')
    }

    await user.click(appleCategoryCheckbox)
    await user.click(screen.getByRole('button', { name: 'Review Selection' }))

    expect(setSelectedTargets).toHaveBeenCalledWith(['cisBaseline'])
    expect(setSelectedCISCategories).toHaveBeenCalledWith(['cis-windows-11'])
    expect(setCategorySelections).toHaveBeenCalledWith({
      cisBaseline: { selectedItems: ['cis/windows/policy-1.json'] },
    })
  })

  it('removes only the deselected platform filter matches while keeping remaining platform selections', async () => {
    const user = userEvent.setup()

    fetchDynamicGroupsMock.mockResolvedValueOnce([
      {
        displayName: `${IMPORT_PREFIX}Windows Devices`,
        description: 'Windows device group',
        membershipRule: '(device.deviceOSType -contains "Windows")',
      },
      {
        displayName: `${IMPORT_PREFIX}Mac Devices`,
        description: 'macOS device group',
        membershipRule: '(device.deviceOSType -contains "Mac")',
      },
      {
        displayName: `${IMPORT_PREFIX}Cross Platform Devices`,
        description: 'Windows and macOS device group',
        membershipRule: '(device.deviceOSType -contains "Windows") or (device.deviceOSType -contains "Mac")',
      },
    ])
    fetchCISBaselineManifestMock.mockResolvedValueOnce({
      totalFiles: 2,
      categories: [
        {
          id: 'cis-windows-11',
          folder: 'Windows 11 Benchmarks',
          name: 'Windows 11 Benchmarks',
          description: 'Windows hardening',
          count: 1,
        },
        {
          id: 'cis-apple',
          folder: 'macOS Benchmarks',
          name: 'macOS Benchmarks',
          description: 'macOS hardening',
          count: 1,
        },
      ],
      files: [
        {
          path: 'cis/windows/policy-1.json',
          category: 'Windows 11 Benchmarks',
          subcategory: 'Windows',
          displayName: 'Windows CIS Benchmark',
        },
        {
          path: 'cis/macos/policy-1.json',
          category: 'macOS Benchmarks',
          subcategory: 'macOS',
          displayName: 'macOS CIS Benchmark',
        },
      ],
    })

    render(<TargetSelectionHarness />)

    const windowsPlatformFilter = document.getElementById('platform-filter-windows')
    const macosPlatformFilter = document.getElementById('platform-filter-macos')

    if (!(windowsPlatformFilter instanceof HTMLElement) || !(macosPlatformFilter instanceof HTMLElement)) {
      throw new Error('Expected platform filter checkboxes to be rendered')
    }

    await user.click(windowsPlatformFilter)
    await user.click(macosPlatformFilter)

    await waitFor(() => {
      expect(fetchDynamicGroupsMock).toHaveBeenCalled()
      expect(fetchOIBManifestMock).toHaveBeenCalled()
      expect(fetchCISBaselineManifestMock).toHaveBeenCalled()
    })

    await user.click(windowsPlatformFilter)

    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Mac Devices`)).toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Cross Platform Devices`)).toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}Windows Devices`)).not.toBeChecked()

    await user.click(within(getCategoryRegion('Select OpenIntuneBaseline Policies')).getByText('Windows'))
    await user.click(within(getCategoryRegion('Select OpenIntuneBaseline Policies')).getByText('macOS'))
    expect(await screen.findByLabelText('Windows Baseline')).not.toBeChecked()
    expect(screen.getByLabelText('macOS Baseline')).toBeChecked()

    await user.click(within(getCategoryRegion('Select CIS Benchmark Policies')).getByText('Windows 11 Benchmarks'))
    await user.click(within(getCategoryRegion('Select CIS Benchmark Policies')).getByText('macOS Benchmarks'))
    expect(await screen.findByLabelText(`${IMPORT_PREFIX}Windows CIS Benchmark`)).not.toBeChecked()
    expect(screen.getByLabelText(`${IMPORT_PREFIX}macOS CIS Benchmark`)).toBeChecked()
  }, 15000)

  it('customizes the Autopilot Branding app and keeps the customization with its selection', async () => {
    const user = userEvent.setup()
    const autopilotBranding = 'Autopilot Branding (Cleanup) - [IHD]'

    useWizardStateMock.mockReturnValue({
      state: createState({
        selectedTargets: ['win32Apps'],
        categorySelections: { win32Apps: { selectedItems: [autopilotBranding, '7-Zip - [IHD]'] } },
      }),
      setSelectedTargets,
      setSelectedCISCategories,
      setBaselineSelection,
      setCategorySelections,
      nextStep,
      previousStep,
    })

    render(<TargetSelectionHarness />)

    const expand = screen.queryByRole('button', { name: 'Expand Win32 Apps' })
    if (expand) await user.click(expand)
    // Only the Autopilot Branding item has a Customize button.
    expect(await screen.findAllByRole('button', { name: 'Customize Autopilot Branding' })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Customize Autopilot Branding' }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('checkbox', { name: /MSTeams/ }))
    await user.click(within(dialog).getByRole('switch', { name: /Update Edge/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Customized')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Review Selection' }))
    const selections = setCategorySelections.mock.calls[0][0]
    expect(selections.win32Apps.selectedItems).toEqual([autopilotBranding, '7-Zip - [IHD]'])
    expect(selections.win32Apps.autopilotBranding.removedApps).toContain('MSTeams')
    expect(selections.win32Apps.autopilotBranding.enabledTasks).not.toContain('Update-ABEdge')
  })

  it('drops the customization when the Autopilot Branding app is not selected, and hides it in delete mode', async () => {
    const user = userEvent.setup()
    const customization = { removedApps: ['MSTeams'], enabledTasks: [] }

    useWizardStateMock.mockReturnValue({
      state: createState({
        operationMode: 'delete',
        selectedTargets: ['win32Apps'],
        categorySelections: {
          win32Apps: { selectedItems: ['7-Zip - [IHD]'], autopilotBranding: customization },
        } as WizardState['categorySelections'],
      }),
      setSelectedTargets,
      setSelectedCISCategories,
      setBaselineSelection,
      setCategorySelections,
      nextStep,
      previousStep,
    })

    render(<TargetSelectionHarness />)

    const expand = screen.queryByRole('button', { name: 'Expand Win32 Apps' })
    if (expand) await user.click(expand)
    expect(await screen.findByLabelText('7-Zip - [IHD]')).toBeChecked()
    expect(screen.queryByRole('button', { name: 'Customize Autopilot Branding' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Review Selection' }))
    expect(setCategorySelections).toHaveBeenCalledWith({ win32Apps: { selectedItems: ['7-Zip - [IHD]'] } })
  })

  it('merges baseline path-only search matches in Select All and Deselect All without overwriting them', async () => {
    const user = userEvent.setup()

    render(<TargetSelectionHarness />)

    // Load baseline items (displayName = file path such as "windows/policy-1.json") and manifest.
    await user.click(screen.getByLabelText('OpenIntuneBaseline'))
    await waitFor(() => expect(fetchOIBManifestMock).toHaveBeenCalled())

    const baselineRegion = getCategoryRegion('Select OpenIntuneBaseline Policies')
    await user.click(within(baselineRegion).getByText('Windows'))
    await user.click(within(baselineRegion).getByText('macOS'))
    expect(await screen.findByLabelText('Windows Baseline')).toBeChecked()
    expect(screen.getByLabelText('macOS Baseline')).toBeChecked()

    // Search for a substring present only in baseline file paths (".json"), not in displayName/platform/policyType.
    await user.type(screen.getByPlaceholderText('Search categories and policies...'), '.json')

    // Deselect All should remove path-matched baseline policies rather than restoring them from original state.
    await user.click(screen.getByRole('button', { name: 'Deselect All' }))
    await user.click(screen.getByRole('button', { name: 'Clear search' }))

    expect(await screen.findByLabelText('Windows Baseline')).not.toBeChecked()
    expect(screen.getByLabelText('macOS Baseline')).not.toBeChecked()

    // Select All with the same path-only search should re-select path-matched baseline policies rather than clobbering with [].
    await user.type(screen.getByPlaceholderText('Search categories and policies...'), '.json')
    await user.click(screen.getByRole('button', { name: 'Select All' }))
    await user.click(screen.getByRole('button', { name: 'Clear search' }))

    expect(await screen.findByLabelText('Windows Baseline')).toBeChecked()
    expect(screen.getByLabelText('macOS Baseline')).toBeChecked()
  })
})
