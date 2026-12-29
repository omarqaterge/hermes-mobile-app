// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./api', () => ({
  api: vi.fn(async () => ({ children: [], segments: [] }))
}))

import { Composer } from './components/Composer'
import { QueuedDock } from './components/Queued'
import { client, drainQueue } from './gateway'
import { clearQueue, enqueue, isPaused, queuedFor, setPaused } from './queue'
import { getState, setState, type ActiveSession } from './store'

function makeChat(storedId = 'chat-q', patch: Partial<ActiveSession> = {}): ActiveSession {
  return {
    runtimeId: `rt-${storedId}`,
    storedId,
    profile: 'default',
    title: 'Queue test',
    info: { model: 'm', provider: 'p', yolo: false } as ActiveSession['info'],
    items: [],
    running: false,
    status: '',
    usage: null,
    ctx: null,
    tps: null,
    todos: [],
    openAssistantId: null,
    attachments: [],
    turnStart: null,
    goal: null,
    ...patch
  }
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('Collapsible Queued Dock', () => {
  let host: HTMLDivElement
  let root: Root
  let rpcs: Array<{ method: string; params: Record<string, unknown> }>
  let failRpc: string | null

  beforeEach(() => {
    localStorage.clear()
    clearQueue('chat-q')
    clearQueue('chat-other')
    rpcs = []
    failRpc = null
    vi.spyOn(client, 'request').mockImplementation(((method: string, params: Record<string, unknown> = {}) => {
      rpcs.push({ method, params })
      if (failRpc && method === failRpc) return Promise.reject(new Error('rpc failed'))
      return Promise.resolve({})
    }) as typeof client.request)
    setState({
      active: makeChat('chat-q', { running: true }),
      sessions: [],
      opening: null,
      preview: null,
      conn: 'open',
      profile: 'default',
      requests: [],
      toasts: []
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    clearQueue('chat-q')
    clearQueue('chat-other')
    setState({ active: null, opening: null, requests: [], toasts: [] })
    localStorage.clear()
    vi.restoreAllMocks()
  })

  const renderDock = async () => {
    await act(async () => {
      root.render(<QueuedDock />)
    })
  }

  const renderComposerAndDock = async () => {
    await act(async () => {
      root.render(
        <>
          <QueuedDock />
          <Composer injected={null} onInjected={() => {}} />
        </>
      )
    })
  }

  it('returns null when empty or when no chat is active', async () => {
    await renderDock()
    expect(host.innerHTML).toBe('')

    enqueue('chat-q', 'wait for me')
    setState({ active: null })
    await renderDock()
    expect(host.innerHTML).toBe('')
  })

  it('shows collapsed strip with count and preview, then expands and collapses cleanly', async () => {
    enqueue('chat-q', 'First queued follow-up')
    enqueue('chat-q', 'Second queued follow-up')
    await renderDock()

    const toggle = host.querySelector('.queued-dock-toggle') as HTMLButtonElement
    expect(toggle).toBeTruthy()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe('queued-dock-list')
    expect(host.querySelector('.queued-dock-badge')?.textContent).toContain('Queued · 2')
    expect(host.querySelector('.queued-dock-preview')?.textContent).toBe('First queued follow-up')
    expect(host.querySelector('#queued-dock-list')).toBeNull()

    await act(async () => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const list = host.querySelector('#queued-dock-list')
    expect(list).toBeTruthy()
    const items = [...host.querySelectorAll('.queued-dock-item')]
    expect(items).toHaveLength(2)
    expect(items[0].querySelector('.queued-dock-num')?.textContent).toBe('1')
    expect(items[0].querySelector('.queued-dock-text')?.textContent).toBe('First queued follow-up')
    expect(items[1].querySelector('.queued-dock-num')?.textContent).toBe('2')
    expect(items[1].querySelector('.queued-dock-text')?.textContent).toBe('Second queued follow-up')
    expect(host.querySelector('button[aria-label="Clear all queued messages"]')).toBeTruthy()

    await act(async () => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('#queued-dock-list')).toBeNull()
  })

  it('auto-collapses when switching chats or when queue empties', async () => {
    enqueue('chat-q', 'One')
    enqueue('chat-other', 'Other chat item')
    await renderDock()

    await act(async () => {
      ;(host.querySelector('.queued-dock-toggle') as HTMLButtonElement).click()
    })
    expect(host.querySelector('#queued-dock-list')).toBeTruthy()

    await act(async () => {
      setState({ active: makeChat('chat-other', { running: true }) })
    })
    expect(host.querySelector('#queued-dock-list')).toBeNull()
    expect(host.querySelector('.queued-dock-toggle')?.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('.queued-dock-preview')?.textContent).toBe('Other chat item')

    // Expand again, then empty the queue and re-add: should start collapsed
    await act(async () => {
      ;(host.querySelector('.queued-dock-toggle') as HTMLButtonElement).click()
    })
    expect(host.querySelector('#queued-dock-list')).toBeTruthy()
    await act(async () => {
      clearQueue('chat-other')
    })
    expect(host.querySelector('.queued-dock')).toBeNull()
    await act(async () => {
      enqueue('chat-other', 'Fresh item')
    })
    expect(host.querySelector('.queued-dock')).toBeTruthy()
    expect(host.querySelector('#queued-dock-list')).toBeNull()
  })

  it('supports inline edit (Cancel & Save), remove, and Clear all', async () => {
    enqueue('chat-q', 'Alpha')
    enqueue('chat-q', 'Beta')
    enqueue('chat-q', 'Gamma')
    await renderDock()

    await act(async () => {
      ;(host.querySelector('.queued-dock-toggle') as HTMLButtonElement).click()
    })

    // Edit first item and cancel
    await act(async () => {
      ;(host.querySelectorAll('button[aria-label="Edit queued message"]')[0] as HTMLButtonElement).click()
    })
    const editBox = host.querySelector('.queued-dock-item .edit-box') as HTMLTextAreaElement
    expect(editBox.value).toBe('Alpha')
    await act(async () => {
      setTextareaValue(editBox, 'Should cancel')
    })
    const cancelBtn = [...host.querySelectorAll('.edit-cancel')][0] as HTMLButtonElement
    await act(async () => {
      cancelBtn.click()
    })
    expect(queuedFor('chat-q')[0].text).toBe('Alpha')

    // Edit first item and save
    await act(async () => {
      ;(host.querySelectorAll('button[aria-label="Edit queued message"]')[0] as HTMLButtonElement).click()
    })
    const editBox2 = host.querySelector('.queued-dock-item .edit-box') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(editBox2, '  Alpha updated  ')
    })
    const saveBtn = host.querySelector('.edit-send') as HTMLButtonElement
    await act(async () => {
      saveBtn.click()
    })
    expect(queuedFor('chat-q')[0].text).toBe('Alpha updated')
    expect(host.querySelectorAll('.queued-dock-text')[0].textContent).toBe('Alpha updated')

    // Remove second item
    await act(async () => {
      ;(host.querySelectorAll('button[aria-label="Remove queued message"]')[1] as HTMLButtonElement).click()
    })
    expect(queuedFor('chat-q').map(q => q.text)).toEqual(['Alpha updated', 'Gamma'])

    // Clear all removes the rest
    await act(async () => {
      ;(host.querySelector('button[aria-label="Clear all queued messages"]') as HTMLButtonElement).click()
    })
    expect(queuedFor('chat-q')).toEqual([])
    expect(host.querySelector('.queued-dock')).toBeNull()
  })

  it('sends/steers queued item now and restores it with error toast on failure', async () => {
    enqueue('chat-q', 'Steer this now')
    await renderDock()

    await act(async () => {
      ;(host.querySelector('.queued-dock-toggle') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(host.querySelector('button[aria-label="Send queued message now"]') as HTMLButtonElement).click()
    })
    expect(queuedFor('chat-q')).toEqual([])
    expect(rpcs.some(r => r.method === 'session.steer' && r.params.text === 'Steer this now')).toBe(true)

    // Failure restores the item and shows an error toast
    failRpc = 'session.steer'
    enqueue('chat-q', 'Will fail')
    await renderDock()
    await act(async () => {
      ;(host.querySelector('.queued-dock-toggle') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(host.querySelector('button[aria-label="Send queued message now"]') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    expect(queuedFor('chat-q').map(q => q.text)).toEqual(['Will fail'])
    expect(getState().toasts.some(t => t.level === 'error')).toBe(true)
  })

  it('shows Queue paused + Resume without toggling dock, and resumes both running and idle chats', async () => {
    enqueue('chat-q', 'Paused item')
    setPaused('chat-q', true)
    await renderDock()

    expect(host.querySelector('.queued-dock.paused')).toBeTruthy()
    expect(host.querySelector('.queued-dock-badge')?.textContent).toContain('Queue paused')
    expect(host.querySelector('.queued-dock-count')?.textContent).toBe('1')

    // Running: clicking Resume lifts pause without expanding or sending immediately
    const resumeBtn = host.querySelector('.queued-dock-resume') as HTMLButtonElement
    await act(async () => {
      resumeBtn.click()
    })
    expect(isPaused('chat-q')).toBe(false)
    expect(host.querySelector('#queued-dock-list')).toBeNull()
    expect(rpcs).toHaveLength(0)

    // Idle: clicking Resume drains immediately
    setPaused('chat-q', true)
    await act(async () => {
      setState({ active: makeChat('chat-q', { running: false }) })
    })
    const resumeIdle = host.querySelector('.queued-dock-resume') as HTMLButtonElement
    await act(async () => {
      resumeIdle.click()
      await Promise.resolve()
    })
    expect(isPaused('chat-q')).toBe(false)
    expect(queuedFor('chat-q')).toEqual([])
    expect(rpcs.some(r => r.method === 'prompt.submit' && r.params.text === 'Paused item')).toBe(true)
  })

  it('Composer renders distinct Queue pill and clears paused state when queueing a fresh follow-up', async () => {
    enqueue('chat-q', 'Earlier item')
    setPaused('chat-q', true)
    await renderComposerAndDock()

    const ta = host.querySelector('.composer textarea') as HTMLTextAreaElement
    await act(async () => {
      setTextareaValue(ta, 'Fresh follow-up')
    })

    const steerBtn = host.querySelector('.send.steer') as HTMLButtonElement
    const queueBtn = host.querySelector('.send.queue') as HTMLButtonElement
    expect(steerBtn?.textContent).toBe('Steer')
    expect(queueBtn?.getAttribute('aria-label')).toBe('Queue')
    expect(queueBtn?.textContent).toBe('Queue')
    expect(queueBtn?.querySelector('svg')).toBeTruthy()

    await act(async () => {
      queueBtn.click()
    })
    expect(queuedFor('chat-q').map(q => q.text)).toEqual(['Earlier item', 'Fresh follow-up'])
    expect(isPaused('chat-q')).toBe(false)
    expect(host.querySelector('.queued-dock.paused')).toBeNull()
    expect(host.querySelector('.queued-dock-badge')?.textContent).toContain('Queued · 2')
  })

  it('drainQueue marks queue paused when blocked by pending requests or composer attachments', () => {
    enqueue('chat-q', 'Waiting on approval')
    setPaused('chat-q', false)
    setState({
      active: makeChat('chat-q', { running: false }),
      requests: [{ id: 'req-1', method: 'approval', params: {} } as never]
    })
    drainQueue('chat-q', false)
    expect(isPaused('chat-q')).toBe(true)
    expect(queuedFor('chat-q')).toHaveLength(1)
    expect(rpcs).toHaveLength(0)

    setPaused('chat-q', false)
    setState({
      active: makeChat('chat-q', {
        running: false,
        attachments: [{ id: 'att-1', kind: 'file', name: 'notes.txt', ref: '@file:notes.txt' } as never]
      }),
      requests: []
    })
    drainQueue('chat-q', false)
    expect(isPaused('chat-q')).toBe(true)
    expect(queuedFor('chat-q')).toHaveLength(1)
    expect(rpcs).toHaveLength(0)

    // Empty queue is not spuriously paused when blocked
    clearQueue('chat-q')
    drainQueue('chat-q', false)
    expect(isPaused('chat-q')).toBe(false)
  })
})
