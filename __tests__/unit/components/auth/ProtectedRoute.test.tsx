import { beforeEach, describe, expect, it, vi } from 'vitest'

import { render, screen, waitFor } from '@testing-library/react'
import { ProtectedRoute, SIGN_IN_REQUIRED_PATH } from '@/components/auth/ProtectedRoute'
import { AuthUnavailableContext } from '@/components/auth/AuthAvailability'

const replace = vi.fn()
const isAuthenticated = vi.fn()
const inProgress = vi.fn()

vi.mock('@azure/msal-react', () => ({
  useIsAuthenticated: () => isAuthenticated(),
  useMsal: () => ({ inProgress: inProgress() }),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
}))

describe('ProtectedRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    inProgress.mockReturnValue('none')
  })

  it('redirects unauthenticated users to the home page with a sign-in hint', async () => {
    isAuthenticated.mockReturnValue(false)

    render(
      <ProtectedRoute>
        <span>Secret content</span>
      </ProtectedRoute>
    )

    expect(screen.queryByText('Secret content')).not.toBeInTheDocument()

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/?signin=required')
    })
    expect(SIGN_IN_REQUIRED_PATH).toBe('/?signin=required')
  })

  it.each(['startup', 'handleRedirect'])('waits without redirecting while MSAL is in %s', (status) => {
    isAuthenticated.mockReturnValue(false)
    inProgress.mockReturnValue(status)

    render(
      <ProtectedRoute>
        <span>Secret content</span>
      </ProtectedRoute>
    )

    expect(screen.queryByText('Secret content')).not.toBeInTheDocument()
    expect(replace).not.toHaveBeenCalled()
  })

  // MSAL reports a window that the user closed as open for minutes.
  it.each(['acquireToken', 'logout'])(
    'redirects at once while an earlier Microsoft window counts as open (%s)',
    async (status) => {
      isAuthenticated.mockReturnValue(false)
      inProgress.mockReturnValue(status)

      render(
        <ProtectedRoute>
          <span>Secret content</span>
        </ProtectedRoute>
      )

      await waitFor(() => expect(replace).toHaveBeenCalledWith(SIGN_IN_REQUIRED_PATH))
    }
  )

  it('shows a message during sign-out, then goes home without the sign-in hint', async () => {
    const page = (
      <ProtectedRoute>
        <span>Secret content</span>
      </ProtectedRoute>
    )
    isAuthenticated.mockReturnValue(true)
    const { rerender } = render(page)

    isAuthenticated.mockReturnValue(false)
    inProgress.mockReturnValue('logout')
    rerender(
      <ProtectedRoute>
        <span>Secret content</span>
      </ProtectedRoute>
    )
    expect(screen.getByRole('status')).toHaveTextContent('Signing out…')
    expect(screen.queryByText('Secret content')).not.toBeInTheDocument()
    expect(replace).not.toHaveBeenCalled()

    inProgress.mockReturnValue('none')
    rerender(
      <ProtectedRoute>
        <span>Secret content</span>
      </ProtectedRoute>
    )
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'))
    expect(replace).not.toHaveBeenCalledWith(SIGN_IN_REQUIRED_PATH)
  })

  it('renders children for authenticated users', () => {
    isAuthenticated.mockReturnValue(true)

    render(
      <ProtectedRoute>
        <span>Secret content</span>
      </ProtectedRoute>
    )

    expect(screen.getByText('Secret content')).toBeInTheDocument()
    expect(replace).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'shows a full-page error with a home link when MSAL is unavailable (authenticated: %s)',
    (authenticated) => {
      // msal-react stays in startup after an initialization failure.
      isAuthenticated.mockReturnValue(authenticated)
      inProgress.mockReturnValue('startup')

      render(
        <AuthUnavailableContext.Provider value="MSAL initialization failed">
          <ProtectedRoute>
            <span>Secret content</span>
          </ProtectedRoute>
        </AuthUnavailableContext.Provider>
      )

      expect(screen.getByRole('alert')).toHaveTextContent('Sign-in is unavailable')
      expect(screen.getByRole('alert')).toHaveTextContent('MSAL initialization failed')
      expect(screen.getByRole('link', { name: 'Back to home page' })).toHaveAttribute('href', '/')
      expect(screen.queryByText('Secret content')).not.toBeInTheDocument()
      expect(replace).not.toHaveBeenCalled()
    }
  )
})
