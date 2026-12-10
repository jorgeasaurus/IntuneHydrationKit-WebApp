import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { render, screen, waitFor } from '@testing-library/react'
import { SettingsModal } from '@/components/SettingsModal'
import { SettingsProvider } from '@/hooks/useSettings'

const DEFAULT_SETTINGS = {
  stopOnFirstError: false,
  demoMode: false,
  notifyOnCompletion: false,
} as const

describe('SettingsModal', () => {
  let storage = new Map<string, string>()

  beforeEach(() => {
    storage = new Map<string, string>()

    Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
      configurable: true,
      value: vi.fn(() => false),
    })
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: vi.fn(),
    })
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
      configurable: true,
      value: vi.fn(),
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })

    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value)
      },
      removeItem: (key: string) => {
        storage.delete(key)
      },
      clear: () => {
        storage.clear()
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('persists updated settings when saved', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()

    render(
      <SettingsProvider>
        <SettingsModal open onOpenChange={onOpenChange} />
      </SettingsProvider>
    )

    await user.click(screen.getByRole('switch', { name: /stop on first error/i }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(JSON.parse(window.localStorage.getItem('app-settings:v1') ?? 'null')).toEqual({
      stopOnFirstError: true,
      demoMode: false,
      notifyOnCompletion: false,
    })
  })

  it('persists Demo Mode when saved', async () => {
    const user = userEvent.setup()

    render(
      <SettingsProvider>
        <SettingsModal open onOpenChange={vi.fn()} />
      </SettingsProvider>
    )

    await user.click(screen.getByRole('switch', { name: /demo mode/i }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    expect(JSON.parse(window.localStorage.getItem('app-settings:v1') ?? 'null')).toEqual({
      stopOnFirstError: false,
      demoMode: true,
      notifyOnCompletion: false,
    })
  })

  it('discards unsaved changes when cancelled', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()

    window.localStorage.setItem('app-settings:v1', JSON.stringify(DEFAULT_SETTINGS))

    render(
      <SettingsProvider>
        <SettingsModal open onOpenChange={onOpenChange} />
      </SettingsProvider>
    )

    await user.click(screen.getByRole('switch', { name: /stop on first error/i }))
    await user.click(screen.getByRole('button', { name: /cancel/i }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(JSON.parse(window.localStorage.getItem('app-settings:v1') ?? 'null')).toEqual(DEFAULT_SETTINGS)
  })

  it('persists reset defaults only after save', async () => {
    const user = userEvent.setup()
    const stored = { stopOnFirstError: true, demoMode: true, notifyOnCompletion: false }

    window.localStorage.setItem('app-settings:v1', JSON.stringify(stored))

    render(
      <SettingsProvider>
        <SettingsModal open onOpenChange={vi.fn()} />
      </SettingsProvider>
    )

    await user.click(screen.getByRole('button', { name: /reset to defaults/i }))

    expect(screen.getByRole('switch', { name: /stop on first error/i })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: /demo mode/i })).not.toBeChecked()
    expect(JSON.parse(window.localStorage.getItem('app-settings:v1') ?? 'null')).toEqual(stored)

    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => {
      expect(JSON.parse(window.localStorage.getItem('app-settings:v1') ?? 'null')).toEqual(DEFAULT_SETTINGS)
    })
  })

  it('keeps stored settings when reset is followed by cancel', async () => {
    const user = userEvent.setup()
    const stored = { stopOnFirstError: true, demoMode: true, notifyOnCompletion: false }

    window.localStorage.setItem('app-settings:v1', JSON.stringify(stored))

    render(
      <SettingsProvider>
        <SettingsModal open onOpenChange={vi.fn()} />
      </SettingsProvider>
    )

    await user.click(screen.getByRole('button', { name: /reset to defaults/i }))
    await user.click(screen.getByRole('button', { name: /cancel/i }))

    expect(JSON.parse(window.localStorage.getItem('app-settings:v1') ?? 'null')).toEqual(stored)
  })

  it('does not retain a cancelled or dismissed draft when reopened', async () => {
    const user = userEvent.setup()
    window.localStorage.setItem('app-settings:v1', JSON.stringify(DEFAULT_SETTINGS))

    const { rerender } = render(
      <SettingsProvider>
        <SettingsModal open onOpenChange={vi.fn()} />
      </SettingsProvider>
    )

    // Edit draft, cancel, and reopen immediately
    await user.click(screen.getByRole('switch', { name: /stop on first error/i }))
    expect(screen.getByRole('switch', { name: /stop on first error/i })).toBeChecked()
    await user.click(screen.getByRole('button', { name: /cancel/i }))

    rerender(
      <SettingsProvider>
        <SettingsModal open={false} onOpenChange={vi.fn()} />
      </SettingsProvider>
    )
    rerender(
      <SettingsProvider>
        <SettingsModal open onOpenChange={vi.fn()} />
      </SettingsProvider>
    )

    expect(screen.getByRole('switch', { name: /stop on first error/i })).not.toBeChecked()

    // Edit draft, close without clicking Cancel (e.g. Escape/overlay), reopen, and Save
    await user.click(screen.getByRole('switch', { name: /demo mode/i }))
    expect(screen.getByRole('switch', { name: /demo mode/i })).toBeChecked()

    rerender(
      <SettingsProvider>
        <SettingsModal open={false} onOpenChange={vi.fn()} />
      </SettingsProvider>
    )
    rerender(
      <SettingsProvider>
        <SettingsModal open onOpenChange={vi.fn()} />
      </SettingsProvider>
    )

    expect(screen.getByRole('switch', { name: /demo mode/i })).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    expect(JSON.parse(window.localStorage.getItem('app-settings:v1') ?? 'null')).toEqual(DEFAULT_SETTINGS)
  })
})
