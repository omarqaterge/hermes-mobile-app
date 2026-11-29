// @vitest-environment happy-dom
// Advanced settings (ConfigTab): a boolean switch flips optimistically and reverts when PUT /api/config fails.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: vi.fn()
}))

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, api: mocks.api }
})

import { SettingsScreen } from './components/Settings'
import { openSettingsOn } from './settings-open'
import { setState } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Advanced settings boolean switch', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.api.mockReset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    setState({
      conn: 'open',
      profile: 'default',
      profiles: [{ name: 'default', path: '/root/.hermes', is_default: true, model: 'mock-model', provider: 'mock' }],
      screen: 'settings',
      toasts: []
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    setState({ screen: null, toasts: [] })
  })

  it('reverts the switch when saving fails', async () => {
    let configReads = 0
    mocks.api.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path === '/api/config/schema') {
        return {
          fields: { 'checkpoints.enabled': { type: 'boolean', description: 'Snapshot files', category: 'checkpoints' } },
          category_order: ['checkpoints']
        }
      }
      if (method === 'GET' && path.startsWith('/api/config?')) {
        configReads++
        return { checkpoints: { enabled: false } }
      }
      if (method === 'PUT' && path.startsWith('/api/config?')) {
        throw new Error('save failed')
      }
      return {}
    })

    openSettingsOn('config', 'close', 'checkpoints.enabled')
    await act(async () => {
      root.render(<SettingsScreen />)
    })
    // Wait for schema + config load.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    const sw = host.querySelector('button[role="switch"]') as HTMLButtonElement | null
    expect(sw).toBeTruthy()
    expect(sw?.getAttribute('aria-checked')).toBe('false')
    const readsBefore = configReads

    await act(async () => {
      sw!.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(configReads).toBeGreaterThan(readsBefore)
    expect(host.querySelector('button[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  })
})
