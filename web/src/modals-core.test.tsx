// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ServerRequest } from '@hermes/shared/json-rpc-channel'
import { backTop } from './backstack'
import { ModelSheet, RequestSheet, resetModalsUiForTest, type ModalsBundle } from './components/ModalsCore'
import * as gateway from './gateway'
import { getState, setState } from './store'

const stubBundle = (): ModalsBundle => ({
  BtwActive: () => null,
  StatsCardGate: () => null,
  WhatsNewReady: () => null,
  StarCardReady: () => null,
  ReportSheet: () => null,
  ModelSheet: () => <div data-testid="loaded-model">Loaded ModelSheet</div>,
  CommandsSheet: () => null,
  GoalSheet: () => null,
  ContextSheet: () => null,
  RollbackSheet: () => null,
  SessionActionsSheet: () => null,
  StatusSheet: () => null,
  ChatMenuSheet: () => null,
  DraftMenuSheet: () => null,
  RequestSheet: () => <div data-testid="loaded-req">Loaded RequestSheet</div>
})

describe('ModalsCore fallbacks and sheet-open sync', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    delete document.documentElement.dataset.sheetOpen
    setState({ sheet: null, toasts: [] })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    resetModalsUiForTest(null)
    delete document.documentElement.dataset.sheetOpen
    vi.restoreAllMocks()
  })

  test('shows loading fallback, syncs data-sheet-open, and lets Android back dismiss it', async () => {
    resetModalsUiForTest(() => new Promise(() => {}))
    setState({ sheet: 'model' })
    await act(async () => {
      root.render(<ModelSheet />)
    })
    expect(document.documentElement.dataset.sheetOpen).toBe('1')
    expect(host.textContent).toContain('Loading…')
    expect(backTop()).toBe(true)
    expect(getState().sheet).toBeNull()
    await act(async () => root.unmount())
    expect(document.documentElement.dataset.sheetOpen).toBeUndefined()
  })

  test('shows Retry + Close fallback and toast on chunk load failure, and recovers on Retry', async () => {
    let calls = 0
    resetModalsUiForTest(async () => {
      calls++
      if (calls === 1) throw new Error('chunk failed')
      return stubBundle()
    })
    setState({ sheet: 'model' })
    await act(async () => {
      root.render(<ModelSheet />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).toContain('Couldn’t load this panel.')
    expect(getState().toasts.some(t => /Couldn’t load this panel/.test(t.text))).toBe(true)

    const retryBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Retry')!
    expect(retryBtn).toBeTruthy()
    await act(async () => {
      retryBtn.click()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="loaded-model"]')).not.toBeNull()
  })

  test('renders inline Allow/Deny fallback for approvals while chunk is loading or failed', async () => {
    resetModalsUiForTest(async () => {
      throw new Error('offline')
    })
    const ansSpy = vi.spyOn(gateway, 'answerRequest').mockReturnValue(true)
    const req: ServerRequest = {
      id: 'req-1',
      method: 'approval',
      params: { tool_name: 'terminal', command: 'ls -la', description: 'List files' },
      respond: () => {},
      fail: () => {}
    }
    await act(async () => {
      root.render(<RequestSheet req={req} />)
      await Promise.resolve()
    })
    expect(document.documentElement.dataset.sheetOpen).toBe('1')
    expect(host.textContent).toContain('Approve terminal?')
    expect(host.textContent).toContain('ls -la')
    const denyBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Deny')!
    const allowBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Allow once')!
    expect(denyBtn).toBeTruthy()
    expect(allowBtn).toBeTruthy()
    await act(async () => denyBtn.click())
    expect(ansSpy).toHaveBeenCalledWith(req, { choice: 'deny' })
  })
})
