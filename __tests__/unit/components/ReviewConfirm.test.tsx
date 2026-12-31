import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { render, screen } from '@testing-library/react'
import { ReviewConfirm } from '@/components/wizard/ReviewConfirm'
import { SettingsProvider } from '@/hooks/useSettings'
import type { WizardState } from '@/types/hydration'
import type { PrerequisiteCheckResult } from '@/types/prerequisites'
import { EXECUTION_RECORD_STORAGE_KEY } from '@/lib/storageKeys'
import {
  beginExecution,
  forceResetExecutionSessionForTests,
  resetExecutionSession
} from '@/lib/hydration/executionStateStore'

const setConfirmed = vi.fn()
const setUpdateExisting = vi.fn()
const runConflictCheck = vi.fn()
const previousStep = vi.fn()
const push = vi.fn()
const getEstimatedTaskCount = vi.fn()
const getEstimatedCategoryCount = vi.fn()
const useWizardState = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push })
}))

vi.mock('@/hooks/useWizardState', () => ({
  useWizardState: () => useWizardState()
}))

vi.mock('@/lib/hydration/drift/scan', () => ({
  runConflictCheck: (...args: unknown[]) => runConflictCheck(...args)
}))

vi.mock('@/lib/graph/client', () => ({ createGraphClient: () => ({}) }))

vi.mock('@/lib/hydration/taskQueue', () => ({
  getEstimatedTaskCount: (...args: unknown[]) => getEstimatedTaskCount(...args),
  getEstimatedCategoryCount: (...args: unknown[]) => getEstimatedCategoryCount(...args)
}))

function createPrerequisites(overrides: Partial<PrerequisiteCheckResult> = {}): PrerequisiteCheckResult {
  return {
    organization: { id: 'org-1', displayName: 'Contoso' },
    licenses: null,
    permissions: null,
    isValid: true,
    warnings: [],
    errors: [],
    timestamp: new Date('2026-04-26T09:00:00.000Z'),
    ...overrides
  }
}

function createState(overrides: Partial<WizardState> = {}): WizardState {
  return {
    currentStep: 4,
    isPreview: true,
    selectedTargets: ['groups'],
    selectedCISCategories: [],
    confirmed: false,
    operationMode: 'create',
    tenantConfig: {
      tenantId: 'tenant-123',
      homeAccountId: 'home-tenant-123',
      tenantName: 'Contoso',
      cloudEnvironment: 'global'
    },
    prerequisiteResult: createPrerequisites(),
    ...overrides
  }
}

function renderReviewConfirm(): void {
  render(
    <SettingsProvider>
      <ReviewConfirm />
    </SettingsProvider>
  )
}

