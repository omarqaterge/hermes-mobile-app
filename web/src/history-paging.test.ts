// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  HISTORY_PAGE_SIZE,
  mergePrependedItems,
  mergeReconnectTail,
  messagesEndpoint,
  normalizeRestMessages,
  parseHistoryPage
} from './history-paging'
import { hasExactHit } from './jump'
import type { ChatItem } from './store'

const apiMock = vi.hoisted(() => ({
  api: vi.fn()
}))

vi.mock('./api', async original => ({
  ...(await original<typeof import('./api')>()),
  api: apiMock.api
}))

describe('history-paging pure helpers', () => {
  test('messagesEndpoint builds latest-order URL with optional encoded before_cursor', () => {
    expect(messagesEndpoint('s-1')).toBe(`/api/sessions/s-1/messages?limit=${HISTORY_PAGE_SIZE}&order=latest`)
    expect(messagesEndpoint('chat/a b', 'cur+1/2=3', 25)).toBe(
      '/api/sessions/chat%2Fa%20b/messages?limit=25&order=latest&before_cursor=cur%2B1%2F2%3D3'
    )
  })

  test('normalizeRestMessages handles Hermes REST as_wire_row rows and gateway rows', () => {
    const out = normalizeRestMessages([
      { id: 1, role: 'user', content: '[System: recovery nudge]' }, // untyped scaffold: skipped
      { id: 2, role: 'user', content: 'raw text', display_content: 'shown prompt', timestamp: 1700000001 },
      {
        id: 3,
        role: 'assistant',
        content: [{ type: 'text', text: 'Checking ' }, { type: 'text', text: 'files.' }],
        reasoning_content: 'Need to inspect.',
        tool_calls: [{ id: 'tc-1', function: { name: 'read_file', arguments: '{"path":"/tmp/a.txt"}' } }]
      },
      { id: 4, role: 'tool', tool_call_id: 'tc-1', tool_name: 'read_file', content: 'file body' },
      { id: 5, role: 'user', content: 'hidden row', display_kind: 'hidden' },
      { row_id: 6, role: 'assistant', text: 'Already gateway shaped', reasoning: 'Thought' }
    ])
    expect(out).toHaveLength(4)
    expect(out[0]).toMatchObject({ role: 'user', text: 'shown prompt', row_id: 2, timestamp: 1700000001 })
    expect(out[1]).toMatchObject({ role: 'assistant', text: 'Checking files.', reasoning: 'Need to inspect.', row_id: 3 })
    expect(out[2]).toMatchObject({ role: 'tool', name: 'read_file', tool_call_id: 'tc-1', context: '/tmp/a.txt', args: { path: '/tmp/a.txt' }, row_id: 4 })
    expect(out[3]).toMatchObject({ role: 'assistant', text: 'Already gateway shaped', reasoning: 'Thought', row_id: 6 })
  })

  test('parseHistoryPage enforces valid array and non-empty cursor when has_more is true', () => {
    expect(parseHistoryPage(null)).toBeNull()
    expect(parseHistoryPage({ messages: 'bad' })).toBeNull()
    const withMore = parseHistoryPage({
      messages: [{ role: 'user', text: 'hi', row_id: 1 }],
      pagination: { has_more: true, next_cursor: 'idx:50' }
    })
    expect(withMore).toEqual({
      messages: [{ role: 'user', text: 'hi', row_id: 1 }],
      hasMore: true,
      cursor: 'idx:50'
    })
    // has_more without a cursor is treated as exhausted so the UI never shows a dead button.
    const noCursor = parseHistoryPage({
      messages: [{ role: 'user', text: 'hi', row_id: 1 }],
      pagination: { has_more: true, next_cursor: null }
    })
    expect(noCursor?.hasMore).toBe(false)
    expect(noCursor?.cursor).toBeNull()
  })

  test('mergePrependedItems deduplicates overlapping rows and preserves existing item references', () => {
    const existing: ChatItem[] = [
      { kind: 'user', id: 'u-existing-2', text: 'q2', rowId: 2 },
      { kind: 'tool', id: 'tc-2', name: 'ls', status: 'done' },
      { kind: 'assistant', id: 'a-existing-3', text: 'a2', reasoning: '', streaming: false, rowId: 3 }
    ]
    const older: ChatItem[] = [
      { kind: 'user', id: 'u-old-1', text: 'q1', rowId: 1 },
      { kind: 'user', id: 'u-dup-2', text: 'q2', rowId: 2 },
      { kind: 'tool', id: 'tc-2', name: 'ls', status: 'done' }
    ]
    const merged = mergePrependedItems(older, existing)
    expect(merged.map(i => i.id)).toEqual(['u-old-1', 'u-existing-2', 'tc-2', 'a-existing-3'])
    expect(merged[1]).toBe(existing[0])
    expect(merged[3]).toBe(existing[2])
  })

  test('mergeReconnectTail keeps already-loaded earlier pages when nothing changed or when new tail arrives', () => {
    const prev: ChatItem[] = [
      { kind: 'user', id: 'u1', text: 'q1', rowId: 1 },
      { kind: 'assistant', id: 'a1', text: 'a1', reasoning: '', streaming: false, rowId: 2 },
      { kind: 'user', id: 'u2', text: 'q2', rowId: 3 },
      { kind: 'assistant', id: 'a2', text: 'a2', reasoning: '', streaming: false, rowId: 4 }
    ]
    const sameTail: ChatItem[] = [
      { kind: 'user', id: 'u2-new', text: 'q2', rowId: 3 },
      { kind: 'assistant', id: 'a2-new', text: 'a2', reasoning: '', streaming: false, rowId: 4 }
    ]
    const unchanged = mergeReconnectTail(prev, sameTail)
    expect(unchanged.changed).toBe(false)
    expect(unchanged.items).toBe(prev)

    const grewTail: ChatItem[] = [
      { kind: 'user', id: 'u2-new', text: 'q2', rowId: 3 },
      { kind: 'assistant', id: 'a2-new', text: 'a2', reasoning: '', streaming: false, rowId: 4 },
      { kind: 'user', id: 'u3-new', text: 'q3', rowId: 5 },
      { kind: 'assistant', id: 'a3-new', text: 'a3', reasoning: '', streaming: false, rowId: 6 }
    ]
    const updated = mergeReconnectTail(prev, grewTail)
    expect(updated.changed).toBe(true)
    expect(updated.keptEarlier).toBe(true)
    expect(updated.items.map(i => ('rowId' in i ? i.rowId : i.id))).toEqual([1, 2, 3, 4, 5, 6])
  })

  test('hasExactHit distinguishes verbatim snippet matches from weak term-only matches in newer pages', () => {
    const tailOnly: ChatItem[] = [
      { kind: 'user', id: 'u149', text: 'question 149', rowId: 299 }
    ]
    expect(hasExactHit(tailOnly, ['question'], '…question 17')).toBe(false)
    const withTarget: ChatItem[] = [
      { kind: 'user', id: 'u17', text: 'question 17', rowId: 35 },
      ...tailOnly
    ]
    expect(hasExactHit(withTarget, ['question'], '…question 17')).toBe(true)
  })
})

