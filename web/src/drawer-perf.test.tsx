// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { Profiler, act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'

const apiMock = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}))
vi.mock('./api', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  qs: () => ''
}))

const { getState, setState, subscribe, updateActive } = await import('./store')
import type { ActiveSession } from './store'
const gateway = await import('./gateway')
const { SessionList, setRowRenderObserverForTest } = await import('./components/SessionList')
const { Drawer } = await import('./components/Drawer')
const { applyLang } = await import('./i18n')
const { resetProjects } = await import('./projects')
const { resetPanelValues } = await import('./panelvalues')
const { hydrateNestedCounts, loadNestedCounts, resetSubAgents, useChatsWithAgents } = await import('./subagents')
const { setSideHidden } = await import('./sidepanel')

function makeRows(n: number): SessionListRow[] {
  const nowSec = Math.floor(Date.now() / 1000)
  return Array.from({ length: n }, (_, i) => ({
    id: `chat-${i}`,
    title: `Chat ${i}`,
    preview: `Preview ${i}`,
    message_count: 2,
    started_at: nowSec - i * 60,
    source: 'mobile'
  }))
}

function makeActive(storedId: string, runtimeId = `rt-${storedId}`): ActiveSession {
  return {
    runtimeId,
    storedId,
    profile: getState().profile,
    title: `Chat ${storedId}`,
    items: [
      { kind: 'user', id: 'u1', text: 'hello', at: 1 },
      { kind: 'assistant', id: 'a1', text: 'start', reasoning: '', streaming: true, at: 2 }
    ],
    running: true,
    status: '',
    todos: [],
    usage: null,
    ctx: null,
    tps: null,
    info: {},
    autoAccess: false,
    attachments: [],
    goal: null,
    openAssistantId: 'a1',
    turnStart: 1,
    historyHasMore: false,
    historyOffset: null,
    loadingEarlier: false,
    earlierError: null
  }
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe('drawer and SessionList performance invariants', () => {
  let host: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    localStorage.clear()
    apiMock.mockReset().mockResolvedValue({})
    applyLang('en')
    document.documentElement.removeAttribute('data-motion')
    resetProjects()
    resetPanelValues()
    resetSubAgents()
    setRowRenderObserverForTest(null)
    setState({
      conn: 'open',
      profile: 'default',
      profiles: [
        { name: 'default', display_name: 'Default', path: '/tmp/default' },
        { name: 'other', display_name: 'Other', path: '/tmp/other' }
      ],
      sessions: [],
      sessionsLoading: false,
      active: null,
      opening: null,
      drawer: false,
      activity: [],
      waiting: [],
      unread: [],
      requests: []
    })
  })

  afterEach(() => {
    setRowRenderObserverForTest(null)
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    if (host) {
      host.remove()
      host = null
    }
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('streaming deltas cause 0 SwipeRow renders, 0 SessionList commits, and no-op store updates emit 0 notifications', () => {
    const rows = makeRows(40)
    setState({ sessions: rows, active: makeActive('chat-0') })

    let listCommits = 0
    const rowRenders: string[] = []
    setRowRenderObserverForTest(id => rowRenders.push(id))

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(
        createElement(
          Profiler,
          { id: 'session-list', onRender: () => { listCommits++ } },
          createElement(SessionList)
        )
      )
    })

    listCommits = 0
    rowRenders.length = 0

    let storeNotifies = 0
    const unsub = subscribe(() => {
      storeNotifies++
    })

    // No-op setState and updateActive returning null or identical fields emit 0 notifications.
    setState({ profile: 'default', sessionsLoading: false })
    updateActive(() => null)
    updateActive(a => ({ status: a.status }))
    expect(storeNotifies).toBe(0)

    // Simulate 20 streaming text deltas on the existing assistant message.
    act(() => {
      for (let i = 0; i < 20; i++) {
        updateActive(a => ({
          items: a.items.map(it => (it.kind === 'assistant' && it.id === 'a1' ? { ...it, text: it.text + ` tok${i}` } : it))
        }))
      }
    })

    unsub()
    expect(storeNotifies).toBe(20)
    expect(listCommits).toBe(0)
    expect(rowRenders).toEqual([])
  })

  it('switching activeId across 150 rows re-renders only the 2 affected SwipeRows', () => {
    const rows = makeRows(150)
    setState({ sessions: rows, active: { ...makeActive('chat-0'), running: false } })

    const rowRenders: string[] = []
    setRowRenderObserverForTest(id => rowRenders.push(id))

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement(SessionList))
    })
    expect(rowRenders.length).toBe(150)

    rowRenders.length = 0
    act(() => {
      setState({ active: { ...makeActive('chat-75'), running: false } })
    })

    expect(rowRenders.sort()).toEqual(['chat-0', 'chat-75'])
  })

  it('/activity non-membership ticks cause 0 SessionList commits', () => {
    const rows = makeRows(30)
    setState({
      sessions: rows,
      activity: [{ session: 'chat-2', text: 'step 1', ts: 1000 }]
    })

    let listCommits = 0
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(
        createElement(
          Profiler,
          { id: 'session-list', onRender: () => { listCommits++ } },
          createElement(SessionList)
        )
      )
    })

    listCommits = 0
    act(() => {
      // Same working session with updated text/ts + a review-only background activity item
      setState({
        activity: [
          { session: 'chat-2', text: 'step 2', ts: 2000 },
          { session: 'chat-5', text: 'review', review: true, ts: 2001 }
        ]
      })
    })
    expect(listCommits).toBe(0)

    // When membership actually changes, SessionList commits once.
    act(() => {
      setState({
        activity: [
          { session: 'chat-2', text: 'step 3', ts: 3000 },
          { session: 'chat-3', text: 'working', ts: 3001 }
        ]
      })
    })
    expect(listCommits).toBe(1)
  })

  it('Drawer shell stays mounted with 0 rows when closed, lazy-mounts SessionList on open, and fires 0 projects.list RPCs before transitionend in full motion', async () => {
    const rpcSpy = vi.spyOn(gateway.client, 'request').mockResolvedValue({ projects: [], active_id: null })
    // Undocked (phone / hidden rail) + full motion
    setSideHidden(true)
    document.documentElement.setAttribute('data-motion', 'full')

    setState({ drawer: false, conn: 'open', sessions: makeRows(3) })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement(Drawer))
    })

    const aside = host.querySelector('aside.drawer')
    expect(aside).not.toBeNull()
    expect(aside?.hasAttribute('inert')).toBe(false)
    // Closed undocked mobile drawer defers mounting SessionList rows until first open / swipe-in
    expect(host.querySelectorAll('.session-row').length).toBe(0)
    expect(rpcSpy.mock.calls.filter(c => c[0] === 'projects.list')).toHaveLength(0)

    // Open the drawer: SessionList mounts immediately; still 0 projects.list RPCs before transitionend
    act(() => {
      setState({ drawer: true })
    })
    expect(host.querySelectorAll('.session-row').length).toBe(3)
    expect(rpcSpy.mock.calls.filter(c => c[0] === 'projects.list')).toHaveLength(0)

    // Fire transitionend on the aside: projects.list runs once
    await act(async () => {
      aside!.dispatchEvent(new Event('transitionend'))
      await flush()
    })
    expect(rpcSpy.mock.calls.filter(c => c[0] === 'projects.list')).toHaveLength(1)

    // Closing keeps SessionList mounted so repeat drawer opens stay instant
    act(() => {
      setState({ drawer: false })
    })
    expect(host.querySelectorAll('.session-row').length).toBe(3)
    setSideHidden(false)
  })

  it('loadNestedCounts batches 20 chats into at most 1 withAgents notification and hydrates from localStorage', async () => {
    const countsPayload: Record<string, number> = {}
    for (let i = 0; i < 20; i++) countsPayload[`c-${i}`] = i + 1
    apiMock.mockResolvedValueOnce({ counts: countsPayload })

    let withAgentsCommits = 0
    let latestSet: ReadonlySet<string> = new Set()
    function Probe() {
      latestSet = useChatsWithAgents()
      withAgentsCommits++
      return null
    }

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement(Probe))
    })
    withAgentsCommits = 0

    await act(async () => {
      await loadNestedCounts('default', true)
    })
    expect(latestSet.size).toBe(20)
    expect(withAgentsCommits).toBe(1)

    // Verify persisted to hm.nestedCounts.v1.default and hydrates synchronously after reset
    const cached = JSON.parse(localStorage.getItem('hm.nestedCounts.v1.default') || '{}')
    expect(Object.keys(cached)).toHaveLength(20)
    resetSubAgents()
    act(() => {
      hydrateNestedCounts('default')
    })
    expect(latestSet.size).toBe(20)
  })

  it('switchProfile does not wait for a slow session.close and schedules it asynchronously', async () => {
    vi.useFakeTimers()
    const closeCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const neverResolvingClose = new Promise(() => {})
    const pendingList = new Promise(() => {})
    vi.spyOn(gateway.client, 'request').mockImplementation((async (method: string, params: Record<string, unknown> = {}) => {
      if (method === 'session.close') {
        closeCalls.push({ method, params })
        return neverResolvingClose
      }
      if (method === 'session.list') return pendingList
      return {}
    }) as typeof gateway.client.request)

    const cachedOther = makeRows(2)
    localStorage.setItem('hm.sessions.v1.other', JSON.stringify(cachedOther))
    setState({
      profile: 'default',
      active: { ...makeActive('chat-0', 'rt-slow'), running: false, openAssistantId: null, items: [{ kind: 'user', id: 'u1', text: 'hi', at: 1 }] }
    })

    // Must resolve immediately without waiting on session.close, hydrating cached sessions immediately
    let resolved = false
    const p = gateway.switchProfile('other').then(() => {
      resolved = true
    })
    await p
    expect(resolved).toBe(true)
    expect(getState().profile).toBe('other')
    expect(getState().active).toBeNull()
    expect(getState().sessions.map(s => s.id)).toEqual(['chat-0', 'chat-1'])
    expect(closeCalls).toHaveLength(0)

    // After closeLater delay (300ms), session.close fires asynchronously for the previous idle runtime
    vi.advanceTimersByTime(350)
    expect(closeCalls).toHaveLength(1)
    expect(closeCalls[0].params).toMatchObject({ session_id: 'rt-slow', profile: 'default' })
  })

  it('loadArchived uses 1 RPC diff against loaded sessions and caches per profile until invalidated', async () => {
    const visible = makeRows(2)
    const archivedRow: SessionListRow = {
      id: 'chat-arch',
      title: 'Archived',
      preview: 'old',
      message_count: 1,
      started_at: 1_700_000_000,
      source: 'mobile'
    }
    const rpcSpy = vi.spyOn(gateway.client, 'request').mockImplementation((async (method: string, params: Record<string, unknown> = {}) => {
      if (method === 'session.list' && params.include_hidden) return { sessions: [...visible, archivedRow] }
      if (method === 'session.set_hidden') return { ok: true }
      return { sessions: visible }
    }) as typeof gateway.client.request)

    setState({ profile: 'default', sessions: visible })
    const first = await gateway.loadArchived()
    expect(first.map(s => s.id)).toEqual(['chat-arch'])
    expect(rpcSpy.mock.calls.filter(c => c[0] === 'session.list')).toHaveLength(1)

    // Second call within TTL hits cache (0 new RPCs)
    const second = await gateway.loadArchived()
    expect(second.map(s => s.id)).toEqual(['chat-arch'])
    expect(rpcSpy.mock.calls.filter(c => c[0] === 'session.list')).toHaveLength(1)

    // Archiving a session invalidates the cache
    await gateway.setArchived('chat-0', true)
    await gateway.loadArchived()
    expect(rpcSpy.mock.calls.filter(c => c[0] === 'session.list' && (c[1] as Record<string, unknown>)?.include_hidden)).toHaveLength(2)
  })

  it('loadArchived keeps 2-RPC diff after archiving from a full page so unloaded chats are not shown as archived', async () => {
    const full = makeRows(100)
    const hidden = new Set<string>()
    const rpcSpy = vi.spyOn(gateway.client, 'request').mockImplementation((async (method: string, params: Record<string, unknown> = {}) => {
      if (method === 'session.set_hidden') {
        if (params.hidden) hidden.add(String(params.session_id))
        else hidden.delete(String(params.session_id))
        return { ok: true }
      }
      if (method === 'session.list') {
        const limit = Number(params.limit || 80)
        const pool = params.include_hidden ? full : full.filter(s => !hidden.has(s.id))
        return { sessions: pool.slice(0, limit) }
      }
      return {}
    }) as typeof gateway.client.request)

    setState({ profile: 'default', sessions: [] })
    await gateway.loadSessions()
    expect(getState().sessions).toHaveLength(80)
    expect(gateway.moreSessionsMayExist()).toBe(true)

    // Optimistic archive drops sessions.length from 80 to 79, but moreSessionsMayExist must stay true.
    await gateway.setArchived('chat-1', true)
    expect(getState().sessions).toHaveLength(79)
    expect(gateway.moreSessionsMayExist()).toBe(true)

    const archived = await gateway.loadArchived()
    expect(archived.map(s => s.id)).toEqual(['chat-1'])
    // Reset page-full flag for any subsequent test
    rpcSpy.mockResolvedValueOnce({ sessions: makeRows(2) })
    await gateway.loadSessions()
  })
})
