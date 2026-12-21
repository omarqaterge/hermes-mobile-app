// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  HISTORY_PAGE_SIZE,
  MAX_SCRUB_PAGE_SIZE,
  mergePrependedItems,
  mergeReconnectTail,
  messagesEndpoint,
  normalizeRestMessages,
  parseHistoryPage,
  scrubPageSize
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
  test('messagesEndpoint builds latest-order offset URL with overfetch-by-1 and include_compacted', () => {
    expect(messagesEndpoint('s-1')).toBe(
      `/api/sessions/s-1/messages?limit=${HISTORY_PAGE_SIZE + 1}&offset=0&order=latest&include_compacted=true`
    )
    expect(messagesEndpoint('chat/a b', 50, 25)).toBe(
      '/api/sessions/chat%2Fa%20b/messages?limit=26&offset=50&order=latest&include_compacted=true'
    )
    expect(messagesEndpoint('s-cap', -5, 500)).toBe(
      '/api/sessions/s-cap/messages?limit=500&offset=0&order=latest&include_compacted=true'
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

  test('parseHistoryPage handles Hermes offset pagination, overfetch-by-1 sentinel, and order-echo guard', () => {
    expect(parseHistoryPage(null)).toBeNull()
    expect(parseHistoryPage({ messages: 'bad' })).toBeNull()

    // Pre-paging legacy response without pagination object: adopted as complete transcript.
    expect(parseHistoryPage({ messages: [{ role: 'user', text: 'all', row_id: 1 }] })).toEqual({
      messages: [{ role: 'user', text: 'all', row_id: 1 }],
      hasMore: false,
      nextOffset: null
    })

    // Exact pageSize (no sentinel row): hasMore is false so exact-50 chats never show a dead button.
    const exact = parseHistoryPage(
      {
        messages: [
          { role: 'user', text: 'q1', row_id: 1 },
          { role: 'assistant', text: 'a1', row_id: 2 }
        ],
        pagination: { limit: 3, offset: 0, order: 'latest', returned: 2 }
      },
      0,
      2
    )
    expect(exact).toEqual({
      messages: [
        { role: 'user', text: 'q1', row_id: 1 },
        { role: 'assistant', text: 'a1', row_id: 2 }
      ],
      hasMore: false,
      nextOffset: null
    })

    // Overfetch-by-1 (pageSize + 1 rows): drops oldest sentinel row 0, sets hasMore: true and nextOffset: offset + pageSize.
    const withMore = parseHistoryPage(
      {
        messages: [
          { role: 'user', text: 'sentinel', row_id: 1 },
          { role: 'user', text: 'q2', row_id: 2 },
          { role: 'assistant', text: 'a2', row_id: 3 }
        ],
        pagination: { limit: 3, offset: 0, order: 'latest', returned: 3 }
      },
      0,
      2
    )
    expect(withMore).toEqual({
      messages: [
        { role: 'user', text: 'q2', row_id: 2 },
        { role: 'assistant', text: 'a2', row_id: 3 }
      ],
      hasMore: true,
      nextOffset: 2
    })

    // Order-echo guard: full oldest-order page returns null so caller falls back to full resume.
    expect(
      parseHistoryPage(
        {
          messages: [
            { role: 'user', text: 'old 1', row_id: 1 },
            { role: 'assistant', text: 'old 2', row_id: 2 }
          ],
          pagination: { limit: 2, offset: 0, order: 'oldest', returned: 2 }
        },
        0,
        2
      )
    ).toBeNull()

    // Order-echo guard: short oldest-order page at offset 0 already holds every row.
    expect(
      parseHistoryPage(
        {
          messages: [{ role: 'user', text: 'only', row_id: 1 }],
          pagination: { limit: 51, offset: 0, order: 'oldest', returned: 1 }
        },
        0,
        50
      )
    ).toEqual({
      messages: [{ role: 'user', text: 'only', row_id: 1 }],
      hasMore: false,
      nextOffset: null
    })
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

  test('mergeReconnectTail does not duplicate un-keyed live items before the overlap anchor', () => {
    // Earlier turn has durable rowIds; live assistant commentary before tool `c1` has no rowId yet.
    const prevWithEarlier: ChatItem[] = [
      { kind: 'user', id: 'u1', text: 'q1', rowId: 1 },
      { kind: 'assistant', id: 'a1', text: 'a1', reasoning: '', streaming: false, rowId: 2 },
      { kind: 'user', id: 'u2', text: 'q2', rowId: 3 },
      { kind: 'assistant', id: 'a2-live', text: 'step 1', reasoning: '', streaming: false },
      { kind: 'tool', id: 'c1', name: 'terminal', status: 'done' }
    ]
    // Paginated tail starts at `a2` (with durable rowId 4), so first shared durable key is `c1` (overlapFresh = 1).
    const freshTail: ChatItem[] = [
      { kind: 'assistant', id: 'a2-db', text: 'step 1', reasoning: '', streaming: false, rowId: 4 },
      { kind: 'tool', id: 'c1', name: 'terminal', status: 'done' },
      { kind: 'tool', id: 'c2', name: 'patch', status: 'done' }
    ]
    const merged = mergeReconnectTail(prevWithEarlier, freshTail)
    expect(merged.changed).toBe(true)
    expect(merged.keptEarlier).toBe(true)
    expect(merged.items.filter(i => i.kind === 'assistant').map(i => (i.kind === 'assistant' ? i.text : ''))).toEqual([
      'a1',
      'step 1'
    ])
    expect(merged.items.filter(i => i.kind === 'tool').map(i => i.id)).toEqual(['c1', 'c2'])

    // Fresh live chat with no durable items before `c1`: adopts full `freshTail` with durable rowIds, no duplicates.
    const prevFreshChat: ChatItem[] = [
      { kind: 'user', id: 'u-opt', text: 'first prompt' },
      { kind: 'assistant', id: 'a-live', text: 'working', reasoning: '', streaming: false },
      { kind: 'tool', id: 'c1', name: 'terminal', status: 'done' }
    ]
    const freshFull: ChatItem[] = [
      { kind: 'user', id: 'u-db', text: 'first prompt', rowId: 1 },
      { kind: 'assistant', id: 'a-db', text: 'working', reasoning: '', streaming: false, rowId: 2 },
      { kind: 'tool', id: 'c1', name: 'terminal', status: 'done' },
      { kind: 'tool', id: 'c2', name: 'patch', status: 'done' }
    ]
    const mergedFresh = mergeReconnectTail(prevFreshChat, freshFull)
    expect(mergedFresh.changed).toBe(true)
    expect(mergedFresh.keptEarlier).toBe(false)
    expect(mergedFresh.items).toEqual(freshFull)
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
    return Array.from({ length: count }, (_, i) => {
      const n = from + i
      return {
        role: n % 2 === 0 ? 'user' : 'assistant',
        text: `${n % 2 === 0 ? 'q' : 'a'} ${n}`,
        row_id: n + 1
      }
    })
  }

  test('loads latest page on resume, prepends older pages, dedupes concurrent loads, and exhausts offset', async () => {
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
          message_count: 70,
          info: { model: 'mock-model' }
        }
      }
      return {}
    })

    let resolveOlder!: (v: unknown) => void
    let olderCalls = 0
    apiMock.api.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('offset=50')) {
        olderCalls++
        return new Promise(resolve => {
          resolveOlder = resolve
        })
      }
      if (path.includes('/api/sessions/s-long/messages')) {
        // 51 rows (1 sentinel + 50 newest) => drops sentinel row 19, keeps 20..69, nextOffset = 50.
        return {
          session_id: 's-long',
          profile: 'default',
          messages: makePage(19, 51),
          pagination: { limit: 51, offset: 0, order: 'latest', returned: 51 }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-long')
    const afterOpen = store.getState().active!
    expect(afterOpen.items).toHaveLength(50)
    expect(afterOpen.items[0].kind === 'user' && afterOpen.items[0].text).toBe('q 20')
    expect(afterOpen.historyHasMore).toBe(true)
    expect(afterOpen.historyOffset).toBe(50)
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
      messages: makePage(0, 20),
      pagination: { limit: 51, offset: 50, order: 'latest', returned: 20 }
    })
    expect(await p1).toBe(true)

    const afterLoad = store.getState().active!
    expect(afterLoad.items).toHaveLength(70)
    expect(afterLoad.items[0].kind === 'user' && afterLoad.items[0].text).toBe('q 0')
    expect(afterLoad.items[20].kind === 'user' && afterLoad.items[20].text).toBe('q 20')
    expect(afterLoad.historyHasMore).toBe(false)
    expect(afterLoad.historyOffset).toBeNull()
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
          message_count: 60,
          info: { model: 'mock-model' }
        }
      }
      return {}
    })

    let resolveOlder!: (v: unknown) => void
    apiMock.api.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('s-a/messages') && path.includes('offset=50')) {
        return new Promise(resolve => {
          resolveOlder = resolve
        })
      }
      if (path.includes('s-a/messages')) {
        return {
          session_id: 's-a',
          profile: 'default',
          messages: makePage(9, 51),
          pagination: { limit: 51, offset: 0, order: 'latest', returned: 51 }
        }
      }
      if (path.includes('s-b/messages')) {
        return {
          session_id: 's-b',
          profile: 'default',
          messages: [{ role: 'user', text: 'chat B only', row_id: 100 }],
          pagination: { limit: 51, offset: 0, order: 'latest', returned: 1 }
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
      messages: makePage(0, 10),
      pagination: { limit: 51, offset: 50, order: 'latest', returned: 10 }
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
    expect(store.getState().active?.historyOffset).toBeNull()

    // Case 2: messages_omitted === true but /messages fails -> retries plain session.resume without omit_messages.
    await gateway.resumeSession('s-failrest')
    const fallbackFirst = store.getState().active?.items[0]
    expect(store.getState().active?.items).toHaveLength(1)
    expect(fallbackFirst?.kind === 'user' && fallbackFirst.text).toBe('fallback rpc msg')
    expect(store.getState().active?.historyHasMore).toBe(false)
  })

  test('reconnect keepItemsIfSame preserves previously loaded earlier pages and offset', async () => {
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
      if (path.includes('offset=50')) {
        return {
          session_id: 's-rec',
          profile: 'default',
          messages: makePage(19, 51),
          pagination: { limit: 51, offset: 50, order: 'latest', returned: 51 }
        }
      }
      if (path.includes('/api/sessions/s-rec/messages')) {
        return {
          session_id: 's-rec',
          profile: 'default',
          messages: makePage(69, 51),
          pagination: { limit: 51, offset: 0, order: 'latest', returned: 51 }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-rec')
    expect(await gateway.loadEarlierMessages()).toBe(true)
    expect(store.getState().active?.items).toHaveLength(100)
    expect(store.getState().active?.historyOffset).toBe(100)

    // Reconnect with keepItemsIfSame: nothing new missed -> keeps all 100 items and offset 100.
    await gateway.resumeSession('s-rec', { keepItemsIfSame: true })
    expect(store.getState().active?.items).toHaveLength(100)
    expect(store.getState().active?.historyHasMore).toBe(true)
    expect(store.getState().active?.historyOffset).toBe(100)
  })

  test('sets earlierError and keeps offset on loadEarlierMessages failure so user can retry', async () => {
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
      if (path.includes('offset=50')) {
        if (shouldFail) throw new Error('Network error')
        return {
          session_id: 's-err',
          profile: 'default',
          messages: makePage(0, 10),
          pagination: { limit: 51, offset: 50, order: 'latest', returned: 10 }
        }
      }
      if (path.includes('/api/sessions/s-err/messages')) {
        return {
          session_id: 's-err',
          profile: 'default',
          messages: makePage(9, 51),
          pagination: { limit: 51, offset: 0, order: 'latest', returned: 51 }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-err')
    expect(await gateway.loadEarlierMessages()).toBe(false)
    expect(store.getState().active?.loadingEarlier).toBe(false)
    expect(store.getState().active?.earlierError).toBeTruthy()
    expect(store.getState().active?.historyOffset).toBe(50)

    // Retry succeeds and clears earlierError.
    shouldFail = false
    expect(await gateway.loadEarlierMessages()).toBe(true)
    expect(store.getState().active?.items).toHaveLength(60)
    expect(store.getState().active?.earlierError).toBeNull()
    expect(store.getState().active?.historyHasMore).toBe(false)
  })

  test('scrubPageSize sizes one-shot fetches from fromEnd and respects Hermes 500-row cap', () => {
    expect(scrubPageSize(50, undefined)).toBe(HISTORY_PAGE_SIZE)
    expect(scrubPageSize(50, 60)).toBe(HISTORY_PAGE_SIZE)
    expect(scrubPageSize(50, 200)).toBe(174)
    expect(scrubPageSize(50, 2000)).toBe(MAX_SCRUB_PAGE_SIZE)
  })

  test('resumeSession loads scrubMarks from GET /user-marks and loadEarlierToMark fetches up to the picked rowId', async () => {
    const gateway = await import('./gateway')
    const store = await import('./store')

    vi.spyOn(gateway.client, 'request').mockImplementation(async method => {
      if (method === 'session.resume') {
        return {
          session_id: 'rt-scrub',
          resumed: 's-scrub-test',
          stored_session_id: 's-scrub-test',
          messages: [],
          messages_omitted: true,
          info: { model: 'mock-model' }
        }
      }
      return {}
    })

    const allRows = makePage(0, 200)
    const requestedPaths: string[] = []
    apiMock.api.mockImplementation(async (_method: string, path: string) => {
      requestedPaths.push(path)
      if (path.startsWith('/api/plugins/hermes-mobile/user-marks')) {
        return {
          marks: allRows
            .map((m, i) => ({ m, i }))
            .filter(({ m }) => m.role === 'user')
            .map(({ m, i }) => ({ row_id: m.row_id, text: m.text, from_end: allRows.length - i })),
          total_rows: allRows.length
        }
      }
      if (path.includes('/api/sessions/s-scrub-test/messages')) {
        const u = new URL('http://x' + path)
        const limit = Number(u.searchParams.get('limit') || 51)
        const offset = Number(u.searchParams.get('offset') || 0)
        const slice = allRows.slice(Math.max(0, allRows.length - offset - limit), Math.max(0, allRows.length - offset))
        return {
          session_id: 's-scrub-test',
          profile: 'default',
          messages: slice,
          pagination: { limit, offset, order: 'latest', returned: slice.length }
        }
      }
      return {}
    })

    await gateway.resumeSession('s-scrub-test')
    await Promise.resolve()
    const opened = store.getState().active!
    expect(opened.items).toHaveLength(50)
    expect(opened.historyHasMore).toBe(true)
    expect(opened.scrubMarks).toHaveLength(100)
    expect(opened.scrubMarks![0]).toEqual({ rowId: 1, text: 'q 0', fromEnd: 200 })

    // Jump to an unloaded middle message (row_id 81, from_end 120): fetches in a single sized request and leaves earlier turns unloaded.
    const beforeJump = requestedPaths.length
    expect(await gateway.loadEarlierToMark(81, 120)).toBe(true)
    const jumpFetches = requestedPaths.slice(beforeJump).filter(p => p.includes('/messages'))
    expect(jumpFetches).toHaveLength(1)
    const afterMid = store.getState().active!
    expect(afterMid.items.some(it => 'rowId' in it && it.rowId === 81)).toBe(true)
    expect(afterMid.historyHasMore).toBe(true)

    // Jump to the very first message (row_id 1, from_end 200): loads the remaining prefix and exhausts historyHasMore.
    expect(await gateway.loadEarlierToMark(1, 200)).toBe(true)
    const afterTop = store.getState().active!
    expect(afterTop.items).toHaveLength(200)
    expect(afterTop.historyHasMore).toBe(false)
    expect(afterTop.scrubMarks).toBeUndefined()
  })
})