describe('gateway paginated resume & loadEarlierMessages', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function makePage(from: number, count: number) {
    return Array.from({ length: count }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `${i % 2 === 0 ? 'q' : 'a'} ${from + i}`,
      row_id: from + i + 1
    }))
  }

  test('loads latest page on resume, prepends older pages, dedupes concurrent loads, and exhausts cursor', async () => {
    const gateway = await import('./gateway')
    const store = await import('./store')

    const reqSpy = vi.spyOn(gateway.client, 'request').mockImplementation(async (method, params) => {
      if (method === 'session.resume') {
        expect((params as Record<string, unknown>).omit_messages).toBe(true)
        return {
          session_id: 'rt-long',
          resumed: 's-long',
          stored_session_id: 's-long',
          messages: [],
          messages_omitted: true,
          message_count: 8,
          info: { model: 'mock-model' }
        }
      }
      return {}
    })

    let resolveOlder!: (v: unknown) => void
    let olderCalls = 0
    apiMock.api.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('before_cursor=cur-1')) {
        olderCalls++
        return new Promise(resolve => {
          resolveOlder = resolve
        })
      }
      if (path.includes('/api/sessions/s-long/messages')) {
        return {
          session_id: 's-long',
          profile: 'default',
          messages: makePage(4, 4),
          pagination: { limit: 50, offset: 0, order: 'latest', returned: 4, has_more: true, next_cursor: 'cur-1' }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-long')
    const afterOpen = store.getState().active!
    expect(afterOpen.items).toHaveLength(4)
    expect(afterOpen.items[0].kind === 'user' && afterOpen.items[0].text).toBe('q 4')
    expect(afterOpen.historyHasMore).toBe(true)
    expect(afterOpen.historyCursor).toBe('cur-1')
    expect(reqSpy).toHaveBeenCalledWith('session.resume', expect.objectContaining({ session_id: 's-long', omit_messages: true }), 60_000)

    // Duplicate concurrent calls: only one REST call is made.
    const p1 = gateway.loadEarlierMessages()
    const p2 = gateway.loadEarlierMessages()
    expect(await p2).toBe(false)
    expect(olderCalls).toBe(1)
    expect(store.getState().active?.loadingEarlier).toBe(true)

    resolveOlder({
      session_id: 's-long',
      profile: 'default',
      messages: makePage(0, 4),
      pagination: { limit: 50, offset: 0, order: 'latest', returned: 4, has_more: false, next_cursor: null }
    })
    expect(await p1).toBe(true)

    const afterLoad = store.getState().active!
    expect(afterLoad.items).toHaveLength(8)
    expect(afterLoad.items[0].kind === 'user' && afterLoad.items[0].text).toBe('q 0')
    expect(afterLoad.items[4].kind === 'user' && afterLoad.items[4].text).toBe('q 4')
    expect(afterLoad.historyHasMore).toBe(false)
    expect(afterLoad.historyCursor).toBeNull()
    expect(afterLoad.loadingEarlier).toBe(false)
    expect(await gateway.loadEarlierMessages()).toBe(false)
  })

  test('cancels prepending when user switches chats while loadEarlierMessages is in flight', async () => {
    const gateway = await import('./gateway')
    const store = await import('./store')

    vi.spyOn(gateway.client, 'request').mockImplementation(async (method, params) => {
      const sid = String((params as Record<string, unknown>)?.session_id || '')
      if (method === 'session.resume') {
        return {
          session_id: `rt-${sid}`,
          resumed: sid,
          stored_session_id: sid,
          messages: [],
          messages_omitted: true,
          message_count: 4,
          info: { model: 'mock-model' }
        }
      }
      return {}
    })

    let resolveOlder!: (v: unknown) => void
    apiMock.api.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('s-a/messages') && path.includes('before_cursor=cur-a')) {
        return new Promise(resolve => {
          resolveOlder = resolve
        })
      }
      if (path.includes('s-a/messages')) {
        return {
          session_id: 's-a',
          profile: 'default',
          messages: makePage(2, 2),
          pagination: { limit: 50, offset: 0, order: 'latest', returned: 2, has_more: true, next_cursor: 'cur-a' }
        }
      }
      if (path.includes('s-b/messages')) {
        return {
          session_id: 's-b',
          profile: 'default',
          messages: [{ role: 'user', text: 'chat B only', row_id: 100 }],
          pagination: { limit: 50, offset: 0, order: 'latest', returned: 1, has_more: false, next_cursor: null }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-a')
    const inflight = gateway.loadEarlierMessages()
    await gateway.resumeSession('s-b')
    resolveOlder({
      session_id: 's-a',
      profile: 'default',
      messages: makePage(0, 2),
      pagination: { limit: 50, offset: 0, order: 'latest', returned: 2, has_more: false, next_cursor: null }
    })
    expect(await inflight).toBe(false)
    const active = store.getState().active!
    expect(active.storedId).toBe('s-b')
    expect(active.items).toHaveLength(1)
    expect(active.items[0].kind === 'user' && active.items[0].text).toBe('chat B only')
  })

  test('falls back cleanly when messages_omitted is false (older Hermes) or when /messages fails', async () => {
    const gateway = await import('./gateway')
    const store = await import('./store')

    // Case 1: older Hermes ignores omit_messages and returns full messages without messages_omitted: true.
    vi.spyOn(gateway.client, 'request').mockImplementation(async (method, params) => {
      if (method === 'session.resume') {
        const p = params as Record<string, unknown>
        if (p.session_id === 's-legacy') {
          return {
            session_id: 'rt-legacy',
            resumed: 's-legacy',
            messages: [{ role: 'user', text: 'legacy msg', row_id: 1 }],
            info: { model: 'mock-model' }
          }
        }
        if (p.session_id === 's-failrest') {
          if (p.omit_messages === true) {
            return {
              session_id: 'rt-failrest',
              resumed: 's-failrest',
              messages: [],
              messages_omitted: true,
              info: { model: 'mock-model' }
            }
          }
          return {
            session_id: 'rt-failrest',
            resumed: 's-failrest',
            messages: [{ role: 'user', text: 'fallback rpc msg', row_id: 7 }],
            info: { model: 'mock-model' }
          }
        }
      }
      return {}
    })
    apiMock.api.mockRejectedValue(new Error('HTTP 404'))

    await gateway.resumeSession('s-legacy')
    const legacyFirst = store.getState().active?.items[0]
    expect(store.getState().active?.items).toHaveLength(1)
    expect(legacyFirst?.kind === 'user' && legacyFirst.text).toBe('legacy msg')
    expect(store.getState().active?.historyHasMore).toBe(false)
    expect(store.getState().active?.historyCursor).toBeNull()

    // Case 2: messages_omitted === true but /messages fails -> retries plain session.resume without omit_messages.
    await gateway.resumeSession('s-failrest')
    const fallbackFirst = store.getState().active?.items[0]
    expect(store.getState().active?.items).toHaveLength(1)
    expect(fallbackFirst?.kind === 'user' && fallbackFirst.text).toBe('fallback rpc msg')
    expect(store.getState().active?.historyHasMore).toBe(false)
  })

  test('reconnect keepItemsIfSame preserves previously loaded earlier pages and cursor', async () => {
    const gateway = await import('./gateway')
    const store = await import('./store')

    vi.spyOn(gateway.client, 'request').mockImplementation(async method => {
      if (method === 'session.resume') {
        return {
          session_id: 'rt-rec',
          resumed: 's-rec',
          stored_session_id: 's-rec',
          messages: [],
          messages_omitted: true,
          info: { model: 'mock-model' }
        }
      }
      return {}
    })

    apiMock.api.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('before_cursor=cur-2')) {
        return {
          session_id: 's-rec',
          profile: 'default',
          messages: makePage(4, 4),
          pagination: { limit: 50, offset: 0, order: 'latest', returned: 4, has_more: true, next_cursor: 'cur-1' }
        }
      }
      if (path.includes('/api/sessions/s-rec/messages')) {
        return {
          session_id: 's-rec',
          profile: 'default',
          messages: makePage(8, 4),
          pagination: { limit: 50, offset: 0, order: 'latest', returned: 4, has_more: true, next_cursor: 'cur-2' }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-rec')
    expect(await gateway.loadEarlierMessages()).toBe(true)
    expect(store.getState().active?.items).toHaveLength(8)
    expect(store.getState().active?.historyCursor).toBe('cur-1')

    // Reconnect with keepItemsIfSame: nothing new missed -> keeps all 8 items and cur-1.
    await gateway.resumeSession('s-rec', { keepItemsIfSame: true })
    expect(store.getState().active?.items).toHaveLength(8)
    expect(store.getState().active?.historyHasMore).toBe(true)
    expect(store.getState().active?.historyCursor).toBe('cur-1')
  })

  test('sets earlierError and keeps cursor on loadEarlierMessages failure so user can retry', async () => {
    const gateway = await import('./gateway')
    const store = await import('./store')

    vi.spyOn(gateway.client, 'request').mockImplementation(async method => {
      if (method === 'session.resume') {
        return {
          session_id: 'rt-err',
          resumed: 's-err',
          stored_session_id: 's-err',
          messages: [],
          messages_omitted: true,
          info: { model: 'mock-model' }
        }
      }
      return {}
    })

    let shouldFail = true
    apiMock.api.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('before_cursor=cur-err')) {
        if (shouldFail) throw new Error('Network error')
        return {
          session_id: 's-err',
          profile: 'default',
          messages: makePage(0, 2),
          pagination: { limit: 50, offset: 0, order: 'latest', returned: 2, has_more: false, next_cursor: null }
        }
      }
      if (path.includes('/api/sessions/s-err/messages')) {
        return {
          session_id: 's-err',
          profile: 'default',
          messages: makePage(2, 2),
          pagination: { limit: 50, offset: 0, order: 'latest', returned: 2, has_more: true, next_cursor: 'cur-err' }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-err')
    expect(await gateway.loadEarlierMessages()).toBe(false)
    expect(store.getState().active?.loadingEarlier).toBe(false)
    expect(store.getState().active?.earlierError).toBeTruthy()
    expect(store.getState().active?.historyCursor).toBe('cur-err')

    // Retry succeeds and clears earlierError.
    shouldFail = false
    expect(await gateway.loadEarlierMessages()).toBe(true)
    expect(store.getState().active?.items).toHaveLength(4)
    expect(store.getState().active?.earlierError).toBeNull()
    expect(store.getState().active?.historyHasMore).toBe(false)
  })
})