describe('ReviewConfirm', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    forceResetExecutionSessionForTests()
    getEstimatedTaskCount.mockReturnValue(12)
    getEstimatedCategoryCount.mockReturnValue(3)
    useWizardState.mockReturnValue({
      state: createState(),
      setConfirmed,
      setUpdateExisting,
      previousStep
    })
  })

  it('lists the apps that a customized Autopilot Branding app removes and the tasks that run', () => {
    useWizardState.mockReturnValue({
      state: createState({
        selectedTargets: ['win32Apps'],
        categorySelections: {
          win32Apps: {
            selectedItems: ['Autopilot Branding (Cleanup) - [IHD]'],
            autopilotBranding: { removedApps: ['Clipchamp.Clipchamp', '9NHT9RB2F4HD'], enabledTasks: ['Hide-ABWidgets'] },
          },
        },
      }),
      setConfirmed,
      setUpdateExisting,
      previousStep
    })

    renderReviewConfirm()

    const section = screen.getByRole('region', { name: 'Autopilot Branding (customized)' })
    expect(section).toHaveTextContent('Apps to remove (2)')
    expect(section).toHaveTextContent('Clipchamp (Clipchamp.Clipchamp)')
    expect(section).toHaveTextContent('Microsoft Copilot (9NHT9RB2F4HD)')
    expect(section).toHaveTextContent('Tasks that run (2)')
    expect(section).toHaveTextContent('Hide-ABWidgets')
    expect(section).toHaveTextContent('Remove-ABProvisionedApps')
    expect(section).not.toHaveTextContent('Update-ABEdge')
    expect(section).toHaveTextContent('Create skips an app that already exists.')
  })

  it('shows no Autopilot Branding section without a customization or in delete mode', () => {
    const categorySelections = {
      win32Apps: {
        selectedItems: ['Autopilot Branding (Cleanup) - [IHD]'],
        autopilotBranding: { removedApps: ['MSTeams' as const], enabledTasks: [] },
      },
    }
    useWizardState.mockReturnValue({
      state: createState({ operationMode: 'delete', selectedTargets: ['win32Apps'], categorySelections }),
      setConfirmed,
      setUpdateExisting,
      previousStep
    })
    const { unmount } = render(
      <SettingsProvider>
        <ReviewConfirm />
      </SettingsProvider>
    )
    expect(screen.queryByRole('region', { name: 'Autopilot Branding (customized)' })).not.toBeInTheDocument()
    unmount()

    useWizardState.mockReturnValue({
      state: createState({ selectedTargets: ['win32Apps'], categorySelections: { win32Apps: { selectedItems: [] } } }),
      setConfirmed,
      setUpdateExisting,
      previousStep
    })
    renderReviewConfirm()
    expect(screen.queryByRole('region', { name: 'Autopilot Branding (customized)' })).not.toBeInTheDocument()
  })

  it('blurs the tenant identity in the execution brief when Demo Mode is on', () => {
    localStorage.setItem('app-settings:v1', JSON.stringify({ stopOnFirstError: false, demoMode: true }))

    renderReviewConfirm()

    expect(screen.getByText('Contoso')).toHaveClass('demo-sensitive-data')
    expect(screen.getByText('tenant-123')).toHaveClass('demo-sensitive-data')
  })

  it('lets preview runs start immediately and routes to the dashboard', async () => {
    const user = userEvent.setup()
    sessionStorage.setItem(EXECUTION_RECORD_STORAGE_KEY, '{"stale":true}')
    renderReviewConfirm()

    expect(screen.getByText('Preview mode')).toHaveClass('text-white')
    expect(screen.getByText(/Preview mode will check/)).toHaveClass('text-slate-200')
    expect(screen.getByText('No approval required')).toBeInTheDocument()
    expect(screen.getAllByText('12 objects').length).toBeGreaterThan(0)
    expect(screen.getByText('Read only')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preview Create' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Preview Create' }))

    expect(setConfirmed).toHaveBeenCalledWith(true)
    expect(sessionStorage.getItem(EXECUTION_RECORD_STORAGE_KEY)).toBeNull()
    expect(push).toHaveBeenCalledWith('/dashboard')
  })

  it('requires acknowledgement for live runs and surfaces readiness notices', async () => {
    const user = userEvent.setup()
    useWizardState.mockReturnValue({
      state: createState({
        isPreview: false,
        selectedTargets: ['conditionalAccess', 'groups'],
        prerequisiteResult: createPrerequisites({
          isValid: false,
          warnings: ['Tenant has custom naming policies'],
          errors: ['Conditional access license missing']
        })
      }),
      setConfirmed,
      setUpdateExisting,
      previousStep
    })

    renderReviewConfirm()

    const startButton = screen.getByRole('button', { name: 'Start Hydration' })
    expect(startButton).toBeDisabled()
    expect(screen.getByText('Conditional Access reminder')).toBeInTheDocument()
    expect(screen.getByText('Conditional access license missing')).toBeInTheDocument()
    expect(screen.getByText('Tenant has custom naming policies')).toBeInTheDocument()
    const acknowledgementLabel = screen.getByText('I understand this run will modify my Intune tenant')
    const acknowledgementDescription = screen.getByText(/^This operation will/i)
    const acknowledgement = acknowledgementLabel.closest('.live-acknowledgement')
    expect(acknowledgementLabel).toHaveClass('live-acknowledgement__title')
    expect(acknowledgementDescription).toHaveClass('live-acknowledgement__copy')
    expect(acknowledgement).toHaveClass('live-acknowledgement')
    expect(screen.getByText('Human approval required')).toBeInTheDocument()
    expect(screen.getByText('Awaiting approval')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /i understand this run will modify my intune tenant/i })).toHaveClass(
      'live-acknowledgement__checkbox'
    )

    await user.click(screen.getByRole('checkbox', { name: /i understand this run will modify my intune tenant/i }))
    expect(startButton).toBeEnabled()
    expect(screen.getByText('Approved')).toBeInTheDocument()

    await user.click(startButton)
    expect(setConfirmed).toHaveBeenCalledWith(true)
  })

  it('does not start another run while hydration is active', () => {
    beginExecution({
      tenantId: 'tenant-123',
      homeAccountId: 'home-tenant-123',
      operationMode: 'create',
      isPreview: true,
      selectedObjectCount: 1
    })

    renderReviewConfirm()

    expect(screen.getByRole('button', { name: 'Preview Create' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('A hydration run is active')
  })

  it('asks the user to wait while a hidden previous run stops', () => {
    beginExecution({
      tenantId: 'tenant-123',
      homeAccountId: 'home-tenant-123',
      operationMode: 'create',
      isPreview: true,
      selectedObjectCount: 1
    })
    resetExecutionSession()

    renderReviewConfirm()

    expect(screen.getByRole('status')).toHaveTextContent('The previous run is stopping')
    expect(screen.getByRole('status')).not.toHaveTextContent('Return to the dashboard')
    expect(screen.getByRole('button', { name: 'Preview Create' })).toBeDisabled()
  })

  it('starts with "Skip existing" and does not update existing objects by default', async () => {
    const user = userEvent.setup()
    renderReviewConfirm()

    expect(screen.getByRole('radio', { name: 'Skip existing (default)' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Update existing kit objects to match the template' })).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Preview Create' }))
    expect(setUpdateExisting).toHaveBeenCalledWith(false)
    expect(setConfirmed).toHaveBeenCalledWith(true)
  })

  it('needs its own confirmation of the update count before a live run can update objects', async () => {
    const user = userEvent.setup()
    useWizardState.mockReturnValue({
      state: createState({ isPreview: false }),
      setConfirmed,
      setUpdateExisting,
      previousStep
    })
    const differs = {
      status: 'differs',
      reason: '1 setting differs.',
      differences: [{ path: 'membershipRule', template: '"a"', tenant: '"b"' }]
    }
    runConflictCheck.mockResolvedValue({
      checked: 3,
      conflicts: [
        { taskId: 't1', category: 'groups', itemName: 'Kit group', existingId: 'g1', existingName: 'Kit group', marker: 'present', comparison: differs },
        { taskId: 't2', category: 'groups', itemName: 'Admin group', existingId: 'g2', existingName: 'Admin group', marker: 'missing', comparison: differs },
        { taskId: 't3', category: 'compliance', itemName: 'Policy', existingId: 'p1', existingName: 'Policy', marker: 'present', comparison: differs }
      ],
      unchecked: []
    })
    renderReviewConfirm()

    await user.click(screen.getByRole('checkbox', { name: /i understand this run will modify my intune tenant/i }))
    const startButton = screen.getByRole('button', { name: 'Start Hydration' })
    expect(startButton).toBeEnabled()

    await user.click(screen.getByRole('radio', { name: 'Update existing kit objects to match the template' }))
    expect(startButton).toBeDisabled()
    expect(screen.getByText('Run the existing-objects check to count the objects that would be updated.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Check existing objects' }))
    // Only the kit-marked group can be updated: no marker and unsupported types are not counted.
    const confirmation = await screen.findByRole('checkbox', { name: 'I confirm the update of 1 existing kit object(s) to match the template' })
    expect(startButton).toBeDisabled()

    await user.click(confirmation)
    expect(startButton).toBeEnabled()
    await user.click(startButton)
    expect(setUpdateExisting).toHaveBeenCalledWith(true)
  })

  it('shows the Cloud PKI revocation notice on create runs when cloudPki is selected', () => {
    useWizardState.mockReturnValue({
      state: createState({
        operationMode: 'create',
        selectedTargets: ['cloudPki'],
      }),
      setConfirmed,
      setUpdateExisting,
      previousStep
    })

    renderReviewConfirm()

    expect(screen.getByText('Cloud PKI certification authority notice')).toBeInTheDocument()
    expect(screen.getByText(/Delete mode never pauses or revokes CAs/i)).toBeInTheDocument()
  })
})
