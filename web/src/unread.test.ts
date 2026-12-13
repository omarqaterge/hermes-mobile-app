// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ background: false, unseen: [] as Array<{ id: string; title: string }[]> }))
vi.mock('./bridge', () => ({
  appInBackground: () => bridge.background,
  setUnseen: (_profile: string, rows: { id: string; title: string }[]) => bridge.unseen.push(rows)
}))

import { lastActive, markSeen, noteSessions, touchSession } from './unread'
import { getOrder, updateOrder } from './order'
import { SECTION_ORDER_TAG } from './chatorder'
import { getState, setState, type ActiveSession } from './store'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'

const row = (id: string, n: number, started = 1): SessionListRow => ({ id, message_count: n, started_at: started } as SessionListRow)
const open = (id: string) => setState({ active: { storedId: id } as ActiveSession })
const lastUnseen = () => bridge.unseen[bridge.unseen.length - 1]?.map(r => r.id)

describe('unread chats and the Done chip', () => {
  beforeEach(() => {
    localStorage.clear()
    bridge.background = false
    bridge.unseen = []
    setState({ profile: `p${Math.random()}`, unread: [], sessions: [{ id: 'a' }, { id: 'b' }] as SessionListRow[] })
    noteSessions([row('a', 2), row('b', 2)]) // baseline: nothing unread
  })

  it('the open chat stays read while the app is on screen', () => {
    open('a')
    noteSessions([row('a', 4), row('b', 2)])
    expect(getState().unread).toEqual([])
  })

  it('a reply in the open chat while the app is away keeps it unread (the Done chip stays)', () => {
    open('a')
    bridge.background = true
    noteSessions([row('a', 4), row('b', 2)])
    expect(getState().unread).toEqual(['a'])
    expect(lastUnseen()).toEqual(['a'])
    noteSessions([row('a', 4), row('b', 2)]) // a later list while still away does not clear it
    expect(getState().unread).toEqual(['a'])
  })

  it('coming back to the app reads the open chat', () => {
    open('a')
    bridge.background = true
    noteSessions([row('a', 4), row('b', 2)])
    bridge.background = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(getState().unread).toEqual([])
    expect(lastUnseen()).toEqual([])
  })

  it('opening the chat reads it', () => {
    bridge.background = true
    noteSessions([row('a', 2), row('b', 5)])
    expect(getState().unread).toEqual(['b'])
    markSeen('b')
    expect(getState().unread).toEqual([])
  })

  it('a new chat started in the app and finished while away is unread', () => {
    const later = Date.now() / 1000 + 60
    setState({ sessions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as SessionListRow[] })
    open('c')
    bridge.background = true
    noteSessions([row('a', 2), row('b', 2), row('c', 2, later)])
    expect(getState().unread).toEqual(['c'])
  })

  it('touchSession updates lastActive immediately without falsely marking the chat unread', () => {
    const oldRow = row('a', 2, 100)
    const now = Date.now()
    touchSession('a', now)
    expect(lastActive(oldRow)).toBe(now)
    expect(getState().unread).toEqual([])
    // A later session.list with the same count keeps the touched time.
    noteSessions([oldRow, row('b', 2)])
    expect(lastActive(oldRow)).toBe(now)
  })

  it('touchSession on an old chat not yet in the listed page preserves its time when session.list later includes it', () => {
    const oldStarted = Math.floor(Date.now() / 1000) - 20 * 86_400
    const offPage = row('old-120', 6, oldStarted)
    const now = Date.now()
    open('old-120')
    touchSession('old-120', now)
    expect(lastActive(offPage)).toBe(now)
    // Calling markSeen before session.list arrives is a safe no-op.
    markSeen('old-120')
    expect(getState().unread).toEqual([])
    // When session.list later brings old-120 into the top page, its lastActive stays at `now`, not started_at.
    setState({ sessions: [offPage, row('a', 2), row('b', 2)] })
    noteSessions([offPage, row('a', 2), row('b', 2)])
    expect(lastActive(offPage)).toBe(now)
    expect(getState().unread).toEqual([])
  })

  it('touchSession on an off-page chat marks it unread if the user switched away before session.list arrived', () => {
    const oldStarted = Math.floor(Date.now() / 1000) - 20 * 86_400
    const offPage = row('old-121', 6, oldStarted)
    const now = Date.now()
    open('old-121')
    touchSession('old-121', now)
    open('a') // switched away while the reply was running
    setState({ sessions: [offPage, row('a', 2), row('b', 2)] })
    noteSessions([offPage, row('a', 2), row('b', 2)])
    expect(lastActive(offPage)).toBe(now)
    expect(getState().unread).toEqual(['old-121'])
  })

  it('new activity unplaces a chat from its within-section drag order so it rises to the top of Today', () => {
    const profile = getState().profile
    updateOrder(profile, o => ({ ...o, manual: [SECTION_ORDER_TAG, 'b', 'a'] }))
    expect(getOrder(profile).manual).toEqual([SECTION_ORDER_TAG, 'b', 'a'])
    touchSession('a', Date.now())
    expect(getOrder(profile).manual).toEqual([SECTION_ORDER_TAG, 'b'])
    noteSessions([row('a', 2), row('b', 4)])
    expect(getOrder(profile).manual).toBeNull()
  })
})
